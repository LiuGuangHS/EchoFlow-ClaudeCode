import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useConnectorStore } from './connectorStore'
import { connectorsApi } from '@/api/connectors'
import type { ConnectorDto } from '@/types/connector'
vi.mock('@/api/connectors', () => ({ connectorsApi: { list: vi.fn(), detail: vi.fn(), action: vi.fn() } }))
const item = { id: 'feishu', status: 'needs-auth' } as ConnectorDto
beforeEach(() => { vi.resetAllMocks(); useConnectorStore.setState({ items: [item], pending: {}, error: null, loading: false }) })
describe('connectorStore', () => {
  it('keeps the completed poll when an earlier operation receipt arrives late and detail is offline', async () => {
    const operation = { id: 'early', kind: 'check' as const, phase: 'checking', startedAt: '' }
    const ready = { ...item, status: 'ready' as const, enabled: true }
    let receipt!: () => void
    vi.mocked(connectorsApi.action).mockReturnValue(new Promise(resolve => {
      receipt = () => resolve({ connector: { ...item, operation } })
    }))
    vi.mocked(connectorsApi.detail).mockRejectedValue(new Error('detail offline'))
    vi.mocked(connectorsApi.list).mockResolvedValue({ items: [ready] })
    const check = useConnectorStore.getState().act('feishu', 'check')
    await useConnectorStore.getState().refresh()
    receipt()
    await check
    expect(useConnectorStore.getState().items).toEqual([ready])
  })
  it('reconciles the catalog when a removed custom connector no longer has a detail record', async () => {
    const id = 'custom-0123456789abcdef01234567'
    const operation = { id: 'remove', kind: 'remove' as const, phase: 'remove', startedAt: '' }
    useConnectorStore.setState({ items: [item, { ...item, id }] })
    vi.mocked(connectorsApi.action).mockResolvedValue({ connector: { ...item, id, operation } })
    vi.mocked(connectorsApi.detail).mockRejectedValue({ status: 404 })
    vi.mocked(connectorsApi.list).mockResolvedValue({ items: [item] })
    await useConnectorStore.getState().act(id, 'remove')
    expect(useConnectorStore.getState().items).toEqual([item])
    expect(useConnectorStore.getState().error).toBeNull()
  })
  it('reads the actual result after a cancellation, ignoring a delayed pending response', async () => {
    const operation = { id: 'now', kind: 'check' as const, phase: 'checking', startedAt: '' }
    const running = { ...item, operation }
    const done = { ...item, installed: true, enabled: false }
    let release!: () => void
    vi.mocked(connectorsApi.action).mockReturnValueOnce(new Promise(resolve => {
      release = () => resolve({ connector: running })
    })).mockResolvedValueOnce({ connector: { ...running, operation: { ...operation, phase: 'cancelling' } } })
    vi.mocked(connectorsApi.detail).mockResolvedValue({ connector: done })
    const check = useConnectorStore.getState().act('feishu', 'check')
    useConnectorStore.setState({ items: [running] })
    await useConnectorStore.getState().act('feishu', 'cancel')
    release()
    await check
    expect(connectorsApi.action).toHaveBeenLastCalledWith('feishu', 'cancel', { operationId: 'now' })
    expect(useConnectorStore.getState().items).toEqual([done])
    expect(useConnectorStore.getState().pending.feishu).toBe(false)
  })
  it('reads back a lost action response without replaying it or discarding the original failure', async () => {
    vi.mocked(connectorsApi.action).mockRejectedValue(new Error('lost response'))
    vi.mocked(connectorsApi.detail).mockResolvedValue({ connector: { ...item, installed: true } })
    await useConnectorStore.getState().act('feishu', 'prepare')
    expect(connectorsApi.action).toHaveBeenCalledTimes(1)
    expect(useConnectorStore.getState().items[0]?.installed).toBe(true)
    expect(useConnectorStore.getState().error).toContain('lost response')
  })
  it('does not overwrite action results with an older list response', async () => {
    let resolve!: (value: { items: ConnectorDto[] }) => void
    vi.mocked(connectorsApi.list).mockReturnValue(new Promise(r => { resolve = r }))
    const refresh = useConnectorStore.getState().refresh()
    vi.mocked(connectorsApi.action).mockResolvedValue({ connector: { ...item, status: 'ready' } })
    await useConnectorStore.getState().act('feishu', 'check')
    resolve({ items: [item] })
    await refresh
    expect(useConnectorStore.getState().items[0]?.status).toBe('ready')
  })
  it('ignores a response after its page aborts', async () => {
    const controller = new AbortController()
    vi.mocked(connectorsApi.list).mockImplementation(async () => { controller.abort(); return { items: [] } })
    await useConnectorStore.getState().refresh(controller.signal)
    expect(useConnectorStore.getState().items).toEqual([item])
  })
  it('keeps failed actions visible and never synthesizes a ready state', async () => {
    vi.mocked(connectorsApi.action).mockRejectedValue(new Error('offline'))
    await useConnectorStore.getState().act('feishu', 'authenticate')
    expect(useConnectorStore.getState().error).toContain('offline')
    expect(useConnectorStore.getState().items).toEqual([item])
    expect(useConnectorStore.getState().pending.feishu).toBe(false)
  })
})
