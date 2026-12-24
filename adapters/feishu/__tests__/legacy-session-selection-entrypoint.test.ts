import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as Lark from '@larksuiteoapi/node-sdk'
import { ProxyAgent } from 'proxy-agent'
import { DWClient, TOPIC_CARD } from 'dingtalk-stream'
import { enqueue } from '../../common/chat-queue.js'
import { StreamingCard } from '../streaming-card.js'
import { FeishuMediaService } from '../media.js'
import { WechatMediaService } from '../../wechat/media.js'
import { DingTalkMediaService } from '../../dingtalk/media.js'
import { WhatsAppMediaService } from '../../whatsapp/media.js'
import { currentInboundPowerLease } from '../../common/inbound-power-activity.js'
import { legacyEnvName } from '../../../src/shared/brandCompatibility'

type Platform = 'feishu' | 'dingtalk' | 'wechat' | 'whatsapp'
const platforms: Platform[] = ['feishu', 'dingtalk', 'wechat', 'whatsapp']
const chatFor = (platform: Platform) => platform === 'dingtalk' ? 'dingtalk:dm:fixture-user' : `${platform}-chat`
let feishu: typeof import('../runtime.js')
let feishuStartupWsClient: Lark.WSClient
let dingtalk: typeof import('../../dingtalk/runtime.js')
let dingtalkCardCallback: Parameters<DWClient['registerCallbackListener']>[1]
let wechat: typeof import('../../wechat/runtime.js')
let whatsapp: typeof import('../../whatsapp/runtime.js')
let server: Bun.Server<{ sessionId: string }>
let temporaryRoot: string
let httpOrigin: string
let sequence = 0
let newSessionCount = 0
let preflightGate: Promise<void> | undefined
let preflightStarted: (() => void) | undefined
const notices: string[] = []
let dingtalkDelivery: {
  cardFailure: 'create' | 'finish' | null
  failFirstMarkdown: boolean
  markdownAttempts: number
  delivered: string[]
  finishedCards: string[]
} | undefined
const snapshotIds = new Map<string, string[]>()
const sentPrompts: Array<{ sessionId: string; content: string }> = []
const activeLeases = new Set<string>()
const acceptedLeases: string[] = []
const attachmentLeases: Array<{ platform: Platform; protected: boolean }> = []
const spies: Array<{ mockRestore(): void }> = []
const originalFetch = globalThis.fetch
const environmentKeys = [
  'HOME', 'CLAUDE_CONFIG_DIR', 'ADAPTER_SERVER_URL', 'ADAPTER_ALLOWED_PROJECT_ROOTS',
  'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'DINGTALK_CLIENT_ID', 'DINGTALK_CLIENT_SECRET',
  'WECHAT_ACCOUNT_ID', 'WECHAT_BOT_TOKEN', 'WECHAT_BASE_URL', 'WHATSAPP_AUTH_DIR',
  legacyEnvName('LOCAL_ACCESS_TOKEN'),
]
const savedEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]))

function entries() {
  return [{
    id: 'history-active', title: 'Existing history', workDir: temporaryRoot,
    projectRoot: temporaryRoot, projectPath: 'fixture', workDirExists: true,
    modifiedAt: '2026-09-08T00:00:00Z', createdAt: '2026-09-01T00:00:00Z', messageCount: 4,
  }]
}

