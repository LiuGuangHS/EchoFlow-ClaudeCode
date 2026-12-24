import { create } from 'zustand'
import { connectorsApi } from '@/api/connectors'
import type { ConnectorAction, ConnectorActionOptions, ConnectorDto, ConnectorId } from '@/types/connector'

let revision = 0
let request = 0
const actions = new Map<string, { kind: ConnectorAction }>()
export const useConnectorStore = create<{
  items: ConnectorDto[]
  loading: boolean
  error: string | null
  pending: Partial<Record<ConnectorId, boolean>>
  refresh: (signal?: AbortSignal) => Promise<void>
  act: (id: ConnectorId, action: ConnectorAction, options?: ConnectorActionOptions) => Promise<void>
}>((set, get) => ({
  items: [], loading: false, error: null, pending: {},
  refresh: async (signal) => {
    const currentRevision = revision
    const currentRequest = ++request
    set({ loading: get().items.length === 0 })
    try {
      const { items } = await connectorsApi.list(signal)
      if (!signal?.aborted && revision === currentRevision && request === currentRequest) set({ items, error: null })
    } catch (error) {
      if (!signal?.aborted && revision === currentRevision && request === currentRequest) set({ error: String(error) })
    } finally {
      if (request === currentRequest) set({ loading: false })
    }
  },
  act: async (id, action, options) => {
    const initial = get().items.find(item => item.id === id)
    const running = initial?.operation
    if (get().pending[id] && (action !== 'cancel' || !running || actions.get(id)?.kind === 'cancel')) return
    if (action === 'cancel' && running) options = { ...options, operationId: running.id }
    const attempt = { kind: action }
    actions.set(id, attempt)
    revision++
    set((state) => ({ pending: { ...state.pending, [id]: true }, error: null }))
    function publish(connector: ConnectorDto) {
      if (actions.get(id) !== attempt || connector.id !== id) return
      revision++
      set(state => ({
        items: state.items.some(item => item.id === id)
          ? state.items.map(item => item.id === id ? connector : item)
          : [...state.items, connector],
      }))
    }
    try {
      try {
        const { connector } = await connectorsApi.action(id, action, options)
        if (get().items.find(item => item.id === id) === initial) {
          publish(connector)
          if (!connector.operation && action !== 'cancel') return
        }
      } catch (error) {
        if (actions.get(id) === attempt) set({ error: String(error) })
      }
      if (actions.get(id) !== attempt) return
      // The 202 response is an operation receipt. A later poll or a cancel
      // can supersede this read while the original request is still settling.
      const before = get().items.find(item => item.id === id)
      try {
        const { connector } = await connectorsApi.detail(id)
        if (get().items.find(item => item.id === id) === before) publish(connector)
      } catch (error) {
        if (actions.get(id) !== attempt) return
        if (action === 'remove' && (error as { status?: number })?.status === 404) {
          await get().refresh()
        } else if (!get().error) set({ error: String(error) })
      }
    } finally {
      if (actions.get(id) === attempt) {
        actions.delete(id)
        set((state) => ({ pending: { ...state.pending, [id]: false } }))
      }
    }
  },
}))
