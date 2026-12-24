import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAuthToken, setBaseUrl, getBaseUrl } from '@/api/client'
import { fetchMediaBlob, MAX_BUFFERED_MEDIA_BYTES, workspaceMediaUrl } from './mediaPreview'

const originalBase = getBaseUrl()
const base = 'https://media.example.test/host'
const url = base + '/preview-fs/s1/clip.mp4'
const signal = new AbortController().signal

afterEach(() => {
  setAuthToken(null)
  setBaseUrl(originalBase)
  vi.unstubAllGlobals()
})

describe('server media fallback', () => {
  it('scopes credentials to the configured host and its own file routes and forbids redirects', async () => {
    setBaseUrl(base)
    setAuthToken('fixture-only')
    const request = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'video/mp4' } }))
    vi.stubGlobal('fetch', request)
    for (const bad of [
      url.replace('media.', 'other.'), base + '/api/sessions/a.mp4', url.replace('/host/', '/another/'),
      url + '/../../../../api/a.mp4', url.replace('mp4', 'html'), 'file:///tmp/song.mp3',
    ]) await expect(fetchMediaBlob(bad, signal)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
    const scoped = workspaceMediaUrl('s1', 'clip.mp4', 'v2', 'file-grant')
    expect(scoped).toBe(url + '?v=v2&mt=file-grant')
    expect(workspaceMediaUrl('s1', '../../api/example.mp4')).toBe('')
    expect((await fetchMediaBlob(scoped, signal)).size).toBe(3)
    expect(request).toHaveBeenCalledWith(scoped, expect.objectContaining({
      signal, redirect: 'error', headers: { Authorization: 'Bearer fixture-only' },
    }))
  })

  it('bounds announced and unannounced bodies and closes either rejected stream', async () => {
    setBaseUrl(base)
    const cancel = vi.fn()
    const read = vi.fn(async () => ({ done: false, value: { byteLength: MAX_BUFFERED_MEDIA_BYTES + 1 } }))
    const releaseLock = vi.fn()
    const body = { cancel, getReader: () => ({ read, cancel, releaseLock }) }
    const headers = new Headers({ 'Content-Length': String(MAX_BUFFERED_MEDIA_BYTES + 1) })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, headers, body })))
    await expect(fetchMediaBlob(url, signal)).rejects.toThrow()
    expect(read).not.toHaveBeenCalled()
    headers.delete('Content-Length')
    await expect(fetchMediaBlob(url, signal)).rejects.toThrow()
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(releaseLock).toHaveBeenCalledTimes(1)
  })
})
