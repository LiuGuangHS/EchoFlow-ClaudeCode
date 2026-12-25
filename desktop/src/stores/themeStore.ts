import { create } from 'zustand'
import { ApiError, getBaseUrl } from '@/api/client'
import {
  isThemeObject,
  parseTheme,
  parseThemeVisuals,
  themeGround,
  themesApi,
  ThemeValidationError,
  type ThemeBase,
  type ThemeManifest,
  type ThemeMutation,
  type ThemeSnapshot,
} from '@/api/themes'
import { readThemeFile } from '@/features/theme/themePack'
import { themeFromPrompt, tokensForBase } from '@/features/theme/themePrompt'

type Failure = 'invalid' | 'contrast' | 'conflict' | 'unavailable'
type Binding = {
  hostId: string
  url: string
  controller: AbortController
  channel?: BroadcastChannel
  initial?: Promise<void>
}

type ThemeState = {
  hostId: string | null
  connectionId: string | number | null
  snapshot: ThemeSnapshot | null
  draft: ThemeManifest | null
  targetId?: string
  editRevision?: number
  history: ThemeManifest[]
  future: ThemeManifest[]
  preview: boolean
  saving: boolean
  loading: boolean
  error: Failure | null
  connect: (hostId: string | null, connectionId: string | number | null) => () => void
  refresh: () => Promise<void>
  start: (base: ThemeBase, name: string) => void
  edit: (id: string) => void
  applyStudioPreview: (draft: ThemeManifest | null) => void
  patch: (patch: Partial<ThemeManifest>) => void
  prompt: (text: string) => boolean
  undo: () => void
  redo: () => void
  cancel: () => void
  leaveSettings: () => void
  setPreview: (enabled: boolean) => void
  importFile: (file: File, kind?: 'wallpaper' | 'mascot') => Promise<void>
  save: (apply: boolean, asCopy?: boolean) => Promise<boolean>
  apply: (id: string | null) => Promise<boolean>
  remove: (id: string, expectedRevision: number) => Promise<boolean>
}

const closedEditor = {
  draft: null, targetId: undefined, editRevision: undefined, history: [], future: [], preview: false,
}
const disconnected = {
  ...closedEditor, hostId: null, connectionId: null, snapshot: null,
  saving: false, loading: false, error: null,
}

function failure(error: unknown): Failure {
  if (error instanceof ThemeValidationError) return error.code
  if (error instanceof ApiError) {
    if (error.status === 409) return 'conflict'
    if (isThemeObject(error.body) && error.body.error === 'THEME_CONTRAST') return 'contrast'
    if (error.status === 400 || error.status === 413) return 'invalid'
  }
  return 'unavailable'
}

export function draftFailure(theme: ThemeManifest) {
  try {
    // Images are checked on load, file import and visual replacement. A
    // keystroke in the name field must not decode both images again.
    parseTheme({ ...theme, visuals: undefined })
    return null
  } catch (error) {
    return failure(error)
  }
}

