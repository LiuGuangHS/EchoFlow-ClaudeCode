import { createHash } from 'node:crypto'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadSafeOutboundFile, loadSafeOutboundImage } from '../common/attachment/outbound-image.js'
import { imageExtensionForMime, inferMimeFromFileName } from '../common/attachment/mime.js'
import { createWechatClientId } from './protocol.js'
import { textItems, type WechatDeliveryItem, type WechatPayload } from './delivery.js'

/** Retain a split Markdown destination across buffer flushes, including inline image data. */
export class WechatOutput {
  private tail = ''
  private readonly seen = new Set<string>()

  take(text: string, complete: boolean): WechatDeliveryItem[] {
    let body = this.tail + text
    this.tail = ''
    if (!complete) {
      const pending = /(?:!$|!?\[[^\]\n]*(?:\](?:\([^\n)]*)?)?$|(?:^|\n)MEDIA:[^\n]*$)/i.exec(body)
      if (pending) {
        this.tail = body.slice(pending.index)
        body = body.slice(0, pending.index)
      }
    }
    const items: WechatDeliveryItem[] = []
    let start = 0
    const pattern = /(!?)\[[^\]\n]*\]\(([^)\n]+)\)|^MEDIA:\s*(.+)$/gim
    for (const match of body.matchAll(pattern)) {
      const source = (match[2] ?? match[3]!).trim().replace(/^<(.+)>$/, '$1')
      const image = match[1] === '!' || source.startsWith('data:image/')
      if (!image && !match[3] && (/^https?:/i.test(source) || !inferMimeFromFileName(source))) continue
      items.push(...textItems(body.slice(start, match.index).trim()))
      start = match.index! + match[0].length
      if (this.seen.has(source)) continue
      this.seen.add(source)
      items.push({ clientId: createWechatClientId(), state: 'prepared', payload: { kind: 'media', source, image } })
    }
    items.push(...textItems(body.slice(start).trim()))
    return items
  }
}

type Media = Extract<WechatPayload, { kind: 'media' }>

export async function loadWechatUpload(payload: Media, workDir?: string) {
  if (!workDir) return null
  const { source } = payload
  const inline = /^data:(image\/[\w+.-]+);base64,([\w+/]+=*)$/i.exec(source)
  if (inline) {
    const mime = inline[1]!.toLowerCase()
    const loaded = await loadSafeOutboundImage({
      id: 'wechat-inline', source: { kind: 'base64', data: inline[2]!, mime },
    }, workDir)
    if (!loaded.ok || !loaded.buffer.length) return null
    return { kind: 'image' as const, name: 'image.' + imageExtensionForMime(mime), buffer: loaded.buffer }
  }
  if (/^(?:https?:|data:|[/\\]{2})/i.test(source)) return null
  const path = source.startsWith('file://') ? fileURLToPath(source) : resolve(workDir, source)
  const mime = inferMimeFromFileName(path)
  if (!mime || (payload.image && !mime.startsWith('image/'))) return null
  const kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'file'
  const loaded = kind === 'image'
    ? await loadSafeOutboundImage({ id: 'wechat-image', source: { kind: 'path', path, mime } }, workDir)
    : await loadSafeOutboundFile(path, workDir, mime)
  if (!loaded.ok || !loaded.buffer.length) return null
  const digest = createHash('sha256').update(loaded.buffer).digest('hex')
  if (payload.digest && digest !== payload.digest) return null
  payload.digest = digest
  return { kind, name: basename(path), buffer: loaded.buffer } as const
}
