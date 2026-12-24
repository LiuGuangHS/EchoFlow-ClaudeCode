import path from 'node:path'
import { AttachmentStore } from '../common/attachment/attachment-store.js'
import type { LocalAttachment } from '../common/attachment/attachment-types.js'
import type { DingTalkAttachmentCandidate } from './helpers.js'
import { FILE_MAX_BYTES, IMAGE_MAX_BYTES } from '../common/attachment/attachment-limits.js'
import { readResponseBytes, withDeadline, type TransportOptions } from '../common/transport.js'

const DINGTALK_API = 'https://api.dingtalk.com'

export class DingTalkMediaService {
  constructor(private readonly store: AttachmentStore, private readonly options: TransportOptions = {}) {}

  async downloadCandidate(
    candidate: DingTalkAttachmentCandidate,
    sessionId: string,
    opts: { clientId: string; accessToken: string },
  ): Promise<LocalAttachment> {
    const downloadUrl = candidate.url || await withDeadline('DingTalk downloadCode exchange',
      signal => this.resolveDownloadUrl(candidate.downloadCode, opts, signal), this.options)
    if (!downloadUrl) throw new Error('DingTalk media item is missing a download URL')

    const { buffer, contentType } = await withDeadline('DingTalk download', async signal => {
      const resp = await fetch(downloadUrl, { signal })
      if (!resp.ok) {
        void resp.body?.cancel().catch(() => {})
        throw new Error(`DingTalk media download failed: ${resp.status}`)
      }
      const buffer = await readResponseBytes(resp, signal, candidate.kind === 'image' ? IMAGE_MAX_BYTES : FILE_MAX_BYTES)
      const contentType = resp.headers.get('content-type')?.split(';')[0] || inferMime(candidate.fileName, candidate.kind)
      return { buffer, contentType }
    }, this.options)
    const name = candidate.fileName || buildImageName(contentType)
    const target = this.store.resolvePath('dingtalk', sessionId, name)
    const savedPath = await this.store.write(target, buffer)

    return {
      kind: candidate.kind,
      name,
      path: savedPath,
      buffer,
      size: buffer.length,
      mimeType: contentType,
    }
  }

  private async resolveDownloadUrl(
    downloadCode: string | undefined,
    opts: { clientId: string; accessToken: string },
    signal: AbortSignal,
  ): Promise<string | null> {
    if (!downloadCode) return null
    const resp = await fetch(`${DINGTALK_API}/v1.0/robot/messageFiles/download`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-acs-dingtalk-access-token': opts.accessToken,
      },
      body: JSON.stringify({
        downloadCode,
        robotCode: opts.clientId,
      }),
    })
    const bytes = await readResponseBytes(resp, signal, 64 * 1024)
    const body = JSON.parse(bytes.toString()) as { downloadUrl?: string; message?: string } | null
    if (!resp.ok || !body?.downloadUrl) {
      throw new Error(body?.message || `DingTalk downloadCode exchange failed: ${resp.status}`)
    }
    return body.downloadUrl
  }
}

function buildImageName(mime?: string): string {
  const ext = mime?.includes('png')
    ? '.png'
    : mime?.includes('gif')
      ? '.gif'
      : mime?.includes('webp')
        ? '.webp'
        : '.jpg'
  return `dingtalk-image-${Date.now()}${ext}`
}

function inferMime(fileName: string | undefined, kind: 'image' | 'file'): string {
  if (kind === 'image') return 'image/jpeg'
  const ext = path.extname(fileName || '').toLowerCase()
  if (ext === '.pdf') return 'application/pdf'
  if (ext === '.txt') return 'text/plain'
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.webp') return 'image/webp'
  return 'application/octet-stream'
}
