/**
 * Telegram media service — wraps grammY download/upload helpers.
 *
 * Telegram file download flow:
 *   1. bot.api.getFile(file_id)  → { file_path }
 *   2. GET https://api.telegram.org/file/bot<token>/<file_path>
 */

import { InputFile, type Bot } from 'grammy'
import { AttachmentStore } from '../common/attachment/attachment-store.js'
import type { LocalAttachment } from '../common/attachment/attachment-types.js'
import { FILE_MAX_BYTES, IMAGE_MAX_BYTES } from '../common/attachment/attachment-limits.js'
import { readResponseBytes, withDeadline, type TransportOptions } from '../common/transport.js'

function extOf(fileName?: string): string {
  if (!fileName) return ''
  const m = /\.([^./\\]+)$/.exec(fileName)
  return m ? m[1]!.toLowerCase() : ''
}

function classifyKind(mime: string | undefined, fileName: string): 'image' | 'file' {
  if (mime?.startsWith('image/')) return 'image'
  const ext = extOf(fileName)
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic'].includes(ext)) return 'image'
  return 'file'
}

export interface DownloadHint {
  fileName?: string
  mimeType?: string
}

export class TelegramMediaService {
  constructor(
    private readonly bot: Bot,
    private readonly store: AttachmentStore,
    private readonly options: TransportOptions = {},
  ) {}

  async downloadFile(
    fileId: string,
    sessionId: string,
    hint: DownloadHint = {},
  ): Promise<LocalAttachment> {
    const file = await withDeadline('Telegram getFile', signal => this.bot.api.getFile(fileId, signal as never), this.options)
    if (!file.file_path) {
      throw new Error(`[TelegramMedia] getFile returned no file_path for ${fileId}`)
    }
    const token = (this.bot as unknown as { token: string }).token
    const url = `https://api.telegram.org/file/bot${token}/${file.file_path}`
    const fallbackName = file.file_path.split('/').pop() || fileId
    const name = hint.fileName ?? fallbackName
    const { buffer, mime, kind } = await withDeadline('Telegram download', async signal => {
      const resp = await fetch(url, { signal: signal as RequestInit['signal'] })
      if (!resp.ok) {
        void resp.body?.cancel().catch(() => {})
        throw new Error(`[TelegramMedia] fetch failed: ${resp.status}`)
      }
      const mime = hint.mimeType ?? resp.headers.get('content-type')?.split(';')[0] ?? undefined
      const kind = classifyKind(mime, name)
      const buffer = await readResponseBytes(resp, signal as never, kind === 'image' ? IMAGE_MAX_BYTES : FILE_MAX_BYTES)
      return { buffer, mime, kind }
    }, this.options)
    const target = this.store.resolvePath('telegram', sessionId, name)
    await this.store.write(target, buffer)
    return {
      kind,
      name,
      path: target,
      size: buffer.length,
      mimeType: mime ?? (kind === 'image' ? 'image/png' : 'application/octet-stream'),
      buffer,
    }
  }

  async sendPhoto(chatId: number, buffer: Buffer, caption?: string): Promise<void> {
    await withDeadline('Telegram sendPhoto', signal => this.bot.api.sendPhoto(
      chatId,
      new InputFile(buffer),
      caption ? { caption } : undefined,
      signal as never,
    ), this.options)
  }

  async sendDocument(
    chatId: number,
    buffer: Buffer,
    fileName: string,
    caption?: string,
  ): Promise<void> {
    await withDeadline('Telegram sendDocument', signal => this.bot.api.sendDocument(
      chatId,
      new InputFile(buffer, fileName),
      caption ? { caption } : undefined,
      signal as never,
    ), this.options)
  }
}