beforeAll(async () => {
  temporaryRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-im-import-')))
  server = Bun.serve<{ sessionId: string }>({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request, currentServer) {
      const url = new URL(request.url)
      if (url.pathname.startsWith('/ws/')) {
        if (currentServer.upgrade(request, { data: { sessionId: url.pathname.slice(4) } })) return
        return new Response('upgrade required', { status: 400 })
      }
      if (url.pathname === '/api/sessions/power-activity-lease') {
        const { leaseId, active } = await request.json() as { leaseId: string; active: boolean }
        if (active) activeLeases.add(leaseId)
        else activeLeases.delete(leaseId)
        return Response.json({ ok: true })
      }
      if (url.pathname === '/api/sessions/recent-projects') {
        return Response.json({ projects: [{
          projectName: 'Fixture', realPath: temporaryRoot, projectPath: 'fixture', isGit: false,
          repoName: null, branch: null, modifiedAt: '2026-09-08', sessionCount: 1,
        }] })
      }
      if (url.pathname === '/api/sessions' && request.method === 'POST') {
        newSessionCount++
        return Response.json({ sessionId: `new-${newSessionCount}` })
      }
      if (url.pathname === '/api/sessions') return Response.json({ sessions: entries(), total: 1 })
      if (url.pathname.endsWith('/git-info')) return Response.json({ repoName: 'Fixture', workDir: temporaryRoot, branch: 'main' })
      if (url.pathname.startsWith('/api/tasks/lists/')) return Response.json({ tasks: [{ id: 'task', subject: 'Fixture task', status: 'pending' }] })
      if (url.pathname.startsWith('/api/sessions/')) {
        if (url.pathname.endsWith('/history-active') && preflightGate) {
          preflightStarted?.()
          await preflightGate
        }
        return Response.json({ workDir: temporaryRoot, permissionMode: 'default' })
      }
      if (url.pathname === '/dingtalk' && dingtalkDelivery) {
        dingtalkDelivery.markdownAttempts++
        if (dingtalkDelivery.failFirstMarkdown && dingtalkDelivery.markdownAttempts === 1) {
          return new Response('webhook unavailable', { status: 503 })
        }
        const body = await request.json() as { markdown: { text: string } }
        dingtalkDelivery.delivered.push(body.markdown.text)
        return Response.json({ errcode: 0 })
      }
      if (url.pathname === '/dingtalk' || url.pathname === '/ilink/bot/sendmessage') {
        notices.push(await request.text())
        return Response.json({ ret: 0 })
      }
      if (url.pathname === '/ilink/bot/getconfig') return Response.json({ ret: 0 })
      if (url.pathname === '/ilink/bot/sendtyping') return Response.json({ ret: 0 })
      return new Response(`Unexpected fixture request ${url.pathname}`, { status: 500 })
    },
    websocket: {
      open(socket) {
        socket.send(JSON.stringify({ type: 'connected' }))
        socket.send(JSON.stringify({
          type: 'permission_requests_snapshot', toolRequestIds: snapshotIds.get(socket.data.sessionId) ?? [],
          turnActive: socket.data.sessionId === 'history-active',
        }))
      },
      message(socket, raw) {
        const message = JSON.parse(String(raw))
        if (message.type === 'user_message') {
          sentPrompts.push({ sessionId: socket.data.sessionId, content: message.content })
          if (typeof message.powerActivityLeaseId === 'string' && activeLeases.delete(message.powerActivityLeaseId)) {
            acceptedLeases.push(message.powerActivityLeaseId)
          }
        }
      },
    },
  })
  httpOrigin = `http://127.0.0.1:${server.port}`
  const env = {
    HOME: temporaryRoot,
    CLAUDE_CONFIG_DIR: path.join(temporaryRoot, '.claude'),
    ADAPTER_SERVER_URL: httpOrigin.replace('http:', 'ws:'),
    ADAPTER_ALLOWED_PROJECT_ROOTS: temporaryRoot,
    FEISHU_APP_ID: 'fixture-app', FEISHU_APP_SECRET: 'fixture-secret',
    DINGTALK_CLIENT_ID: 'fixture-client', DINGTALK_CLIENT_SECRET: 'fixture-secret',
    WECHAT_ACCOUNT_ID: 'fixture-account', WECHAT_BOT_TOKEN: 'fixture-token', WECHAT_BASE_URL: httpOrigin,
    WHATSAPP_AUTH_DIR: path.join(temporaryRoot, '.claude', 'whatsapp-auth'), ECHOFLOW_LOCAL_ACCESS_TOKEN: '',
  }
  Object.assign(process.env, env)
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true })
  fs.mkdirSync(env.WHATSAPP_AUTH_DIR, { recursive: true })
  fs.writeFileSync(path.join(env.WHATSAPP_AUTH_DIR, 'creds.json'), JSON.stringify({ registered: true, me: { id: 'fixture' } }))
  const platformConfig = { defaultWorkDir: temporaryRoot, allowedProjectRoots: [temporaryRoot], allowedUsers: ['fixture-user', ...platforms.map(chatFor)] }
  fs.writeFileSync(path.join(env.CLAUDE_CONFIG_DIR, 'adapters.json'), JSON.stringify({
    serverUrl: env.ADAPTER_SERVER_URL, allowedProjectRoots: [temporaryRoot],
    feishu: platformConfig, dingtalk: platformConfig, wechat: platformConfig, whatsapp: platformConfig,
  }))
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin === httpOrigin) return originalFetch(input, init)
    if (url.href === 'https://api.dingtalk.com/v1.0/oauth2/accessToken') {
      return Response.json({ accessToken: 'fixture-access-token', expireIn: 7200 })
    }
    if (dingtalkDelivery && url.origin === 'https://api.dingtalk.com' && url.pathname.startsWith('/v1.0/card/')) {
      if (url.pathname === '/v1.0/card/instances' && init?.method === 'POST' && dingtalkDelivery.cardFailure === 'create') {
        return new Response('card unavailable', { status: 503 })
      }
      if (url.pathname === '/v1.0/card/streaming') {
        if (dingtalkDelivery.cardFailure === 'finish') return new Response('stream unavailable', { status: 503 })
        const body = JSON.parse(String(init?.body))
        if (body.isFinalize) dingtalkDelivery.finishedCards.push(body.content)
      }
      return Response.json({})
    }
    throw new Error(`External network is forbidden in this fixture: ${url.origin}${url.pathname}`)
  }) as typeof fetch
  // Start the real runtimes without binding this shared test process. Admission
  // runs in child fixtures; the later test checks both clients' transport wiring.
  let started!: () => void
  const startup = new Promise<void>(resolve => { started = resolve })
  const botInfo = spyOn(Lark.Client.prototype, 'request').mockImplementation(async () => ({
    code: 0, bot: { open_id: 'fixture-bot' },
  }))
  const wsStart = spyOn(Lark.WSClient.prototype, 'start').mockImplementation(async function () {
    feishuStartupWsClient = this
    started()
  })
  const shutdownSignals = ['SIGINT', 'SIGTERM'] as const
  const signalListeners = new Map(shutdownSignals.map(signal => [signal, new Set(process.listeners(signal))]))
  try {
    feishu = await import('../runtime.js')
    feishu.startFeishuAdapter()
    await startup
  } finally {
    botInfo.mockRestore()
    wsStart.mockRestore()
    for (const signal of shutdownSignals) {
      for (const listener of process.listeners(signal)) {
        if (!signalListeners.get(signal)!.has(listener)) process.removeListener(signal, listener)
      }
    }
  }
  const registerCallback = spyOn(DWClient.prototype, 'registerCallbackListener').mockImplementation(function (this: DWClient, topic, callback) {
    if (topic === TOPIC_CARD) dingtalkCardCallback = callback
    return this
  })
  const connect = spyOn(DWClient.prototype, 'connect').mockResolvedValue(undefined)
  spies.push(spyOn(DWClient.prototype, 'socketCallBackResponse').mockImplementation(() => {}))
  try {
    dingtalk = await import('../../dingtalk/runtime.js')
    dingtalk.startDingTalkAdapter()
  } finally {
    registerCallback.mockRestore()
    connect.mockRestore()
    for (const signal of shutdownSignals) {
      for (const listener of process.listeners(signal)) {
        if (!signalListeners.get(signal)!.has(listener)) process.removeListener(signal, listener)
      }
    }
  }
  wechat = await import('../../wechat/runtime.js')
  whatsapp = await import('../../whatsapp/runtime.js')
  spies.push(spyOn(feishu.larkClient.im.message, 'create').mockImplementation(async (request: any) => {
    notices.push(String(request.data.content))
    return { code: 0, data: { message_id: `fixture-${++sequence}` } }
  }))
  const attachment = { kind: 'image' as const, name: 'fixture.png', path: path.join(temporaryRoot, 'fixture.png'), buffer: Buffer.from('fixture'), size: 7, mimeType: 'image/png' }
  const protectedAttachment = async (platform: Platform) => {
    const lease = currentInboundPowerLease(platform === 'whatsapp' ? 'whatsapp-chat@s.whatsapp.net' : chatFor(platform))
    attachmentLeases.push({ platform, protected: !!lease && activeLeases.has(lease.id) })
    return attachment
  }
  spies.push(spyOn(FeishuMediaService.prototype, 'downloadResource').mockImplementation(() => protectedAttachment('feishu')))
  spies.push(spyOn(WechatMediaService.prototype, 'downloadCandidate').mockImplementation(() => protectedAttachment('wechat')))
  spies.push(spyOn(DingTalkMediaService.prototype, 'downloadCandidate').mockImplementation(() => protectedAttachment('dingtalk')))
  spies.push(spyOn(WhatsAppMediaService.prototype, 'downloadMessageMedia').mockImplementation(() => protectedAttachment('whatsapp')))
  spies.push(spyOn(StreamingCard.prototype, 'ensureCreated').mockImplementation(async () => {}))
  spies.push(spyOn(StreamingCard.prototype, 'abort').mockImplementation(async () => {}))
  spies.push(spyOn(StreamingCard.prototype, 'finalize').mockImplementation(async () => {}))
  whatsapp.useWhatsAppSocket({
    sendMessage: async (_chatId: string, message: { text: string }) => { notices.push(message.text) },
    readMessages: async () => {}, sendPresenceUpdate: async () => {},
  } as any)
})

afterAll(async () => {
  for (const adapter of [feishu, dingtalk, wechat, whatsapp]) {
    adapter?.bridge.destroy()
    adapter?.dedup.destroy()
  }
  wechat?.typingController.destroy()
  for (const spy of spies.reverse()) spy.mockRestore()
  globalThis.fetch = originalFetch
  server?.stop(true)
  for (const [key, value] of savedEnvironment) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  if (temporaryRoot) fs.rmSync(temporaryRoot, { recursive: true, force: true })
})

