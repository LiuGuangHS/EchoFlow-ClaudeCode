import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enqueue } from '../../common/chat-queue.js'
import { createDecipheriv } from 'node:crypto'
import { getEchoFlowInternalDir } from '../../../src/utils/echoFlowConfigRoot.js'

const chat = 'fixture-user'
const base = 'https://wechat.fixture.invalid'
const request = { type: 'permission_request', requestId: 'approval', toolName: 'Read', input: { path: 'fixture' } }
const longRequest = { ...request, toolName: 'T'.repeat(3420) }
const snapshot = { type: 'permission_requests_snapshot', toolRequestIds: [request.requestId], turnActive: true }
const originalFetch = globalThis.fetch
const attempts: Array<{ to_user_id: string; client_id: string; context_token?: string; item_list: [{ text_item: { text: string } }] }> = []
const replies: Array<Response | Promise<Response> | Error> = []
const uploads: Buffer[] = []
const uploadRequests: Record<string, unknown>[] = []
let runtime: typeof import('../runtime.js')
let home: string
let savedEnv: Map<string, string | undefined>

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'wechat-approval-'))
  const env = {
    HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: home,
    ADAPTER_DEFAULT_PROJECT_DIR: home, ADAPTER_ALLOWED_PROJECT_ROOTS: home, ADAPTER_SERVER_URL: 'ws://fixture.invalid',
    WECHAT_ACCOUNT_ID: 'fixture-account', WECHAT_BOT_TOKEN: 'fixture-token', WECHAT_BASE_URL: base,
    ECHOFLOW_LOCAL_ACCESS_TOKEN: '',
  }
  savedEnv = new Map(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  await writeFile(join(home, 'adapters.json'), JSON.stringify({ wechat: { allowedUsers: [chat] } }))
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    if (url === 'http://fixture.invalid/api/sessions/power-activity-lease') return Response.json({ ok: true })
    if (url === base + '/ilink/bot/getuploadurl') {
      uploadRequests.push(JSON.parse(String(init?.body)))
      return Response.json({ ret: 0, upload_param: 'ticket+/=' })
    }
    if (url.startsWith('https://novac2c.cdn.weixin.qq.com/c2c/upload?')) {
      expect(new URL(url).searchParams.get('encrypted_query_param')).toBe('ticket+/=')
      uploads.push(Buffer.from(init?.body as Uint8Array))
      return new Response(null, { headers: { 'x-encrypted-param': 'uploaded-handle' } })
    }
    if (url !== `${base}/ilink/bot/sendmessage`) throw new Error(`Unexpected fixture request: ${url}`)
    attempts.push(JSON.parse(String(init?.body)).msg)
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return reply ?? Response.json({ ret: 0 })
  }) as typeof fetch
  runtime = await import(`../runtime.ts?fixture=${encodeURIComponent(home)}`)
})

afterEach(async () => {
  runtime?.typingController.destroy()
  runtime?.bridge.destroy()
  runtime?.dedup.destroy()
  attempts.length = replies.length = 0
  uploads.length = uploadRequests.length = 0
  globalThis.fetch = originalFetch
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(home, { recursive: true, force: true })
})

async function setContext() {
  await runtime.routeUserMessage({ message_id: 1, from_user_id: chat, context_token: 'fixture-context' })
}

let sequence = 20
async function command(text: string) {
  await runtime.routeUserMessage({ message_id: sequence++, from_user_id: chat, item_list: [{ type: 1, text_item: { text } }] })
  await enqueue(chat, async () => {})
  return attempts.at(-1)?.item_list[0]?.text_item?.text ?? ''
}

async function restart(account = 'fixture-account') {
  runtime.typingController.destroy()
  runtime.bridge.destroy()
  runtime.dedup.destroy()
  process.env.WECHAT_ACCOUNT_ID = account
  runtime = await import(`../runtime.ts?fixture=${encodeURIComponent(home)}-${sequence++}`)
}

