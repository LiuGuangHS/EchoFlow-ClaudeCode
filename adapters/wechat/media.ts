import crypto from 'node:crypto'
import { AttachmentStore } from '../common/attachment/attachment-store.js'
import type { LocalAttachment } from '../common/attachment/attachment-types.js'
import { type WechatMessageItem, WECHAT_CDN, wechatCdnUrl } from './protocol.js'
import { FILE_MAX_BYTES, IMAGE_MAX_BYTES, checkAttachmentLimit } from '../common/attachment/attachment-limits.js'
import { readResponseBytes, withDeadline, type TransportOptions } from '../common/transport.js'

export type WechatMediaCandidate = {
  kind: 'image' | 'file'
  name: string
  mimeType?: string
  url?: string
  encryptQueryParam?: string
  aesKey?: string
}

export function collectWechatMediaCandidates(items: WechatMessageItem[] = []): WechatMediaCandidate[] {
  const candidates: WechatMediaCandidate[] = []
  const seen = new Set<string>()
  const quoted = items.flatMap(item => item.ref_msg?.message_item ?? [])
  for (const item of [...items, ...quoted]) {
    const image = item.type === 2 ? item.image_item : undefined
    const file = item.type === 4 ? item.file_item : undefined
    const video = item.type === 5 ? item.video_item : undefined
    if (!image && !file && !video) continue
    const media = image?.media ?? file?.media ?? video?.media ?? item.media ?? image?.thumb_media
    const url = media?.full_url || image?.url
    const handle = media?.encrypt_query_param
    if (!url && !handle) continue
    const id = JSON.stringify([item.type, handle || url])
    if (seen.has(id)) continue
    seen.add(id)
    const suffix = item.msg_id ?? crypto.randomUUID()
    const name = image ? `wechat-image-${suffix}.jpg` : video ? `wechat-video-${suffix}.mp4`
      : file?.file_name || `wechat-file-${suffix}`
    candidates.push({
      kind: image ? 'image' : 'file',
      name,
      mimeType: image ? 'image/jpeg' : video ? 'video/mp4' : inferMime(name),
      url,
      encryptQueryParam: handle,
      aesKey: image?.aeskey || media?.aes_key,
    })
  }
  return candidates
}

export class WechatMediaService {
  constructor(private readonly store: AttachmentStore, private readonly options: TransportOptions = {}) {}

  async downloadCandidate(
    candidate: WechatMediaCandidate,
    sessionId: string,
  ): Promise<LocalAttachment> {
    const encrypted = await withDeadline('WeChat download', signal => fetchWechatMediaBytes(candidate, signal), this.options)
    const buffer = candidate.aesKey ? decryptAesEcb(encrypted, parseAesKey(candidate.aesKey)) : encrypted
    const limit = checkAttachmentLimit(candidate.kind, buffer.byteLength, candidate.mimeType)
    if (limit.ok !== true) throw Error(limit.hint)
    const target = this.store.resolvePath('wechat', sessionId, candidate.name)
    const path = await this.store.write(target, buffer)
    return {
      kind: candidate.kind,
      name: candidate.name,
      path,
      buffer,
      size: buffer.length,
      mimeType: candidate.mimeType ?? (candidate.kind === 'image' ? 'image/jpeg' : 'application/octet-stream'),
    }
  }
}

async function fetchWechatMediaBytes(candidate: WechatMediaCandidate, signal: AbortSignal): Promise<Buffer> {
  const url = candidate.url || buildCdnDownloadUrl(candidate.encryptQueryParam)
  if (!url) throw new Error('WeChat media item is missing a download URL')
  const resp = await fetch(wechatCdnUrl(url), { signal, redirect: 'error' })
  if (!resp.ok) {
    void resp.body?.cancel().catch(() => {})
    throw new Error(`WeChat media download failed: ${resp.status} ${resp.statusText}`)
  }
  const limit = candidate.kind === 'image' ? IMAGE_MAX_BYTES : FILE_MAX_BYTES
  return readResponseBytes(resp, signal, limit + (candidate.aesKey ? 16 : 0))
}

function buildCdnDownloadUrl(encryptQueryParam?: string): string | null {
  if (!encryptQueryParam) return null
  const url = new URL('download', WECHAT_CDN)
  url.searchParams.set('encrypted_query_param', encryptQueryParam)
  return url.toString()
}

function parseAesKey(aesKeyBase64: string): Buffer {
  if (/^[0-9a-fA-F]{32}$/.test(aesKeyBase64)) return Buffer.from(aesKeyBase64, 'hex')
  const decoded = Buffer.from(aesKeyBase64, 'base64')
  if (decoded.length === 16) return decoded
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString('ascii'))) {
    return Buffer.from(decoded.toString('ascii'), 'hex')
  }
  throw new Error(`WeChat AES key must decode to 16 bytes, got ${decoded.length}`)
}

function decryptAesEcb(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = crypto.createDecipheriv('aes-128-ecb', key, null)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

function inferMime(fileName?: string): string | undefined {
  const ext = fileName?.split('.').pop()?.toLowerCase()
  if (!ext) return undefined
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'pdf') return 'application/pdf'
  if (ext === 'txt') return 'text/plain'
  return undefined
}