function adapterFor(platform: Platform) {
  return { feishu, dingtalk, wechat, whatsapp }[platform]
}

it('uses the CONNECT-capable HTTP transport for both clients created by Feishu startup', async () => {
  const restHttp = (feishu.larkClient as unknown as { httpInstance: Lark.HttpInstance }).httpInstance
  const wsHttp = (feishuStartupWsClient as unknown as { httpInstance: Lark.HttpInstance }).httpInstance
  const request = spyOn(Lark.defaultHttpInstance, 'request').mockResolvedValue({ code: 0 })
  try {
    for (const transport of [restHttp, wsHttp]) {
      expect(transport).not.toBe(Lark.defaultHttpInstance)
      await transport.request({ method: 'POST', url: 'https://fixture.invalid/startup', data: { fixture: true } })
    }
    expect(request).toHaveBeenCalledTimes(2)
    for (const [options] of request.mock.calls) {
      expect(options).toMatchObject({
        proxy: false,
        httpAgent: expect.any(ProxyAgent),
        httpsAgent: expect.any(ProxyAgent),
        method: 'POST', url: 'https://fixture.invalid/startup', data: { fixture: true },
      })
    }
  } finally {
    request.mockRestore()
  }
})

async function send(platform: Platform, text: string, options: { unauthorized?: boolean; attachment?: boolean } = {}) {
  const userId = options.unauthorized ? 'outsider' : 'fixture-user'
  const chatId = options.unauthorized && platform === 'wechat' ? 'outsider' : chatFor(platform)
  sequence++
  if (platform === 'feishu') {
    await feishu.handleMessage({
      sender: { sender_id: { open_id: userId } },
      message: { message_id: `message-${sequence}`, chat_id: chatId, chat_type: 'p2p', message_type: options.attachment ? 'post' : 'text', content: JSON.stringify(options.attachment ? { zh_cn: { content: [[{ tag: 'text', text }, { tag: 'img', image_key: 'fixture-image' }]] } } : { text }) },
    })
  } else if (platform === 'dingtalk') {
    if (options.attachment) {
      await dingtalk.routeUserMessage(chatId, text, [{ type: 'image', data: 'Zml4dHVyZQ==', mimeType: 'image/png' }])
    } else await dingtalk.handleRobotMessage({
      conversationType: '1', senderStaffId: userId, senderId: chatId,
      conversationId: chatId, msgtype: 'text',
      text: { content: text }, sessionWebhook: `${httpOrigin}/dingtalk`,
    })
  } else if (platform === 'wechat') {
    await wechat.routeUserMessage({ from_user_id: chatId, message_id: sequence, item_list: [{ type: 1, text_item: { text } }, ...(options.attachment ? [{ type: 2, image_item: { media: { full_url: 'https://fixture.invalid/image.png' } } }] : [])] })
  } else {
    await whatsapp.routeUserMessage(chatId, userId, 'Fixture User', text, options.attachment ? [{ type: 'image', data: 'Zml4dHVyZQ==', mimeType: 'image/png' }] : [])
  }
  // Flush the actual adapter's per-chat queue without assuming its handler awaits it.
  await enqueue(platform === 'dingtalk' && options.unauthorized ? 'dingtalk:dm:outsider' : chatId, async () => {})
}