export function createThemeStore() {
  return create<ThemeState>((set, get) => {
    let active: Binding | undefined
    let loadNumber = 0
    let fileNumber = 0

    function current(binding: Binding) {
      return active === binding && binding.url === getBaseUrl() && !binding.controller.signal.aborted
    }

    function disconnect() {
      active?.controller.abort()
      active?.channel?.close()
      active = undefined
      set(disconnected)
    }

    function begin(draft: ThemeManifest, targetId?: string) {
      set({ ...closedEditor, draft, targetId, editRevision: get().snapshot?.revision, preview: true, error: null })
    }

    function replace(draft: ThemeManifest) {
      const { draft: previous, history } = get()
      if (!previous) return
      set({ draft, history: [...history.slice(-31), previous], future: [], error: draftFailure(draft) })
    }

    async function update(mutation: ThemeMutation) {
      const binding = active
      const { draft, saving } = get()
      if (!binding || !current(binding) || saving) return false
      set({ saving: true, error: null })
      try {
        const snapshot = await themesApi.update(mutation, binding.controller.signal)
        if (!current(binding) || snapshot.revision < (get().snapshot?.revision ?? 0)) return false
        set({ snapshot })
        if (get().draft === draft) {
          if (mutation.action === 'save') set(closedEditor)
          if (mutation.action === 'apply') set({ preview: false })
        }
        // Only publish a revision hint. Drafts, images and credentials stay
        // off the channel, and a refresh is never sent back to its origin.
        try {
          binding.channel?.postMessage({ hostId: binding.hostId, revision: snapshot.revision })
        } catch { /* A closing channel cannot roll back a committed write. */ }
        return true
      } catch (error) {
        if (!current(binding)) return false
        const reason = failure(error)
        if (reason === 'conflict') await get().refresh()
        if (current(binding)) set({ error: reason })
        return false
      } finally {
        if (current(binding)) set({ saving: false })
      }
    }

    return {
      ...disconnected,
      connect(hostId, connectionId) {
        disconnect()
        if (!hostId || connectionId === null) return () => {}
        const binding: Binding = { hostId, url: getBaseUrl(), controller: new AbortController() }
        active = binding
        set({ hostId, connectionId })
        try {
          const channel = new BroadcastChannel('echoflow-themes')
          binding.channel = channel
          channel.onmessage = ({ data }) => {
            if (!current(binding) || !isThemeObject(data) || data.hostId !== hostId) return
            const revision = data.revision
            if (typeof revision === 'number' && Number.isSafeInteger(revision) && revision > (get().snapshot?.revision ?? -1)) {
              void get().refresh()
            }
          }
        } catch { /* WebViews without BroadcastChannel refresh on focus. */ }
        binding.initial = get().refresh()
        return () => {
          if (active === binding) disconnect()
        }
      },
      async refresh() {
        const binding = active
        if (!binding || !current(binding)) return
        const request = ++loadNumber
        set({ loading: true })
        try {
          const snapshot = await themesApi.load(binding.controller.signal)
          if (!current(binding) || snapshot.revision < (get().snapshot?.revision ?? 0)) return
          const previous = get()
          if (snapshot.revision !== previous.snapshot?.revision) set({ snapshot })
          if (!previous.draft || previous.error === 'unavailable') set({ error: null })
        } catch (error) {
          if (current(binding) && request === loadNumber) set({ error: failure(error) })
        } finally {
          if (current(binding) && request === loadNumber) set({ loading: false })
        }
      },
      start(base, name) {
        if (!get().snapshot) return
        begin({ schemaVersion: 1, base, baseGround: themeGround(base), name, tokens: {} })
      },
      edit(id) {
        const entry = get().snapshot?.themes.find(theme => theme.id === id)
        if (entry) begin(entry.manifest, id)
      },
      applyStudioPreview(next) {
        if (next) {
          try {
            const parsed = parseTheme({ ...next, schemaVersion: 1 })
            begin(parsed)
          } catch {
            set({ error: 'invalid' })
          }
          return
        }
        // A null draft clears the tool's live preview (after save or turn
        // cleanup). Reload the library and close the studio draft preview.
        void get().refresh()
        if (get().draft && !get().targetId) set({ ...closedEditor, error: null })
      },
      patch(patch) {
        const { draft } = get()
        if (!draft) return
        const base = patch.base ?? draft.base
        const tokens = { ...tokensForBase(draft, base), ...patch.tokens }
        try {
          const visuals = patch.visuals === undefined ? draft.visuals : parseThemeVisuals(patch.visuals)
          replace({ ...draft, ...patch, visuals, tokens, base, baseGround: themeGround(base) })
        } catch (error) {
          set({ error: failure(error) })
        }
      },
      prompt(text) {
        const { draft } = get()
        if (!draft) return false
        try {
          replace(themeFromPrompt(draft, text))
          return true
        } catch (error) {
          set({ error: failure(error) })
          return false
        }
      },
      undo() {
        const { draft: current, history, future } = get()
        const previous = history[history.length - 1]
        if (!previous || !current) return
        set({ draft: previous, history: history.slice(0, -1), future: [...future.slice(-31), current], error: draftFailure(previous) })
      },
      redo() {
        const { draft, history, future } = get()
        const next = future[future.length - 1]
        if (!next || !draft) return
        set({ draft: next, history: [...history.slice(-31), draft], future: future.slice(0, -1), error: draftFailure(next) })
      },
      cancel() {
        ++fileNumber
        set({ ...closedEditor, error: null })
      },
      leaveSettings() {
        ++fileNumber
        if (get().preview) set({ preview: false })
      },
      setPreview(preview) {
        set({ preview: preview && !!get().draft })
      },
      async importFile(file, kind) {
        const binding = active
        const { draft, snapshot } = get()
        if (!binding || !snapshot || !current(binding)) return
        const request = ++fileNumber
        const usable = () => current(binding) && request === fileNumber && get().draft === draft
        try {
          const manifest = await readThemeFile(file, kind, draft)
          if (!usable()) return
          if (kind) replace(manifest)
          else begin(manifest)
        } catch (error) {
          if (usable()) set({ error: error instanceof ThemeValidationError ? error.code : 'invalid' })
        }
      },
      async save(apply, asCopy = false) {
        const { draft, targetId, editRevision, snapshot } = get()
        if (!draft || !snapshot) return false
        const error = draftFailure(draft)
        if (error) {
          set({ error })
          return false
        }
        const target = targetId && !asCopy ? { targetId, expectedRevision: editRevision } : {}
        return update({ action: 'save', theme: draft, apply, ...(apply && { expectedRevision: snapshot.revision }), ...target })
      },
      async apply(id) {
        const binding = active
        if (binding && !current(binding)) return false
        if (binding && !get().snapshot) {
          await binding.initial
          if (!current(binding)) return false
        }
        const { snapshot } = get()
        if (!snapshot) return id === null
        if (id === snapshot.activeId) {
          set({ preview: false })
          return true
        }
        return update({ action: 'apply', id, expectedRevision: snapshot.revision })
      },
      remove: (id, expectedRevision) => update({ action: 'delete', id, expectedRevision }),
    }
  })
}

export const useThemeStore = createThemeStore()
