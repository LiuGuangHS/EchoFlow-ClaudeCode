import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, getBaseUrl, setBaseUrl } from '@/api/client'
import { parseTheme, type ThemeSnapshot } from '@/api/themes'
import { createThemeStore } from './themeStore'

const manifest = parseTheme({ schemaVersion: 1, name: 'Ocean', baseGround: 'light', tokens: { '--cc-ac': '#243d71' } })
function snapshot(revision: number, name = 'Ocean'): ThemeSnapshot {
  return {
    schemaVersion: 1, revision, activeId: 'ocean',
    themes: [{ id: 'ocean', createdAt: '2026-01-01', updatedAt: '2026-01-02', manifest: { ...manifest, name } }],
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

class Channel {
  static open = new Set<Channel>()
  static sent: unknown[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  constructor() { Channel.open.add(this) }
  postMessage(data: unknown) {
    Channel.sent.push(data)
    for (const peer of Channel.open) {
      if (peer !== this) peer.onmessage?.({ data })
    }
  }
  close() { Channel.open.delete(this) }
}

let store: ReturnType<typeof createThemeStore>
const read = () => store.getState()
const cleanup: Array<() => void> = []

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', Channel)
  vi.spyOn(api, 'get').mockResolvedValue(snapshot(8))
  vi.spyOn(api, 'post').mockResolvedValue(snapshot(9))
  store = createThemeStore()
})

afterEach(() => {
  for (const close of cleanup.splice(0)) close()
  expect(Channel.open.size).toBe(0)
  Channel.sent = []
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function start(host = 'host-a') {
  cleanup.push(read().connect(host, 1))
  await vi.waitFor(() => expect(read().snapshot?.revision).toBe(8))
}

describe('theme store connection lifetime', () => {
  it('rejects a manual selection for an obsolete URL before the host change notification', async () => {
    const original = getBaseUrl()
    vi.mocked(api.get).mockResolvedValueOnce({ ...snapshot(8), activeId: null })
    await start()
    read().start('paper', 'Preview')
    try {
      setBaseUrl('http://127.0.0.1:30009')
      expect(await read().apply(null)).toBe(false)
      expect(read().preview).toBe(true)
      expect(api.post).not.toHaveBeenCalled()
    } finally {
      setBaseUrl(original)
    }
  })
  it('honors a built-in selection made while the initial custom theme is still loading', async () => {
    const delayed = deferred<ThemeSnapshot>()
    vi.mocked(api.get).mockReturnValueOnce(delayed.promise)
    vi.mocked(api.post).mockResolvedValueOnce({ ...snapshot(9), activeId: null })
    cleanup.push(read().connect('host-a', 1))
    const selected = read().apply(null)
    delayed.resolve(snapshot(8))
    expect(await selected).toBe(true)
    expect(api.post).toHaveBeenCalledWith('/api/themes/apply', { id: null, expectedRevision: 8 }, expect.anything())
    expect(read().snapshot?.activeId).toBeNull()
  })

  it('drops the pending built-in selection when the connection changes', async () => {
    const delayed = deferred<ThemeSnapshot>()
    vi.mocked(api.get).mockReturnValueOnce(delayed.promise)
    cleanup.push(read().connect('host-a', 1))
    const selected = read().apply(null)
    cleanup.push(read().connect('host-b', 2))
    delayed.resolve(snapshot(10))
    expect(await selected).toBe(false)
    expect(api.post).not.toHaveBeenCalled()
    expect(read().snapshot).toEqual(snapshot(8))
  })

  it('accepts a lower revision from another host while discarding old requests and local edits', async () => {
    await start()
    const response = deferred<ThemeSnapshot>()
    const write = deferred<ThemeSnapshot>()
    vi.mocked(api.get).mockReturnValueOnce(response.promise).mockResolvedValueOnce(snapshot(1, 'B'))
    vi.mocked(api.post).mockReturnValueOnce(write.promise)
    read().edit('ocean')
    read().patch({ name: 'A draft' })
    const load = read().refresh()
    const save = read().save(true)
    cleanup.push(read().connect('host-b', 2))
    expect(read().draft).toBeNull()
    expect(read().preview).toBe(false)
    expect(read().history).toHaveLength(0)
    expect(vi.mocked(api.post).mock.calls[0]![2]?.signal?.aborted).toBe(true)
    response.resolve(snapshot(13))
    write.resolve(snapshot(14))
    await Promise.all([load, save])
    expect(read().snapshot).toEqual(snapshot(1, 'B'))
    expect(Channel.sent).toEqual([])
  })

  it('drops a delayed asset and write after reconnecting to the same profile', async () => {
    await start()
    read().edit('ocean')
    const file = deferred<ArrayBuffer>()
    const image = read().importFile({ size: 2, arrayBuffer: () => file.promise } as File, 'wallpaper')
    const write = read().apply(null)
    cleanup.push(read().connect('host-a', 2))
    file.resolve(new ArrayBuffer(2))
    await Promise.all([image, write])
    expect(read().draft).toBeNull()
    expect(read().error).toBeNull()
    expect(read().snapshot).toEqual(snapshot(8))
    expect(Channel.sent).toEqual([])
  })

  it('rejects an older same-host response even when the fresh response arrived first', async () => {
    await start()
    const slow = deferred<ThemeSnapshot>()
    vi.mocked(api.get).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(snapshot(12))
    const pending = read().refresh()
    await read().refresh()
    slow.resolve(snapshot(9))
    await pending
    expect(read().snapshot?.revision).toBe(12)
  })

  it('syncs only committed changes between windows of the same host and never echoes them', async () => {
    await start()
    const peer = createThemeStore()
    const foreign = createThemeStore()
    cleanup.push(peer.getState().connect('host-a', 99), foreign.getState().connect('host-b', 1))
    await vi.waitFor(() => expect(peer.getState().snapshot?.revision).toBe(8))
    peer.getState().edit('ocean')
    peer.getState().patch({ name: 'Local only' })
    expect(read().draft).toBeNull()
    expect(Channel.sent).toEqual([])
    const next = { ...snapshot(9), activeId: null }
    vi.mocked(api.post).mockResolvedValueOnce(next)
    vi.mocked(api.get).mockResolvedValueOnce(next)
    expect(await read().apply(null)).toBe(true)
    await vi.waitFor(() => expect(peer.getState().snapshot).toEqual(next))
    expect(foreign.getState().snapshot?.revision).toBe(8)
    expect(peer.getState().draft?.name).toBe('Local only')
    expect(Channel.sent).toEqual([{ hostId: 'host-a', revision: 9 }])
    for (const channel of Channel.open) {
      channel.onmessage?.({ data: { revision: 10 } })
      channel.onmessage?.({ data: { hostId: 'host-a', revision: 7 } })
    }
    expect(api.get).toHaveBeenCalledTimes(4)
  })

  it('keeps an unsaved edit on conflict and allows saving as an independent copy', async () => {
    await start()
    read().edit('ocean')
    read().patch({ name: 'Local' })
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, { error: 'CONFLICT' }))
    vi.mocked(api.get).mockResolvedValueOnce(snapshot(9, 'Remote'))
    expect(await read().save(true)).toBe(false)
    expect(read().draft?.name).toBe('Local')
    expect(read().error).toBe('conflict')
    expect(read().snapshot?.themes[0]?.manifest.name).toBe('Remote')
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).toMatchObject({ targetId: 'ocean', expectedRevision: 8 })
    vi.mocked(api.post).mockResolvedValueOnce(snapshot(10, 'Local'))
    expect(await read().save(false, true)).toBe(true)
    expect(vi.mocked(api.post).mock.calls[1]?.[1]).not.toHaveProperty('targetId')
    expect(read().draft).toBeNull()
  })

  it('keeps the editor open on an empty undo, supports redo, and clears redo after a new edit', async () => {
    await start()
    read().edit('ocean')
    const original = read().draft!
    read().patch({ name: 'First' })
    read().patch({ name: 'Second' })

    read().undo()
    expect(read().draft?.name).toBe('First')
    read().undo()
    expect(read().draft).toEqual(original)
    read().undo()
    expect(read().draft).toEqual(original)
    expect(read().preview).toBe(true)

    read().redo()
    expect(read().draft?.name).toBe('First')
    read().redo()
    expect(read().draft?.name).toBe('Second')
    read().undo()
    expect(read().future).toHaveLength(1)
    read().patch({ name: 'Third' })
    expect(read().future).toHaveLength(0)
    read().redo()
    expect(read().draft?.name).toBe('Third')
  })

  it('protects input while saving and rejects bad imports or low contrast before applying', async () => {
    await start()
    read().edit('ocean')
    const pending = read().save(true)
    read().patch({ name: 'Later' })
    await pending
    expect(read().draft?.name).toBe('Later')
    read().patch({ tokens: { '--cc-t1': '#ffffff' } })
    expect(await read().save(true)).toBe(false)
    expect(read().error).toBe('contrast')
    read().undo()
    expect(read().draft?.name).toBe('Later')
    await read().importFile({ size: 2, arrayBuffer: async () => new ArrayBuffer(2) } as File)
    expect(read().error).toBe('invalid')
    expect(read().draft?.name).toBe('Later')
    expect(read().snapshot?.activeId).toBe('ocean')
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('previews an AI theme studio draft live and closes it when the tool preview ends', async () => {
    await start()
    const incoming = parseTheme({
      schemaVersion: 1, name: 'Sea breeze', baseGround: 'dark', base: 'dark',
      tokens: { '--cc-t1': '#FAFAFA' },
    })
    read().applyStudioPreview(incoming)
    expect(read().draft).toMatchObject({ name: 'Sea breeze', base: 'dark' })
    expect(read().targetId).toBeUndefined()
    expect(read().preview).toBe(true)
    read().applyStudioPreview(null)
    expect(read().draft).toBeNull()
    expect(read().preview).toBe(false)
    await vi.waitFor(() => expect(api.get).toHaveBeenCalled())
  })
})