for (const platform of platforms) {
  describe(`${platform} actual module session selection`, () => {
    it('transfers an acquired inbound lease with the accepted WebSocket message', async () => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      adapter.clearTransientChatState(chatId)
      adapter.sessionSelectionController.clear(chatId)
      const before = acceptedLeases.length
      await send(platform, `leased inbound ${platform}`)
      const deadline = Date.now() + 1000
      while (acceptedLeases.length === before && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 1))
      expect(acceptedLeases.length).toBe(before + 1)
    })

    it.each(['/status', '/stop', '/clear'])('preserves the binding when %s cannot reconnect and retries the command', async (command) => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      const originalProject = path.join(temporaryRoot, `${platform}-command-project`)
      fs.mkdirSync(originalProject, { recursive: true })
      adapter.bridge.resetSession(chatId)
      adapter.clearTransientChatState(chatId)
      adapter.sessionStore.set(chatId, 'old-cmd', originalProject)
      const originalBinding = adapter.sessionStore.get(chatId)
      const creationsBefore = newSessionCount
      const noticesBefore = notices.length
      const failedOpen = spyOn(adapter.bridge, 'waitForOpen').mockImplementationOnce(async () => {
        adapter.bridge.resetSession(chatId)
        return false
      })
      const sendSpy = spyOn(adapter.bridge, 'sendUserMessage')
      const stopSpy = spyOn(adapter.bridge, 'sendStopGeneration')
      try {
        await send(platform, command)

        expect(adapter.sessionStore.get(chatId)).toEqual(originalBinding)
        expect(newSessionCount).toBe(creationsBefore)
        expect(sendSpy).not.toHaveBeenCalled()
        expect(stopSpy).not.toHaveBeenCalled()
        expect(notices).toHaveLength(noticesBefore + 1)
        expect(notices.at(-1)).toContain('已保留会话和工作目录')
        expect(notices.at(-1)).toContain('重试')
        expect(notices.at(-1)).not.toContain('当前没有活动会话')

        await send(platform, command)

        expect(adapter.bridge.getSessionId(chatId)).toBe('old-cmd')
        expect(adapter.sessionStore.get(chatId)).toEqual(originalBinding)
        expect(newSessionCount).toBe(creationsBefore)
        if (command === '/clear') {
          expect(sendSpy).toHaveBeenCalledTimes(1)
          expect(sendSpy).toHaveBeenCalledWith(chatId, '/clear')
          expect(stopSpy).not.toHaveBeenCalled()
        } else if (command === '/stop') {
          expect(stopSpy).toHaveBeenCalledTimes(1)
          expect(stopSpy).toHaveBeenCalledWith(chatId)
          expect(sendSpy).not.toHaveBeenCalled()
        } else {
          expect(notices.at(-1)).toContain('old-cmd')
          expect(sendSpy).not.toHaveBeenCalled()
          expect(stopSpy).not.toHaveBeenCalled()
        }
      } finally {
        failedOpen.mockRestore()
        sendSpy.mockRestore()
        stopSpy.mockRestore()
        adapter.bridge.resetSession(chatId)
        adapter.clearTransientChatState(chatId)
      }
    })

    it('keeps the original session and project after reconnect timeout and resumes it on retry', async () => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      const originalProject = path.join(temporaryRoot, `${platform}-original`)
      fs.mkdirSync(originalProject)
      adapter.bridge.resetSession(chatId)
      adapter.clearTransientChatState(chatId)
      adapter.sessionStore.set(chatId, 'original-session', originalProject)
      const originalBinding = adapter.sessionStore.get(chatId)
      const creationsBefore = newSessionCount
      const failedPrompt = `${platform}: Continue after reconnect`
      const failedOpen = spyOn(adapter.bridge, 'waitForOpen').mockImplementationOnce(async () => {
        adapter.bridge.resetSession(chatId)
        return false
      })
      const sendSpy = spyOn(adapter.bridge, 'sendUserMessage')
      try {
        await send(platform, failedPrompt)
        expect(adapter.sessionStore.get(chatId)).toEqual(originalBinding)
        expect(newSessionCount).toBe(creationsBefore)
        expect(sentPrompts.some((prompt) => prompt.content === failedPrompt)).toBe(false)
        expect(sendSpy).not.toHaveBeenCalled()
        expect(notices.at(-1)).toContain('已保留会话和工作目录')
        expect(notices.at(-1)).not.toContain('/new')

        await send(platform, 'Retry the original conversation')
        expect(adapter.bridge.getSessionId(chatId)).toBe('original-session')
        expect(adapter.sessionStore.get(chatId)).toEqual(originalBinding)
        expect(newSessionCount).toBe(creationsBefore)
        expect(sendSpy).toHaveBeenCalledWith(chatId, 'Retry the original conversation', undefined)
      } finally {
        failedOpen.mockRestore()
        sendSpy.mockRestore()
        adapter.bridge.resetSession(chatId)
        adapter.clearTransientChatState(chatId)
      }
    })

    it('restores original history and honors the real initial active-turn snapshot', async () => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      adapter.sessionStore.set(chatId, 'current', temporaryRoot)
      const creationsBefore = newSessionCount
      const sendSpy = spyOn(adapter.bridge, 'sendUserMessage')
      spies.push(sendSpy)
      await send(platform, '/sessions')
      expect(adapter.sessionStore.get(chatId)?.sessionId).toBe('current')
      await send(platform, '/resume 1')
      await enqueue(chatId, async () => {})
      expect(adapter.sessionStore.get(chatId)?.sessionId).toBe('history-active')
      expect(adapter.getRuntimeState(chatId).state).toBe('thinking')
      expect(newSessionCount).toBe(creationsBefore)
      expect(sendSpy).not.toHaveBeenCalled()
      await send(platform, '/sessions')
      await send(platform, '/resume 1')
      expect(notices.at(-1)).toContain('正在运行')
      await adapter.handleServerMessage(chatId, { type: 'status', state: 'idle' })
      sendSpy.mockRestore()
    })

    it('prompts once when the full approval follows a pending snapshot', async () => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      const id = 'snapshot-prompt-' + platform
      await send(platform, '/help')
      const first = notices.length
      await adapter.handleServerMessage(chatId, { type: 'permission_requests_snapshot', turnActive: true, toolRequestIds: [id] })
      const request = { type: 'permission_request', requestId: id, toolName: 'Read', input: {} }
      await adapter.handleServerMessage(chatId, request)
      await adapter.handleServerMessage(chatId, request)
      expect(notices.slice(first).filter(text => text.includes(id))).toHaveLength(1)
      adapter.clearTransientChatState(chatId)
    })

    it('keeps the current binding when a project is out of scope or its number is invalid', async () => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      const binding = adapter.sessionStore.get(chatId)
      const outside = path.dirname(temporaryRoot)
      await send(platform, '/new ' + outside)
      expect(notices.at(-1)).toContain('当前 IM 访问范围')
      expect(notices.at(-1)).not.toContain(outside)
      expect(adapter.sessionStore.get(chatId)).toEqual(binding)
      await send(platform, '/projects')
      await send(platform, '99')
      expect(notices.at(-1)).toContain('编号无效')
      expect(adapter.sessionStore.get(chatId)).toEqual(binding)
      await send(platform, '/cancel')
    })

    it('invalidates history selection through project picking, new sessions and project cards', async () => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      await send(platform, '/sessions')
      await send(platform, '/projects')
      expect(await adapter.sessionSelectionController.handleInput(chatId, '1')).toBe(false)
      await send(platform, '/new Fixture')
      expect(adapter.sessionStore.get(chatId)?.sessionId).toStartWith('new-')
      await send(platform, '/sessions')
      if (platform === 'feishu') {
        await feishu.handleCardAction({ operator: { open_id: 'fixture-user' }, context: { open_chat_id: chatId }, action: { value: { action: 'pick_project', realPath: temporaryRoot, projectName: 'Fixture' } } })
      } else {
        expect(await adapter.createSessionForChat(chatId, temporaryRoot)).toBe(true)
      }
      expect(await adapter.sessionSelectionController.handleInput(chatId, '1')).toBe(false)
    })

    it('rejects unpaired users and leaves attachment text on the normal send path', async () => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      const binding = adapter.sessionStore.get(chatId)?.sessionId
      await send(platform, '/sessions', { unauthorized: true })
      expect(notices.at(-1)).toContain('未授权')
      expect(adapter.sessionStore.get(chatId)?.sessionId).toBe(binding)
      adapter.clearTransientChatState(chatId)
      await send(platform, '/sessions')
      const sendSpy = spyOn(adapter.bridge, 'sendUserMessage')
      try {
        await send(platform, '/sessions', { attachment: true })
        expect(sendSpy).toHaveBeenCalledTimes(1)
        expect(sendSpy.mock.calls[0]?.[1]).toBe('/sessions')
        expect(sendSpy.mock.calls[0]?.[2]?.[0]?.type).toBe('image')
      } finally { sendSpy.mockRestore() }
      adapter.clearTransientChatState(chatId)
    })

    it('keeps numeric approval ahead of history and accepts desktop permission resolution', async () => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      await send(platform, '/sessions')
      await adapter.handleServerMessage(chatId, { type: 'permission_requests_snapshot', toolRequestIds: ['approval'], turnActive: true })
      const binding = adapter.sessionStore.get(chatId)?.sessionId
      await send(platform, '1')
      expect(adapter.sessionStore.get(chatId)?.sessionId).toBe(binding)
      expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
      await adapter.handleServerMessage(chatId, { type: 'permission_resolved', permissionType: 'tool', requestId: 'approval' })
      expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(0)
      await adapter.handleServerMessage(chatId, { type: 'permission_requests_snapshot', toolRequestIds: ['desktop-approval'], turnActive: true })
      await adapter.handleServerMessage(chatId, { type: 'permission_resolved', permissionType: 'tool', requestId: 'desktop-approval' })
      await adapter.handleServerMessage(chatId, { type: 'status', state: 'idle' })
      expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(0)
      await send(platform, '/resume 1')
      expect(adapter.sessionStore.get(chatId)?.sessionId).toBe('history-active')
      adapter.clearTransientChatState(chatId)
    })

    it('keeps help, status and stop commands usable while history selection is open', async () => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      await send(platform, '/sessions')
      await send(platform, '/help')
      expect(notices.at(-1)).toContain('/sessions')
      await send(platform, '/status')
      expect(notices.at(-1)).toContain('Fixture')
      const stopSpy = spyOn(adapter.bridge, 'sendStopGeneration')
      try {
        await send(platform, '/stop')
        expect(stopSpy).toHaveBeenCalledWith(chatId)
      } finally { stopSpy.mockRestore() }
      await send(platform, '/cancel')
      expect(await adapter.sessionSelectionController.handleInput(chatId, '1')).toBe(false)
    })

    it('sets busy synchronously on successful normal and clear sends, while failed sends stay idle', async () => {
      const adapter = adapterFor(platform)
      const chatId = chatFor(platform)
      for (const command of ['continue the previous task', '/clear']) {
        adapter.clearTransientChatState(chatId)
        await send(platform, command)
        expect(adapter.getRuntimeState(chatId).state).toBe('thinking')
        adapter.clearTransientChatState(chatId)
        const sendSpy = spyOn(adapter.bridge, 'sendUserMessage').mockReturnValue(false)
        try {
          await send(platform, command)
          expect(adapter.getRuntimeState(chatId).state).toBe('idle')
        } finally { sendSpy.mockRestore() }
      }
    })
  })
}

