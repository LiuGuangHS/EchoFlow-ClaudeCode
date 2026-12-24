import type { ApiClient, ToolImageVariant } from './client'
import type { ToolImage } from './types'

/** Thumbnails stay while the conversation is open; originals are large, keep only a few. */
const THUMB_CACHE_CHARS = 16 * 1024 * 1024
const FULL_CACHE_ENTRIES = 3
const RASTER_URI = /^data:image\/(?:apng|avif|gif|jpeg|png|webp);base64,[a-z0-9+/]+={0,2}$/i
type ImageClient = Pick<ApiClient, 'image'> & Partial<Pick<ApiClient, 'get'>>

async function workspaceImage(client: ImageClient, session: string | undefined, path: string, signal: AbortSignal) {
  if (!client.get || !session || /[\\:\x00-\x1f\x7f]/.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('图片地址无效')
  const file = await client.get<{ state: string; previewType?: string; dataUrl?: string }>(
    session + '/workspace/file?path=' + encodeURIComponent(path), { signal }
  )
  const uri = file?.dataUrl
  if (file?.state !== 'ok' || file.previewType !== 'image' || typeof uri !== 'string' ||
      uri.length > THUMB_CACHE_CHARS || !RASTER_URI.test(uri)) throw new Error('无法预览这张图片')
  return uri
}

/** Cache identity: workspace previews by path, URL images by URL (and generation, when known). */
const imageKey = (image: ToolImage) =>
  image.workspacePath ? 'file:' + image.workspacePath
    : image.url ? (image.version ? `${image.url}\n${image.version}` : image.url)
      : undefined
export type ToolImageLoader = {
  clear(): void
  /** A URI that can be drawn right now: an inline image or a finished download. */
  peek(image: ToolImage, variant: ToolImageVariant): string | undefined
  load(image: ToolImage, variant: ToolImageVariant): Promise<string>
}

/** Older computers inline the bytes; draw them directly. */
export function inlineToolImageUri(image: ToolImage): string | undefined {
  return image.data ? `data:${image.mimeType};base64,${image.data}` : undefined
}

/**
 * Downloads referenced tool images through the host's API client, so they use
 * the same credential, origin check, redirect refusal and timeouts as history.
 * Concurrent requests for one image share a download; failures are not cached.
 */
export function createToolImageLoader(client: ImageClient, sessionId?: string): ToolImageLoader {
  const session = sessionId ? '/api/sessions/' + encodeURIComponent(sessionId) : undefined
  const thumbs = new Map<string, string>()
  const fulls = new Map<string, string>()
  const pending = new Map<string, Promise<string>>()
  let controller = new AbortController()
  let thumbChars = 0

  const remember = (variant: ToolImageVariant, url: string, uri: string) => {
    const cache = variant === 'thumb' ? thumbs : fulls
    const previous = cache.get(url)
    if (previous !== undefined) {
      cache.delete(url)
      if (variant === 'thumb') thumbChars -= previous.length
    }
    cache.set(url, uri)
    if (variant === 'thumb') {
      thumbChars += uri.length
      for (const [oldest, value] of thumbs) {
        if (thumbChars <= THUMB_CACHE_CHARS || oldest === url) break
        thumbs.delete(oldest)
        thumbChars -= value.length
      }
    } else {
      for (const oldest of fulls.keys()) {
        if (fulls.size <= FULL_CACHE_ENTRIES) break
        fulls.delete(oldest)
      }
    }
  }

  return {
    clear() {
      pending.clear()
      controller.abort()
      controller = new AbortController()
      thumbs.clear()
      fulls.clear()
      thumbChars = 0
    },
    peek(image, variant) {
      const inline = inlineToolImageUri(image)
      const url = imageKey(image)
      if (inline || !url) return inline
      return (image.workspacePath || variant === 'thumb' ? thumbs : fulls).get(url)
    },
    load(image, variant) {
      const ready = this.peek(image, variant)
      if (ready) return Promise.resolve(ready)
      const entryKey = imageKey(image)
      if (!entryKey) return Promise.reject(new Error('图片没有可用的地址'))
      const url = image.url!
      if (image.workspacePath) variant = 'thumb'
      else if (session && !url.startsWith(session + '/tool-images/') && url.split('?')[0] !== session + '/media-image')
        return Promise.reject(new Error('图片属于其他会话'))
      const key = `${variant}\n${entryKey}`
      const running = pending.get(key)
      if (running) return running
      const bytes = image.workspacePath
        ? workspaceImage(client, session, image.workspacePath, controller.signal)
        : client.image(url, variant, { signal: controller.signal })
      const request = bytes.then(
        (uri) => {
          if (pending.get(key) !== request) return uri
          pending.delete(key)
          remember(variant, entryKey, uri)
          return uri
        },
        (error: unknown) => {
          if (pending.get(key) === request) pending.delete(key)
          throw error
        }
      )
      pending.set(key, request)
      return request
    },
  }
}
