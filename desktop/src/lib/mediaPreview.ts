import { getAuthToken, getBaseUrl } from '@/api/client'
import { workspaceMediaKind } from './fileCapabilities'
import { previewFsUrl } from './handlePreviewLink'

export const MAX_BUFFERED_MEDIA_BYTES = 50 * 1024 * 1024

export function workspaceMediaUrl(sessionId: string, path: string, version?: string, mediaToken?: string) {
  // The browser collapses parent segments before sending a request. Only a
  // sandboxed file URL may be used here, even if a tab was restored from disk.
  if (!/^[\w-]+$/.test(sessionId) || path.split(/[\\/]/).includes('..') || !workspaceMediaKind(path)) return ''
  const url = new URL(previewFsUrl(getBaseUrl(), sessionId, path))
  if (version) url.searchParams.set('v', version)
  if (mediaToken) url.searchParams.set('mt', mediaToken)
  return url.href
}

export function serverMediaUrl(src: string): URL | null {
  let target: URL
  try { target = new URL(src) } catch { return null }
  const base = new URL(getBaseUrl())
  if (!/^https?:$/.test(target.protocol) || target.origin !== base.origin || target.username || target.password) return null
  const prefix = base.pathname.replace(/\/$/, '') + '/'
  if (!target.pathname.startsWith(prefix)) return null
  const route = target.pathname.slice(prefix.length)
  if (!/^(?:preview-fs\/[\w-]+\/|local-file\/).+/.test(route) || !workspaceMediaKind(route)) return null
  return target
}

/** A browser media element cannot attach a bearer header. A fallback download
 * needs a byte cap even for chunked responses and must never follow a redirect. */
export async function fetchMediaBlob(src: string, signal: AbortSignal): Promise<Blob> {
  const url = serverMediaUrl(src)
  if (!url) throw new Error('Invalid media URL')
  const token = getAuthToken()
  const response = await fetch(url.href, {
    signal, redirect: 'error', cache: 'no-store', credentials: 'same-origin',
    headers: token ? { Authorization: 'Bearer ' + token } : {},
  })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_BUFFERED_MEDIA_BYTES) {
    await response.body?.cancel()
    throw new Error('Media is unavailable')
  }
  const reader = response.body.getReader()
  let size = 0
  const parts: BlobPart[] = []
  try {
    for (;;) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BUFFERED_MEDIA_BYTES) {
        await reader.cancel()
        throw new Error('Media is too large')
      }
      parts.push(new Uint8Array(value))
    }
    signal.throwIfAborted()
    return new Blob(parts, { type: response.headers.get('content-type') ?? '' })
  } finally {
    reader.releaseLock()
  }
}
