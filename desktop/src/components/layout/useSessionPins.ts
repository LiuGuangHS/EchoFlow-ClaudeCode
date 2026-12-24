import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesktopUiPreferencesResponse } from '@/api/desktopUiPreferences'
import { sessionsApi } from '@/api/sessions'
import { connectionSignal, subscribeConnection } from '@/api/connectionLifetime'
import { isPublicAccessRuntime } from '@/lib/publicAccessRuntime'
import { useSessionStore } from '@/stores/sessionStore'
import { useUIStore } from '@/stores/uiStore'
import { useTranslation } from '@/i18n'

function readIds(value: unknown) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((id): id is string => typeof id === 'string' && /^[a-z0-9_-][a-z0-9_.:-]{0,199}$/i.test(id)))]
}

export function useSessionPins(preferences?: Promise<DesktopUiPreferencesResponse> | null) {
  const [ids, setIds] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const revision = useRef(0)
  const writing = useRef(false)
  const lifetime = connectionSignal()
  const canPin = !isPublicAccessRuntime()
  const loading = useSessionStore(state => state.isLoading)
  const listRequest = useSessionStore(state => state.sessionListRequestId)
  const t = useTranslation()

  useEffect(() => subscribeConnection(() => {
    revision.current++
    writing.current = false
    setIds([])
    setSaving(false)
  }), [])

  useEffect(() => {
    if (!preferences || !canPin) return
    const start = revision.current
    const source = connectionSignal()
    let active = true
    void preferences.then(({ preferences: { sidebar } }) => {
      if (active && !source.aborted && revision.current === start && !writing.current) {
        setIds(readIds(sidebar.pinnedSessions))
      }
    }).catch(() => {})
    return () => { active = false }
  }, [preferences, canPin])

  useEffect(() => {
    if (loading || !ids.length) return
    const controller = new AbortController()
    const known = new Set(useSessionStore.getState().sessions.map(item => item.id))
    async function load() {
      const selected = []
      for (const id of ids) {
        if (lifetime.aborted || controller.signal.aborted) return
        if (known.has(id)) continue
        const row = await sessionsApi.getSummary(id, { signal: controller.signal }).catch(() => null)
        if (row?.id === id && !row.archived) selected.push(row)
      }
      // Metadata for a visible session may have changed during this read.
      // Hydrating it again would also overwrite its live runtime selection.
      const store = useSessionStore.getState()
      if (lifetime.aborted || controller.signal.aborted || store.sessionListRequestId !== listRequest) return
      const loaded = new Set(store.sessions.map(item => item.id))
      const missing = selected.filter(row => !loaded.has(row.id))
      if (missing.length) store.hydrateHistoricalSessions(missing)
    }
    void load()
    return () => controller.abort()
  }, [ids, lifetime, listRequest, loading])

  const forget = useCallback((removed: string[]) => {
    if (lifetime.aborted || !removed.length) return
    const deleted = new Set(removed)
    const pinned = ids.filter(id => deleted.has(id))
    if (!pinned.length) return
    revision.current++
    setIds(previous => previous.filter(id => !deleted.has(id)))
    for (const id of pinned) {
      void sessionsApi.pinSession(id, false).catch(() => {
        if (!lifetime.aborted) useUIStore.getState().addToast({ type: 'error', message: t('voice.settings.saveFailed') })
      })
    }
  }, [ids, lifetime, t])

  async function toggle(id: string) {
    if (!canPin || lifetime.aborted || writing.current) return
    const pinned = !ids.includes(id)
    writing.current = true
    setSaving(true)
    const ticket = ++revision.current
    setIds(pinned ? [id, ...ids] : ids.filter(value => id !== value))
    try {
      const result = await sessionsApi.pinSession(id, pinned)
      if (ticket === revision.current && !lifetime.aborted) setIds(readIds(result.pinnedSessions))
    } catch {
      if (ticket === revision.current && !lifetime.aborted) {
        setIds(ids)
        useUIStore.getState().addToast({ type: 'error', message: t('voice.settings.saveFailed') })
      }
    } finally {
      if (!lifetime.aborted) {
        writing.current = false
        setSaving(false)
      }
    }
  }

  return { ids, saving, toggle, forget, canPin }
}