it('preserves approval outcomes through a restart and never replays an uncertain chunk', async () => {
  replies.push(Response.json({ ret: 0 }), Response.json({ ret: 42 }))
  await expect(runtime.handleServerMessage(chat, longRequest)).rejects.toThrow('returned 42')
  await restart()
  await runtime.handleServerMessage(chat, snapshot)
  await runtime.handleServerMessage(chat, longRequest)
  expect(attempts).toHaveLength(3)
  expect(attempts[2]).toEqual(attempts[1])
  await restart()
  await runtime.handleServerMessage(chat, longRequest)
  expect(attempts).toHaveLength(3)
  expect(runtime.getRuntimeState(chat).pendingPermissionCount).toBe(1)
  const another = { ...request, requestId: 'uncertain' }
  replies.push(new Error('disconnected'))
  await expect(runtime.handleServerMessage(chat, another)).rejects.toThrow()
  await restart()
  await runtime.handleServerMessage(chat, another)
  expect(attempts).toHaveLength(4)
})

it('retains a future receipt file and will not replay an approval on a missing acknowledgement', async () => {
  replies.push(Response.json({ ret: 42 }))
  await expect(runtime.handleServerMessage(chat, request)).rejects.toThrow()
  const directory = join(getEchoFlowInternalDir(), 'wechat-delivery')
  const file = join(directory, (await readdir(directory))[0]!)
  const data = JSON.parse(await readFile(file, 'utf8'))
  expect(data.batches[0].items[0].state).toBe('rejected')
  const future = JSON.stringify({ ...data, version: 99, extra: 'preserved' })
  await writeFile(file, future)
  await restart()
  await expect(runtime.handleServerMessage(chat, request)).rejects.toThrow('投递记录')
  expect(attempts).toHaveLength(1)
  expect(await readFile(file, 'utf8')).toBe(future)
})

it('does not send approval data to a different WeChat account or leave typing running after a failed submission', async () => {
  await runtime.routeUserMessage({ message_id: 61, from_user_id: chat, to_user_id: 'different', item_list: [{ type: 1, text_item: { text: '/help' } }] })
  await enqueue(chat, async () => {})
  expect(attempts).toHaveLength(0)
  runtime.sessionStore.set(chat, 'session', home)
  const open = spyOn(runtime.bridge, 'isSessionOpen').mockReturnValue(true)
  const send = spyOn(runtime.bridge, 'sendUserMessage').mockReturnValue(false)
  const typing = spyOn(runtime.typingController, 'start')
  try {
    await command('hello')
    expect(send).toHaveBeenCalledTimes(1)
    expect(typing).not.toHaveBeenCalled()
  } finally { open.mockRestore(); send.mockRestore(); typing.mockRestore() }
})

it('never resends different local bytes after a rejected attachment or leaks the path in a notice', async () => {
  runtime.sessionStore.set(chat, 'media-session', home)
  const file = join(home, 'doc.pdf')
  await writeFile(file, 'original')
  replies.push(Response.json({ ret: 42 }))
  await runtime.handleServerMessage(chat, { type: 'content_delta', text: '[文件](doc.pdf)' })
  await runtime.handleServerMessage(chat, { type: 'message_complete' })
  expect(uploads).toHaveLength(1)
  await writeFile(file, 'modified')
  await restart()
  expect(await command('/retry')).toContain('跳过 1')
  expect(uploads).toHaveLength(1)
  expect(JSON.stringify(attempts)).not.toContain(home)
})

it('reports a partial reply and retries only rejected chunks across restarts and account changes', async () => {
  runtime.sessionStore.set(chat, 'fixture-session', home)
  replies.push(Response.json({ ret: 0 }), Response.json({ ret: 42 }), new Error('lost'))
  await runtime.handleServerMessage(chat, { type: 'content_delta', text: 'X'.repeat(7200) })
  await runtime.handleServerMessage(chat, { type: 'message_complete' })
  await restart('other')
  expect(await command('/delivery')).toContain('暂无')
  await restart()
  const status = await command('/delivery')
  expect(status).toContain('已确认 1')
  expect(status).toContain('明确拒绝 1')
  expect(status).toContain('未知 1')
  const batchId = status.match(/批次 ([\w-]+)/)?.[1]
  expect(batchId).toBeTruthy()
  expect(await command('/retry ' + batchId)).toContain('已确认 2')
  expect(await command('/retry ' + batchId)).toContain('未知 1')
  const body = attempts.filter(a => a.item_list[0]?.text_item?.text?.startsWith('X'))
  expect(body).toHaveLength(4)
  expect(body[3]).toEqual(body[1])
  expect(await command('/channel')).toContain('微信')
})