async function permissionCard(platform: 'feishu' | 'dingtalk', requestId: string, userId = 'fixture-user') {
  if (platform === 'feishu') {
    return feishu.handleCardAction({
      operator: { open_id: userId }, context: { open_chat_id: chatFor(platform) },
      action: { value: { action: 'permit', requestId, allowed: true } },
    })
  }
  await dingtalkCardCallback({
    specVersion: '1.0', type: 'CALLBACK',
    headers: { appId: 'fixture-client', connectionId: 'fixture', contentType: 'application/json', messageId: `card-${++sequence}`, time: '0', topic: TOPIC_CARD },
    data: JSON.stringify({
      type: 'actionCallback', userId, outTrackId: `permission_${requestId}`,
      content: JSON.stringify({ cardPrivateData: { params: { action: 'permit', requestId, allowed: true } } }),
    }),
  })
}

for (const platform of platforms) {
  describe(`${platform} actual approval owner lifecycle`, () => {
    const chatId = chatFor(platform)
    const requestId = 'owner-approval'
    const request = { type: 'permission_request', requestId, toolName: 'Bash', input: { command: 'pwd' } }
    const error = { type: 'error', permissionType: 'tool', requestId, message: 'Invalid signature thinking', approvalOutcome: 'rejected' }

    beforeEach(async () => {
      const adapter = adapterFor(platform)
      adapter.clearTransientChatState(chatId)
      adapter.sessionSelectionController.clear(chatId)
      await send(platform, '/status')
      await adapter.handleServerMessage(chatId, request)
    })
    afterEach(() => { adapterFor(platform).clearTransientChatState(chatId) })

    it('counts unique requests and waits for owner resolution after a retryable send failure', async () => {
      const adapter = adapterFor(platform)
      const response = spyOn(adapter.bridge, 'sendPermissionResponse').mockReturnValueOnce(false).mockReturnValue(true)
      try {
        await adapter.handleServerMessage(chatId, request)
        expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
        await send(platform, '1')
        expect(notices.at(-1)).toContain('权限响应发送失败')
        await send(platform, '1')
        expect(notices.at(-1)).toContain('已发送，等待服务端确认')
        expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
        await send(platform, '2')
        expect(response).toHaveBeenCalledTimes(2)
        expect(notices.at(-1)).toContain('请勿重复提交')
        const before = notices.length
        for (let i = 0; i < 2; i++) {
          await adapter.handleServerMessage(chatId, { type: 'permission_resolved', permissionType: 'tool', requestId })
        }
        expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(0)
        expect(notices.slice(before).filter(text => text.includes('已不再等待确认'))).toHaveLength(1)
        expect(notices.at(-1)).not.toMatch(/已允许|已批准|已拒绝/)
      } finally { response.mockRestore() }
    })

    it('unlocks only matching tool rejection and does not rebuild or reset on approval errors', async () => {
      const adapter = adapterFor(platform)
      const response = spyOn(adapter.bridge, 'sendPermissionResponse').mockReturnValue(true)
      const binding = adapter.sessionStore.get(chatId)
      const creationsBefore = newSessionCount
      try {
        await send(platform, '1')
        for (const unrelated of [{ ...error, requestId: 'other' }, { ...error, permissionType: 'computer_use' }, { ...error, approvalOutcome: undefined }]) {
          await adapter.handleServerMessage(chatId, unrelated)
          expect(adapter.getRuntimeState(chatId)).toMatchObject({ state: 'permission_pending', pendingPermissionCount: 1 })
          expect(adapter.sessionStore.get(chatId)).toEqual(binding)
          await send(platform, '1')
          expect(response).toHaveBeenCalledTimes(1)
        }
        expect(newSessionCount).toBe(creationsBefore)
        await adapter.handleServerMessage(chatId, error)
        expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
        await send(platform, '3')
        expect(response).toHaveBeenCalledTimes(2)
        expect(response).toHaveBeenLastCalledWith(chatId, requestId, false, undefined)
      } finally { response.mockRestore() }
    })

    it.each(['throw', 'uncertain'] as const)('keeps %s locked and requests the original owner state', async mode => {
      const adapter = adapterFor(platform)
      const response = spyOn(adapter.bridge, 'sendPermissionResponse').mockImplementation(() => {
        if (mode === 'throw') throw new Error('delivery unknown')
        return true
      })
      const sync = spyOn(adapter.bridge, 'requestSyncState').mockReturnValue(true)
      const binding = adapter.sessionStore.get(chatId)
      const creationsBefore = newSessionCount
      try {
        await send(platform, '1')
        if (mode === 'uncertain') await adapter.handleServerMessage(chatId, { ...error, approvalOutcome: 'uncertain' })
        expect(sync).toHaveBeenCalledTimes(1)
        expect(sync).toHaveBeenCalledWith(chatId)
        await send(platform, '1')
        if (platform === 'feishu' || platform === 'dingtalk') await permissionCard(platform, requestId)
        expect(response).toHaveBeenCalledTimes(1)
        expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
        expect(adapter.sessionStore.get(chatId)).toEqual(binding)
        expect(newSessionCount).toBe(creationsBefore)
      } finally { response.mockRestore(); sync.mockRestore() }
    })

    it('ignores partial, malformed and computer-use updates, then settles a tool snapshot once', async () => {
      const adapter = adapterFor(platform)
      const response = spyOn(adapter.bridge, 'sendPermissionResponse').mockReturnValue(true)
      try {
        await send(platform, '1')
        const before = notices.length
        for (const message of [
          { type: 'permission_resolved', permissionType: 'computer_use', requestId },
          { type: 'permission_requests_snapshot', turnActive: true },
          { type: 'permission_requests_snapshot', computerUseRequestIds: [], turnActive: false },
          { type: 'permission_requests_snapshot', toolRequestIds: [null], turnActive: false },
          { type: 'permission_requests_snapshot', toolRequestIds: [], computerUseRequestIds: [1], turnActive: false },
          { type: 'permission_requests_snapshot', toolRequestIds: [] },
        ]) {
          await adapter.handleServerMessage(chatId, message)
          expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
          await send(platform, '1')
          expect(response).toHaveBeenCalledTimes(1)
        }
        const snapshot = { type: 'permission_requests_snapshot', toolRequestIds: [], turnActive: false }
        await adapter.handleServerMessage(chatId, snapshot)
        await adapter.handleServerMessage(chatId, snapshot)
        await adapter.handleServerMessage(chatId, { type: 'permission_resolved', permissionType: 'tool', requestId })
        expect(adapter.getRuntimeState(chatId)).toMatchObject({ state: 'idle', pendingPermissionCount: 0 })
        expect(notices.slice(before).filter(text => text.includes('已不再等待确认'))).toHaveLength(1)
      } finally { response.mockRestore() }
    })

    it('preserves the submission lock across reconnect but clears it on cleanup and new session', async () => {
      const adapter = adapterFor(platform)
      const response = spyOn(adapter.bridge, 'sendPermissionResponse').mockReturnValue(true)
      const sessionId = adapter.sessionStore.get(chatId)!.sessionId
      try {
        await send(platform, '1')
        snapshotIds.set(sessionId, [requestId])
        adapter.bridge.resetSession(chatId)
        await send(platform, '/status')
        expect(adapter.bridge.getSessionId(chatId)).toBe(sessionId)
        expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
        await send(platform, '1')
        expect(response).toHaveBeenCalledTimes(1)
        adapter.clearTransientChatState(chatId)
        await adapter.handleServerMessage(chatId, request)
        await send(platform, '1')
        expect(response).toHaveBeenCalledTimes(2)
        await send(platform, '/new Fixture')
        expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(0)
        await adapter.handleServerMessage(chatId, request)
        await send(platform, '1')
        expect(response).toHaveBeenCalledTimes(3)
      } finally { snapshotIds.delete(sessionId); response.mockRestore() }
    })

    if (platform === 'feishu' || platform === 'dingtalk') {
      it.each(['text', 'card'] as const)('shares %s-first deduplication with the other entrypoint and retains the card recipient until settled', async first => {
        const adapter = adapterFor(platform)
        const response = spyOn(adapter.bridge, 'sendPermissionResponse').mockReturnValue(true)
        try {
          if (first === 'text') await send(platform, '1')
          else await permissionCard(platform, requestId)
          const toast = await permissionCard(platform, requestId)
          if (platform === 'feishu') expect(toast.toast.content).toContain('等待服务端确认')
          await send(platform, '1')
          expect(response).toHaveBeenCalledTimes(1)
          expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
          await adapter.handleServerMessage(chatId, error)
          await permissionCard(platform, requestId)
          expect(response).toHaveBeenCalledTimes(2)
          await adapter.handleServerMessage(chatId, { type: 'permission_resolved', permissionType: 'tool', requestId })
          await permissionCard(platform, requestId)
          expect(response).toHaveBeenCalledTimes(2)
          expect(adapter.getRuntimeState(chatId).pendingPermissionCount).toBe(0)
        } finally { response.mockRestore() }
      })
    }
  })
}

