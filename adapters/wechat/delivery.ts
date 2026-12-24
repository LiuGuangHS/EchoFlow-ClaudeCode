import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getEchoFlowInternalDir } from '../../src/utils/echoFlowConfigRoot.js'
import { resolveManagedStoragePath } from '../../src/utils/managedStoragePath.js'
import { splitMessage } from '../common/format.js'
import { createWechatClientId } from './protocol.js'

export type WechatPayload =
  | { kind: 'text'; text: string }
  | { kind: 'media'; source: string; image: boolean; digest?: string }

export type WechatDeliveryItem = {
  clientId: string
  state: 'prepared' | 'confirmed' | 'rejected' | 'unknown' | 'skipped'
  payload?: WechatPayload
}

export type WechatBatch = {
  id: string
  sessionId: string | null
  requestId?: string
  closed?: boolean
  revision: number
  items: WechatDeliveryItem[]
}

type DeliveryFile = { version: 1; batches: WechatBatch[] }

export function textItems(text: string): WechatDeliveryItem[] {
  return splitMessage(text, 3500).filter(chunk => chunk.trim()).map(chunk => ({
    clientId: createWechatClientId(), state: 'prepared', payload: { kind: 'text', text: chunk },
  }))
}

export function createBatch(sessionId: string | null, items: WechatDeliveryItem[], requestId?: string): WechatBatch {
  return { id: randomUUID(), sessionId, requestId, items, revision: 0 }
}

function validItem(item: WechatDeliveryItem): boolean {
  if (!item || typeof item.clientId !== 'string' || !item.clientId) return false
  if (['confirmed', 'skipped', 'unknown'].includes(item.state)) return true
  if (item.state !== 'prepared' && item.state !== 'rejected') return false
  const payload = item.payload
  if (payload?.kind === 'text') return typeof payload.text === 'string'
  return payload?.kind === 'media' && typeof payload.source === 'string' && typeof payload.image === 'boolean'
}

/** A message has an unknown result from the instant it may have left the process. */
export class WechatDeliveryJournal {
  constructor(private readonly accountId: string) {}

  private file(chatId: string): string {
    const key = createHash('sha256').update(JSON.stringify([this.accountId, chatId])).digest('hex')
    return resolveManagedStoragePath(join(getEchoFlowInternalDir(), 'wechat-delivery', key + '.json'), 'WeChat delivery')
  }

  private read(chatId: string): DeliveryFile {
    try {
      const data = JSON.parse(readFileSync(this.file(chatId), 'utf8')) as DeliveryFile
      if (data.version !== 1 || !Array.isArray(data.batches) || !data.batches.every(batch =>
        typeof batch.id === 'string' && (batch.sessionId === null || typeof batch.sessionId === 'string') &&
        Number.isSafeInteger(batch.revision) && Array.isArray(batch.items) && batch.items.every(validItem),
      )) throw Error('Invalid delivery data')
      return data
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, batches: [] }
      throw Error('微信投递记录无法读取，已保留原件。')
    }
  }

  list(chatId: string, sessionId: string | null): WechatBatch[] {
    return this.read(chatId).batches.filter(batch => batch.sessionId === sessionId && !batch.closed)
  }

  save(chatId: string, batch: WechatBatch): void {
    const file = this.file(chatId)
    const data = this.read(chatId)
    const previous = data.batches.find(item => item.id === batch.id)
    if ((previous?.revision ?? 0) !== batch.revision) throw Error('微信投递状态已更新，请先用 /delivery 查询。')
    const next = { ...batch, revision: batch.revision + 1 }
    const others = data.batches.filter(item => item.id !== batch.id && !item.closed)
    // Keep pending approval receipts until the owner settles them, even across restarts.
    data.batches = [next, ...others.filter((item, index) => index < 19 || item.requestId)]
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const temporary = file + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temporary, JSON.stringify(data), { mode: 0o600, flag: 'wx', flush: true })
      renameSync(temporary, file)
      batch.revision = next.revision
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  close(chatId: string, batch: WechatBatch): void {
    batch.closed = true
    batch.items = []
    this.save(chatId, batch)
  }
}

export function describeDelivery(batch: WechatBatch): string {
  const count = (state: WechatDeliveryItem['state']) => batch.items.filter(item => item.state === state).length
  const retryable = batch.items.flatMap((item, index) =>
    item.state === 'rejected' || item.state === 'prepared' ? [index + 1] : [])
  return [
    `微信投递批次 ${batch.id}`,
    `已确认 ${count('confirmed')}，明确拒绝 ${count('rejected')}，未知 ${count('unknown')}，未发送 ${count('prepared')}，跳过 ${count('skipped')}`,
    count('skipped') ? '部分附件不可用，请检查当前项目目录、格式和大小。' : '',
    retryable.length ? `可补发第 ${retryable.join('、')} 项。发送 /retry ${batch.id}，可在末尾加单项编号。` : '',
    count('unknown') ? '缺少有效回执，请在微信聊天记录中核对。未知项已锁定。' : '',
  ].filter(Boolean).join('\n')
}