it('uploads safe local images and documents with stable item IDs and skips remote or escaped targets', async () => {
  runtime.sessionStore.set(chat, 'media-session', home)
  await writeFile(join(home, 'test.png'), 'fixture-image')
  await writeFile(join(home, 'doc.pdf'), 'fixture-doc')
  await runtime.handleServerMessage(chat, { type: 'content_delta', text: '![图](test.' })
  await runtime.handleServerMessage(chat, { type: 'content_delta', text: 'png)\n[附件](doc.pdf)\n![remote](https://invalid.invalid/a.png)\n![escape](../secret.png)' })
  await runtime.handleServerMessage(chat, { type: 'message_complete' })
  expect(uploads).toHaveLength(2)
  expect(uploadRequests.map(request => request.media_type)).toEqual([1, 3])
  expect(uploadRequests.map(request => request.to_user_id)).toEqual([chat, chat])
  const plain = uploads.map((data, i) => {
    const decipher = createDecipheriv('aes-128-ecb', Buffer.from(String(uploadRequests[i]!.aeskey), 'hex'), null)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString()
  })
  expect(plain).toEqual(['fixture-image', 'fixture-doc'])
  const media = attempts.filter(a => !a.item_list[0]?.text_item)
  expect(media[0]?.item_list[0]).toMatchObject({ type: 2, image_item: { media: { encrypt_query_param: 'uploaded-handle' } } })
  expect(media[1]?.item_list[0]).toMatchObject({ type: 4, file_item: { file_name: 'doc.pdf', len: '11' } })
  expect(new Set(media.map(item => item.client_id)).size).toBe(2)
  expect(JSON.stringify(attempts)).not.toContain('secret.png')
  expect(JSON.stringify(attempts)).toContain('跳过')
})

it('retries a rejected first chunk once on concurrent replay, retaining one pending approval', async () => {
  const first = Promise.withResolvers<Response>()
  replies.push(first.promise)
  const sending = runtime.handleServerMessage(chat, request)
  await runtime.handleServerMessage(chat, request)
  first.resolve(Response.json({ ret: 42 }))
  await expect(sending).rejects.toThrow('returned 42')
  expect(attempts).toHaveLength(1)
  await runtime.handleServerMessage(chat, snapshot)
  await Promise.all([runtime.handleServerMessage(chat, request), runtime.handleServerMessage(chat, request)])
  await runtime.handleServerMessage(chat, request)
  expect(attempts).toHaveLength(2)
  expect(attempts[1]).toEqual(attempts[0])
  expect(runtime.getRuntimeState(chat).pendingPermissionCount).toBe(1)
})

it('resumes a partially delivered approval at the rejected chunk with its original client ID', async () => {
  replies.push(Response.json({ ret: 0 }), Response.json({ errcode: 42 }))
  await expect(runtime.handleServerMessage(chat, longRequest)).rejects.toThrow('returned 42')
  await runtime.handleServerMessage(chat, longRequest)
  await runtime.handleServerMessage(chat, longRequest)
  expect(attempts).toHaveLength(3)
  expect(attempts[0]!.item_list[0].text_item.text).toContain('[approval]')
  expect(attempts[1]!.item_list[0].text_item.text).toContain('/allow approval')
  expect(attempts[0]!.client_id).not.toBe(attempts[1]!.client_id)
  expect(attempts[2]).toEqual(attempts[1])
  expect(runtime.getRuntimeState(chat).pendingPermissionCount).toBe(1)
})