it.each(['', 'outsider'])('rejects Feishu permission cards without an authorized operator (%s)', async userId => {
  const chatId = chatFor('feishu')
  feishu.clearTransientChatState(chatId)
  await feishu.handleServerMessage(chatId, { type: 'permission_requests_snapshot', toolRequestIds: ['operator-approval'], turnActive: true })
  const response = spyOn(feishu.bridge, 'sendPermissionResponse').mockReturnValue(true)
  try {
    expect((await permissionCard('feishu', 'operator-approval', userId)).toast.type).toBe('warning')
    expect(response).not.toHaveBeenCalled()
    expect(feishu.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
  } finally { response.mockRestore(); feishu.clearTransientChatState(chatId) }
})

for (const platform of ['feishu', 'whatsapp'] as const) {
  describe(`${platform} outbound image boundary`, () => {
    for (const source of ['outside', 'symlink', 'inside', 'base64', 'missing-session', 'remote'] as const) {
      it(`checks ${source} images through the streaming entrypoint`, async () => {
        const adapter = adapterFor(platform)
        const chatId = chatFor(platform)
        const workspace = path.join(temporaryRoot, 'image-workspace')
        const outside = path.join(temporaryRoot, 'private.png')
        const inside = path.join(workspace, 'image.png')
        const symlink = path.join(workspace, 'escape.png')
        fs.mkdirSync(workspace, { recursive: true })
        fs.writeFileSync(outside, 'private-image')
        fs.writeFileSync(inside, 'project-image')
        if (!fs.existsSync(symlink)) fs.symlinkSync(outside, symlink)
        adapter.clearTransientChatState(chatId)
        adapter.sessionStore.set(chatId, 'image-session', workspace)
        if (source === 'missing-session') adapter.sessionStore.delete(chatId)
        const target = source === 'outside' ? outside : source === 'symlink' ? symlink
          : source === 'remote' ? `${httpOrigin}/must-not-fetch.png`
            : source === 'base64' ? 'data:image/png;base64,cHJvamVjdC1pbWFnZQ==' : inside
        const uploaded: string[] = []
        let finish!: (value: string) => void
        const outcome = new Promise<string>(resolve => { finish = resolve })
        const upload = spyOn(FeishuMediaService.prototype, 'uploadImage').mockImplementation(async buffer => {
          uploaded.push(buffer.toString())
          return 'fixture-image-key'
        })
        const sendImage = spyOn(FeishuMediaService.prototype, 'sendImageMessage').mockImplementation(async () => { finish('uploaded') })
        const sendMedia = spyOn(WhatsAppMediaService.prototype, 'sendMedia').mockImplementation(async (_chat, buffer) => {
          uploaded.push(buffer.toString())
          finish('uploaded')
        })
        const warning = spyOn(console, 'warn').mockImplementation((...args) => {
          if (args.join(' ').includes('Outbound image rejected:')) finish('rejected')
        })
        const error = spyOn(console, 'error').mockImplementation(() => { finish('failed') })
        try {
          await adapter.handleServerMessage(chatId, { type: 'content_delta', text: `![fixture](${target})` })
          const allowed = source === 'inside' || source === 'base64'
          expect(await outcome).toBe(allowed ? 'uploaded' : 'rejected')
          expect(uploaded).toEqual(allowed ? ['project-image'] : [])
        } finally {
          for (const spy of [upload, sendImage, sendMedia, warning, error]) spy.mockRestore()
          adapter.clearTransientChatState(chatId)
          adapter.sessionStore.delete(chatId)
        }
      })
    }
  })
}

it('holds a lease before each legacy media download starts and refuses unpaired downloads', async () => {
  attachmentLeases.length = 0
  await send('feishu', 'protected media', { attachment: true })
  await send('wechat', 'protected media', { attachment: true })
  await dingtalk.handleRobotMessage({
    conversationType: '1', senderStaffId: 'fixture-user', msgtype: 'picture',
    content: { pictureUrl: 'https://fixture.invalid/image.png' }, sessionWebhook: `${httpOrigin}/dingtalk`,
  })
  // Use the real WhatsApp ingress; only its external media transport is mocked.
  const configFile = path.join(temporaryRoot, '.claude', 'adapters.json')
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'))
  config.whatsapp.allowedUsers.push('whatsapp-chat@s.whatsapp.net')
  fs.writeFileSync(configFile, JSON.stringify(config))
  await whatsapp.handleIncomingMessage({
    key: { remoteJid: 'whatsapp-chat@s.whatsapp.net', id: `media-${++sequence}`, fromMe: false },
    message: { imageMessage: { caption: 'protected media' } },
  })
  expect(attachmentLeases).toEqual((['feishu', 'wechat', 'dingtalk', 'whatsapp'] as const).map(platform => ({ platform, protected: true })))
  const before = attachmentLeases.length
  await send('feishu', 'outsider media', { unauthorized: true, attachment: true })
  await send('wechat', 'outsider media', { unauthorized: true, attachment: true })
  await dingtalk.handleRobotMessage({
    conversationType: '1', senderStaffId: 'outsider', msgtype: 'picture',
    content: { pictureUrl: 'https://fixture.invalid/image.png' }, sessionWebhook: `${httpOrigin}/dingtalk`,
  })
  await whatsapp.handleIncomingMessage({
    key: { remoteJid: 'outsider@s.whatsapp.net', id: `media-${++sequence}`, fromMe: false },
    message: { imageMessage: { caption: 'outsider media' } },
  })
  expect(attachmentLeases).toHaveLength(before)
})


it('rejects a Feishu project card outside the current scope without resetting its chat', async () => {
  const chatId = chatFor('feishu')
  const previous = feishu.sessionStore.get(chatId)
  const reset = spyOn(feishu.bridge, 'resetSession')
  try {
    const result = await feishu.handleCardAction({
      operator: { open_id: 'fixture-user' }, context: { open_chat_id: chatId },
      action: { value: { action: 'pick_project', realPath: path.dirname(temporaryRoot), projectName: 'forged' } },
    })
    expect(result.toast.content).toContain('当前 IM 访问范围')
    expect(result.toast.content).not.toContain('forged')
    expect(feishu.sessionStore.get(chatId)).toEqual(previous)
    expect(reset).not.toHaveBeenCalled()
  } finally { reset.mockRestore() }
})

it('serializes Feishu project cards after an in-flight history selection', async () => {
  const chatId = chatFor('feishu')
  feishu.clearTransientChatState(chatId)
  await send('feishu', '/sessions')
  let release!: () => void
  const started = new Promise<void>((resolve) => { preflightStarted = resolve })
  preflightGate = new Promise<void>((resolve) => { release = resolve })
  try {
    const resume = send('feishu', '/resume 1')
    await started
    const card = feishu.handleCardAction({ operator: { open_id: 'fixture-user' }, context: { open_chat_id: chatId }, action: { value: { action: 'pick_project', realPath: temporaryRoot, projectName: 'Fixture' } } })
    release()
    await Promise.all([resume, card])
    expect(feishu.sessionStore.get(chatId)?.sessionId).toStartWith('new-')
    expect(await feishu.sessionSelectionController.handleInput(chatId, '1')).toBe(false)
  } finally {
    release()
    preflightGate = undefined
    preflightStarted = undefined
  }
})

describe('DingTalk permission callback authorization', () => {
  const chatId = chatFor('dingtalk')
  const requestId = 'card-approval'

  async function callback(envelope: Record<string, unknown>) {
    await dingtalkCardCallback({
      specVersion: '1.0', type: 'CALLBACK',
      headers: { appId: 'fixture-client', connectionId: 'fixture', contentType: 'application/json', messageId: `card-${++sequence}`, time: '0', topic: TOPIC_CARD },
      data: JSON.stringify(envelope),
    })
  }

  beforeEach(async () => {
    dingtalk.clearTransientChatState(chatId)
    await send('dingtalk', '/help')
    await dingtalk.handleServerMessage(chatId, {
      type: 'permission_request', requestId, toolName: 'Bash', input: { command: 'pwd' },
    })
  })

  afterEach(() => { dingtalk.clearTransientChatState(chatId) })

  for (const decision of [{ allowed: true }, { allowed: false }, { allowed: true, rule: 'always' }] as const) {
    for (const boundary of ['recipient', 'unpaired', 'other-paired', 'missing-actor', 'nested-actor', 'wrong-card', 'missing-card', 'wrong-type', 'revoked'] as const) {
      it(`${JSON.stringify(decision)} checks ${boundary} at the Stream listener`, async () => {
        const configPath = path.join(temporaryRoot, '.claude', 'adapters.json')
        const originalConfig = fs.readFileSync(configPath, 'utf8')
        const params: Record<string, unknown> = { action: 'permit', requestId, ...decision, userId: 'fixture-user' }
        const envelope: Record<string, unknown> = {
          type: 'actionCallback', userId: 'fixture-user', outTrackId: `permission_${requestId}`,
          content: JSON.stringify({ cardPrivateData: { params } }),
        }
        if (boundary === 'unpaired') envelope.userId = 'outsider'
        if (boundary === 'other-paired') envelope.userId = 'feishu-chat'
        if (boundary === 'missing-actor' || boundary === 'nested-actor') delete envelope.userId
        if (boundary === 'missing-actor') delete params.userId
        if (boundary === 'wrong-card') envelope.outTrackId = 'permission_another-request'
        if (boundary === 'missing-card') delete envelope.outTrackId
        if (boundary === 'wrong-type') envelope.type = 'openSpaceEvent'
        envelope.content = JSON.stringify({ cardPrivateData: { params } })
        const response = spyOn(dingtalk.bridge, 'sendPermissionResponse').mockReturnValue(true)
        const warning = spyOn(console, 'warn').mockImplementation(() => {})
        try {
          if (boundary === 'revoked') {
            const config = JSON.parse(originalConfig)
            config.dingtalk.allowedUsers = []
            config.dingtalk.pairedUsers = []
            fs.writeFileSync(configPath, JSON.stringify(config))
          }
          await callback(envelope)
          if (boundary === 'recipient') {
            expect(response).toHaveBeenCalledTimes(1)
            expect(response).toHaveBeenCalledWith(chatId, requestId, decision.allowed, 'rule' in decision ? decision.rule : undefined)
            expect(dingtalk.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
            await callback(envelope)
            expect(response).toHaveBeenCalledTimes(1)
          } else {
            expect(response).not.toHaveBeenCalled()
            expect(dingtalk.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
            fs.writeFileSync(configPath, originalConfig)
            await callback({ ...envelope, type: 'actionCallback', userId: 'fixture-user', outTrackId: `permission_${requestId}` })
            expect(response).toHaveBeenCalledTimes(1)
            expect(dingtalk.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
          }
          await dingtalk.handleServerMessage(chatId, { type: 'permission_resolved', permissionType: 'tool', requestId })
          expect(dingtalk.getRuntimeState(chatId).pendingPermissionCount).toBe(0)
        } finally {
          fs.writeFileSync(configPath, originalConfig)
          response.mockRestore()
          warning.mockRestore()
        }
      })
    }
  }

  it('fills the recipient from a real request after snapshot restoration without double counting', async () => {
    const restoredId = 'restored-card'
    await dingtalk.handleServerMessage(chatId, { type: 'permission_requests_snapshot', toolRequestIds: [restoredId], turnActive: true })
    await dingtalk.handleServerMessage(chatId, { type: 'permission_request', requestId: restoredId, toolName: 'Bash', input: {} })
    expect(dingtalk.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
    const response = spyOn(dingtalk.bridge, 'sendPermissionResponse').mockReturnValue(true)
    try {
      await permissionCard('dingtalk', restoredId)
      expect(response).toHaveBeenCalledTimes(1)
      expect(response).toHaveBeenCalledWith(chatId, restoredId, true, undefined)
      await dingtalk.handleServerMessage(chatId, { type: 'permission_resolved', permissionType: 'tool', requestId: restoredId })
      expect(dingtalk.getRuntimeState(chatId).pendingPermissionCount).toBe(0)
    } finally { response.mockRestore() }
  })

  it('uses the pending request chat, not client-supplied chatId, and keeps failed sends pending', async () => {
    const otherChat = 'dingtalk:dm:other'
    await dingtalk.handleServerMessage(otherChat, { type: 'permission_request', requestId: 'other-request', toolName: 'Bash', input: {} })
    const envelope = {
      type: 'actionCallback', userId: 'fixture-user', outTrackId: `permission_${requestId}`,
      content: JSON.stringify({ cardPrivateData: { params: { requestId, allowed: true, chatId: 'dingtalk:dm:other' } } }),
    }
    const response = spyOn(dingtalk.bridge, 'sendPermissionResponse').mockReturnValueOnce(false).mockReturnValue(true)
    const warning = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await callback(envelope)
      expect(response).toHaveBeenLastCalledWith(chatId, requestId, true, undefined)
      expect(dingtalk.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
      await callback(envelope)
      expect(response).toHaveBeenCalledTimes(2)
      expect(dingtalk.getRuntimeState(chatId).pendingPermissionCount).toBe(1)
      await dingtalk.handleServerMessage(chatId, { type: 'permission_resolved', permissionType: 'tool', requestId })
      expect(dingtalk.getRuntimeState(chatId).pendingPermissionCount).toBe(0)
      expect(dingtalk.getRuntimeState(otherChat).pendingPermissionCount).toBe(1)
    } finally {
      dingtalk.clearTransientChatState(otherChat)
      response.mockRestore()
      warning.mockRestore()
    }
  })
})

describe('DingTalk reply delivery through the adapter entrypoint', () => {
  const chatId = chatFor('dingtalk')

  beforeEach(async () => {
    dingtalk.clearTransientChatState(chatId)
    dingtalk.sessionSelectionController.clear(chatId)
    dingtalkDelivery = { cardFailure: null, failFirstMarkdown: false, markdownAttempts: 0, delivered: [], finishedCards: [] }
    await send('dingtalk', '/help')
    dingtalkDelivery.markdownAttempts = 0
    dingtalkDelivery.delivered.length = 0
  })

  afterEach(() => {
    dingtalk.clearTransientChatState(chatId)
    dingtalk.clearTransientChatState('dingtalk:dm:without-webhook')
    dingtalkDelivery = undefined
  })

  for (const failure of ['create', 'finish'] as const) {
    for (const firstSendFails of [false, true]) {
      it(`${failure} fallback ${firstSendFails ? 'retries a rejected webhook' : 'sends markdown once'}`, async () => {
        dingtalkDelivery!.cardFailure = failure
        dingtalkDelivery!.failFirstMarkdown = firstSendFails
        await dingtalk.handleServerMessage(chatId, { type: 'content_delta', text: 'complete short answer' })
        await dingtalk.handleServerMessage(chatId, { type: 'message_complete' })
        await dingtalk.handleServerMessage(chatId, { type: 'message_complete' })

        expect(dingtalkDelivery!.delivered).toEqual(['complete short answer'])
        expect(dingtalkDelivery!.markdownAttempts).toBe(firstSendFails ? 2 : 1)
      })
    }
  }

  it('finishes a working card without also sending markdown', async () => {
    await dingtalk.handleServerMessage(chatId, { type: 'content_delta', text: 'card answer' })
    await dingtalk.handleServerMessage(chatId, { type: 'message_complete' })

    expect(dingtalkDelivery!.finishedCards).toEqual(['card answer'])
    expect(dingtalkDelivery!.delivered).toEqual([])
    expect(dingtalkDelivery!.markdownAttempts).toBe(0)
  })

  it('reports a missing webhook as a delivery failure', async () => {
    const missingChat = 'dingtalk:dm:without-webhook'
    await dingtalk.handleServerMessage(missingChat, { type: 'content_delta', text: 'undelivered answer' })
    await expect(dingtalk.handleServerMessage(missingChat, { type: 'message_complete' }))
      .rejects.toThrow('Missing sessionWebhook')
    expect(dingtalkDelivery!.delivered).toEqual([])
  })

  it('keeps an unpaired notice without a webhook best effort', async () => {
    const warning = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await dingtalk.handleRobotMessage({
        conversationType: '1', senderStaffId: 'unpaired-without-webhook', msgtype: 'text', text: { content: 'hello' },
      })
      expect(dingtalkDelivery!.markdownAttempts).toBe(0)
      expect(warning.mock.calls.some(([message]) => String(message).includes('Missing sessionWebhook'))).toBe(true)
    } finally {
      warning.mockRestore()
    }
  })

  for (const permissionState of ['unknown', 'disconnected', 'accepted', 'unpaired'] as const) {
    it(`contains a failed ${permissionState} notice`, async () => {
      if (permissionState !== 'unknown' && permissionState !== 'unpaired') {
        await dingtalk.handleServerMessage(chatId, {
          type: 'permission_request', requestId: 'permission-1', toolName: 'Bash', input: { command: 'pwd' },
        })
      }
      dingtalkDelivery!.markdownAttempts = 0
      dingtalkDelivery!.delivered.length = 0
      dingtalkDelivery!.failFirstMarkdown = true
      const response = spyOn(dingtalk.bridge, 'sendPermissionResponse').mockReturnValue(permissionState === 'accepted')
      let noticeFailed!: () => void
      const failedNotice = new Promise<void>(resolve => { noticeFailed = resolve })
      const warning = spyOn(console, 'warn').mockImplementation((...args) => {
        if (args.join(' ').includes('sendText failed')) noticeFailed()
      })
      try {
        await send('dingtalk', '/allow permission-1', { unauthorized: permissionState === 'unpaired' })
        // Permission notices outlive the chat queue; wait for delivery failure, not a timer tick.
        await failedNotice

        expect(dingtalkDelivery!.markdownAttempts).toBe(1)
        expect(dingtalkDelivery!.delivered).toEqual([])
        expect(warning.mock.calls.some(args => args.join(' ').includes('sendText failed'))).toBe(true)
      } finally {
        warning.mockRestore()
        response.mockRestore()
      }
    })
  }
})
