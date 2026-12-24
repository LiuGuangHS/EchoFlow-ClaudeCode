import { afterEach, beforeEach, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { AttachmentStore } from '../attachment/attachment-store.js'
import { TelegramMediaService } from '../../telegram/media.js'
import { FeishuMediaService } from '../../feishu/media.js'
import { DingTalkMediaService } from '../../dingtalk/media.js'
import { WechatMediaService } from '../../wechat/media.js'
import type { Bot } from 'grammy'
import type { Client } from '@larksuiteoapi/node-sdk'

const originalFetch = globalThis.fetch
let root: string
let store: AttachmentStore
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'im-download-'))
  store = new AttachmentStore({ root })
})
afterEach(async () => {
  globalThis.fetch = originalFetch
  await rm(root, { recursive: true, force: true })
})

const mediaUrl = 'https://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=fixture'
const options = { timeoutMs: 30 }

async function guarded<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('fixture watchdog')), 300)
    })])
  } finally {
    clearTimeout(timer)
  }
}

it.each(['Telegram', 'WeChat', 'DingTalk exchange', 'DingTalk download'] as const)(
  'cancels a stalled %s response body and accepts a later download',
  async platform => {
    let cancelled = false
    let stalled = true
    let aborted = false
    globalThis.fetch = (async (url, init) => {
      const exchange = String(url).endsWith('/messageFiles/download')
      if (stalled && (platform === 'DingTalk exchange') === exchange) {
        init?.signal?.addEventListener('abort', () => { aborted = true })
        return new Response(new ReadableStream({ cancel() { cancelled = true } }))
      }
      return exchange ? Response.json({ downloadUrl: mediaUrl }) : new Response('img')
    }) as typeof fetch
    const bot = { token: 'fixture', api: { getFile: async () => ({ file_path: 'pic.png' }) } }
    const telegram = new TelegramMediaService(bot as unknown as Bot, store, options)
    const wechat = new WechatMediaService(store, options)
    const ding = new DingTalkMediaService(store, options)
    function download() {
      if (platform === 'Telegram') return telegram.downloadFile('id', 'session')
      if (platform === 'WeChat') return wechat.downloadCandidate({ kind: 'image', name: 'pic.png', url: mediaUrl }, 'session')
      return ding.downloadCandidate({ kind: 'image', downloadCode: 'code' }, 'session', { clientId: 'id', accessToken: 'fixture' })
    }
    await expect(guarded(download())).rejects.toThrow(/timed out/i)
    expect(aborted).toBe(true)
    expect(cancelled).toBe(true)
    stalled = false
    expect((await download()).buffer.toString()).toBe('img')
  }, 750,
)

it('cancels Telegram metadata lookup and external cancellation settles an uncooperative fetch', async () => {
  const controller = new AbortController()
  let lookup: AbortSignal | undefined
  const bot = { api: { getFile: (_: string, signal: AbortSignal) => {
    lookup = signal
    return new Promise(() => {})
  } } }
  const telegram = new TelegramMediaService(bot as unknown as Bot, store, options)
  await expect(guarded(telegram.downloadFile('id', 'session'))).rejects.toThrow(/timed out/i)
  expect(lookup?.aborted).toBe(true)
  globalThis.fetch = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch
  const wechat = new WechatMediaService(store, { signal: controller.signal })
  const reply = wechat.downloadCandidate({ kind: 'image', name: 'pic.png', url: mediaUrl }, 'session')
  controller.abort()
  await expect(guarded(reply)).rejects.toThrow(/abort/i)
}, 750)

it('destroys a stalled Feishu SDK stream and stages only the next successful response', async () => {
  const body = new PassThrough()
  let next = body
  const sdk = { im: { messageResource: { get: async () => ({ getReadableStream: () => next }) } } }
  const feishu = new FeishuMediaService(sdk as unknown as Client, store, options)
  const download = () => feishu.downloadResource({ messageId: 'm', fileKey: 'image', kind: 'image', sessionId: 's' })
  await expect(guarded(download())).rejects.toThrow(/timed out/i)
  expect(body.destroyed).toBe(true)
  next = new PassThrough()
  next.end('picture')
  expect((await download()).buffer.toString()).toBe('picture')
}, 750)
