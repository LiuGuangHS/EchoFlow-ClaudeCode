import { useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { sessionsApi, type DraftSelection, type PromptHistoryItem } from '@/api/sessions'
import { connectionSignal, subscribeConnection } from '@/api/connectionLifetime'
import { findMentionRanges, mentionToken, mentionsEqual, tokenOccurrences, type ComposerMention } from '@/lib/composerMentions'
import type { UIMessage } from '@/types/chat'
import { useTranslation } from '@/i18n'
import { useUIStore } from '@/stores/uiStore'
import type { MentionComposerHandle } from './MentionComposer'

type Draft = { text: string; mentions: ComposerMention[] }

type Options = Draft & {
  editor: RefObject<MentionComposerHandle | null>
  update: (text: string, mentions: ComposerMention[]) => void
  sessionId: string | null
  selection?: DraftSelection
  project?: string
  projectRoot?: string
  page?: number | string
  isolated?: boolean
  messages?: UIMessage[]
  blocked: boolean
  menuOpen: boolean
}

type Navigation = {
  original: Draft
  entries: Draft[]
  index: number
  wanted: number
  request?: AbortController
  fetched: boolean
}

function sameDraft(a: Draft, b: Draft) {
  return a.text === b.text && mentionsEqual(a.mentions, b.mentions)
}

function sessionEntries(messages: UIMessage[], recent: Draft[]) {
  const drafts: Draft[] = []
  for (let i = messages.length - 1; i >= 0 && drafts.length < 100; i--) {
    const row = messages[i]!
    if (row.type !== 'user_text' || row.pending || row.teammateFrom || row.scheduledTask || row.collaboration) continue
    if (!row.content.trim()) continue
    drafts.push({ text: row.content, mentions: [] })
  }
  // A just-sent draft may already be projected by the store. Pair occurrences,
  // preserving deliberate identical prompts and the original structured pills.
  const seen = new Set<number>()
  for (const draft of recent) {
    const index = drafts.findIndex((entry, i) => !seen.has(i) && entry.text.trim() === draft.text.trim())
    if (index >= 0) {
      drafts[index] = draft
      seen.add(index)
    }
  }
  return [...recent.filter(draft => !drafts.includes(draft)), ...drafts]
}

function appendHistory(nav: Navigation, entries: PromptHistoryItem[], sessionId: string | null) {
  const local = nav.entries.map(entry => entry.text.trim())
  const ordered = entries.filter(entry => typeof entry.display === 'string' && entry.display.trim())
    .sort((a, b) => Number(b.sessionId === sessionId) - Number(a.sessionId === sessionId) || b.timestamp - a.timestamp)
  for (const item of ordered) {
    if (!item.sessionId || item.sessionId === sessionId) {
      const duplicate = local.indexOf(item.display.trim())
      if (duplicate >= 0) {
        local.splice(duplicate, 1)
        continue
      }
    }
    nav.entries.push({ text: item.display, mentions: [] })
  }
}

export function useComposerDraftActions(options: Options) {
  const { editor, text, mentions, sessionId, project, projectRoot, isolated, page, blocked, update } = options
  const providerId = options.selection?.providerId
  const modelId = options.selection?.modelId
  const t = useTranslation()
  const lifetime = useSyncExternalStore(subscribeConnection, connectionSignal)
  const navigation = useRef<Navigation | null>(null)
  const recent = useRef({ sessionId, drafts: [] as Draft[] })
  const expected = useRef<Draft>({ text, mentions })
  const optimization = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [undo, setUndo] = useState<Draft | null>(null)

  function stopHistory() {
    navigation.current?.request?.abort()
    navigation.current = null
  }

  function cancel() {
    optimization.current?.abort()
    optimization.current = null
    setBusy(false)
  }

  function edited() {
    stopHistory()
    cancel()
    setUndo(null)
  }

  useLayoutEffect(() => {
    recent.current = { sessionId, drafts: [] }
    setBusy(false)
    setUndo(null)
    return () => {
      stopHistory()
      optimization.current?.abort()
      optimization.current = null
    }
  }, [sessionId, lifetime, project, projectRoot, page, isolated])

  useLayoutEffect(() => {
    const blur = () => cancel()
    const hide = () => { if (document.hidden) cancel() }
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', hide)
      cancel()
    }
  }, [providerId, modelId])

  useLayoutEffect(() => {
    if (blocked || !sameDraft(expected.current, { text, mentions })) edited()
    expected.current = { text, mentions }
  })

  function replace(draft: Draft, caret: 'start' | 'end') {
    expected.current = draft
    editor.current?.replaceContent(draft.text, draft.mentions, caret)
    update(draft.text, draft.mentions)
  }

  function show(nav: Navigation, direction: 'up' | 'down') {
    nav.index = Math.min(nav.wanted, nav.entries.length)
    const draft = nav.index > 0 ? nav.entries[nav.index - 1] : nav.original
    if (draft) replace(draft, direction === 'up' ? 'start' : 'end')
  }

  async function loadEarlier(nav: Navigation) {
    const request = new AbortController()
    nav.request = request
    try {
      const result = await sessionsApi.promptHistory({ sessionId: sessionId ?? undefined, project, projectRoot }, request.signal)
      if (navigation.current !== nav || request.signal.aborted || lifetime.aborted) return
      appendHistory(nav, result.entries, sessionId)
      nav.fetched = true
      show(nav, 'up')
    } catch {
      // A later Up retries a failed read. The current draft remains editable.
    } finally {
      nav.request = undefined
      nav.wanted = nav.index
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || options.menuOpen || blocked) return false
    if (event.key === 'Escape' && optimization.current) {
      cancel()
      event.preventDefault()
      return true
    }
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || busy) return false
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false
    const direction = event.key === 'ArrowUp' ? 'up' : 'down'
    if (!editor.current?.isSelectionAtBoundary(direction)) return false
    let nav = navigation.current
    if (direction === 'down') {
      if (!nav) return false
      nav.request?.abort()
      nav.wanted = Math.max(0, nav.index - 1)
      show(nav, 'down')
      if (!nav.index) stopHistory()
    } else {
      if (!nav) {
        const entries = sessionEntries(options.messages ?? [], recent.current.drafts)
        const fetched = !!isolated || !(sessionId || project || projectRoot)
        if (!entries.length && fetched) return false
        nav = { original: { text, mentions }, entries, index: 0, wanted: 0, fetched }
        navigation.current = nav
        setUndo(null)
      }
      nav.wanted++
      if (nav.wanted <= nav.entries.length) show(nav, 'up')
      else if (!nav.fetched && !nav.request) void loadEarlier(nav)
    }
    event.preventDefault()
    return true
  }

  function remember(target: string, display: string) {
    if (!display.trim() || lifetime.aborted) return
    if (target === recent.current.sessionId) {
      const drafts = recent.current.drafts
      drafts.unshift({ text, mentions })
      if (drafts.length > 100) drafts.pop()
    }
    if (!isolated) {
      // A repository launch may materialize in a new worktree. Its session
      // owns the final directory, not the draft's original selection.
      const scope = target === sessionId && project ? { project } : {}
      void sessionsApi.appendPrompt({ display, sessionId: target, ...scope }).catch(() => {})
    }
  }

  async function optimize() {
    if (blocked || optimization.current || lifetime.aborted || !text.trim()) return
    stopHistory()
    const request = new AbortController()
    optimization.current = request
    setBusy(true)
    const valid = () => optimization.current === request && !lifetime.aborted && !request.signal.aborted
    try {
      const result = sessionId
        ? await sessionsApi.optimizeDraft(sessionId, text, request.signal)
        : await sessionsApi.optimizeDraft(null, text, request.signal, { providerId, modelId })
      if (!valid()) return
      const next = result.text
      // Keep an existing pill attached only if its ordinal is unambiguous.
      if (typeof next !== 'string' || !next.trim() || findMentionRanges(next, mentions).length !== mentions.length ||
        mentions.some(item => tokenOccurrences(text, mentionToken(item)).length !== tokenOccurrences(next, mentionToken(item)).length)) {
        throw new Error('Invalid draft')
      }
      if (next !== text) {
        setUndo({ text, mentions })
        replace({ text: next, mentions }, 'end')
        editor.current?.focus()
      }
    } catch {
      if (valid()) useUIStore.getState().addToast({ type: 'error', message: t('chat.promptOptimize.failed') })
    } finally {
      if (optimization.current === request) {
        optimization.current = null
        setBusy(false)
      }
    }
  }

  function restore() {
    if (!undo || lifetime.aborted) return
    replace(undo, 'end')
    setUndo(null)
    editor.current?.focus()
  }

  return { onKeyDown, edited, remember, busy, canUndo: !!undo, restore, cancel, optimize }
}