it('keeps one client ID across explicit context rejection, fallback and server replay', async () => {
  await setContext()
  replies.push(Response.json({ ret: -14 }), Response.json({ ret: 0, errcode: 42 }))
  await expect(runtime.handleServerMessage(chat, request)).rejects.toThrow('returned 42')
  await runtime.handleServerMessage(chat, request)
  await runtime.handleServerMessage(chat, request)
  expect(attempts).toHaveLength(3)
  expect(attempts[0]!.context_token).toBe('fixture-context')
  expect(attempts[1]!.context_token).toBeUndefined()
  expect(new Set(attempts.map(msg => msg.client_id)).size).toBe(1)
})

it.each([
  ['disconnect', new Error('connection lost')],
  ['gateway failure', new Response('unavailable', { status: 503 })],
  ['empty body', new Response('')],
  ['malformed body', new Response('{')],
  ['missing receipt', Response.json({})],
  ['invalid code', Response.json({ ret: '0' })],
] as const)('keeps an unknown delivery deduplicated after %s, even with context', async (_, reply) => {
  await setContext()
  replies.push(reply)
  await expect(runtime.handleServerMessage(chat, request)).rejects.toThrow()
  await runtime.handleServerMessage(chat, snapshot)
  await runtime.handleServerMessage(chat, request)
  expect(attempts).toHaveLength(1)
  expect(runtime.getRuntimeState(chat).pendingPermissionCount).toBe(1)
})

it('never resends an acknowledged prefix or an uncertain tail', async () => {
  await setContext()
  replies.push(Response.json({ ret: 0 }), new Error('connection lost'))
  await expect(runtime.handleServerMessage(chat, longRequest)).rejects.toThrow('connection lost')
  await runtime.handleServerMessage(chat, longRequest)
  expect(attempts).toHaveLength(2)
  expect(runtime.getRuntimeState(chat).pendingPermissionCount).toBe(1)
})

it('prompts once after snapshot restoration and isolates identical request IDs by chat', async () => {
  await runtime.handleServerMessage(chat, snapshot)
  await runtime.handleServerMessage(chat, request)
  await runtime.handleServerMessage(chat, { ...request, autoAnswerDeadline: 12345 })
  await runtime.handleServerMessage('other-chat', request)
  expect(attempts.map(msg => msg.to_user_id)).toEqual([chat, 'other-chat'])
  expect(runtime.getRuntimeState(chat).pendingPermissionCount).toBe(1)
})

it('suppresses a retry while the decision is submitted and forgets the notice on settlement', async () => {
  replies.push(Response.json({ ret: 42 }))
  await expect(runtime.handleServerMessage(chat, request)).rejects.toThrow('returned 42')
  const submit = spyOn(runtime.bridge, 'sendPermissionResponse').mockReturnValue(true)
  try {
    await runtime.routeUserMessage({ message_id: 2, from_user_id: chat, item_list: [{ type: 1, text_item: { text: '1' } }] })
    await enqueue(chat, async () => {})
    expect(submit).toHaveBeenCalledWith(chat, request.requestId, true, undefined)
    await runtime.handleServerMessage(chat, request)
    expect(attempts).toHaveLength(2)
    await runtime.handleServerMessage(chat, { ...snapshot, toolRequestIds: [] })
    expect(runtime.getRuntimeState(chat).pendingPermissionCount).toBe(0)
    await runtime.handleServerMessage(chat, request)
    expect(attempts.at(-1)!.item_list[0].text_item.text).toContain('[approval]')
    expect(attempts.at(-1)!.client_id).not.toBe(attempts[0]!.client_id)
    expect(submit).toHaveBeenCalledTimes(1)
  } finally {
    submit.mockRestore()
  }
})

it('stops an in-flight batch when the binding clears and lets a new binding reuse the ID', async () => {
  const first = Promise.withResolvers<Response>()
  replies.push(first.promise)
  const sending = runtime.handleServerMessage(chat, longRequest)
  runtime.clearTransientChatState(chat)
  await runtime.handleServerMessage(chat, request)
  first.resolve(Response.json({ ret: 0 }))
  await sending
  await runtime.handleServerMessage(chat, request)
  expect(attempts).toHaveLength(2)
  expect(attempts[1]!.item_list[0].text_item.text).toContain('Read')
  expect(runtime.getRuntimeState(chat).pendingPermissionCount).toBe(1)
})
