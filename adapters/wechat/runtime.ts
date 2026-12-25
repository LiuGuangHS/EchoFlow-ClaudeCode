import { ProjectPicker, formatProjectPicker } from '../common/project-selection-router.js'
import { adapterMigrationLifecycle, registerAdapterShutdown } from '../common/migration-lifecycle.js'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WsBridge, type ServerMessage, type AttachmentRef } from '../common/ws-bridge.js'
import { MessageDedup } from '../common/message-dedup.js'
import { MessageBuffer } from '../common/message-buffer.js'
import { loadConfig } from '../common/config.js'
import {
  formatImHelp,
  formatImStatus,
  formatPermissionRequest,
  splitMessage,
} from '../common/format.js'
import {
  formatPermissionInstructions,
  parsePermissionCommand,
} from '../common/permission.js'
import { SessionStore } from '../common/session-store.js'
import { formatImPermissionSubmissionNotice, submitImPermissionDecision, syncImPermissionState } from '../common/permission-sync.js'
import { SessionSelectionController } from '../common/session-selection.js'
import { createAdapterClient } from '../common/adapter-client.js'
import { restoreStoredSessionBinding, SESSION_RECONNECT_NOTICE, type SessionRestoreResult } from '../common/session-recovery.js'
import { isAllowedUser, tryPair } from '../common/pairing.js'
import { AttachmentStore } from '../common/attachment/attachment-store.js'
import { checkAttachmentLimit } from '../common/attachment/attachment-limits.js'
import { WechatTypingController } from './typing.js'
import {
  createWechatClientId,
  extractWechatText,
  getWechatConfig,
  getWechatUpdates,
  sendWechatTyping,
  sendWechatItem,
  uploadWechatItem,
  type WechatMessageItem,
  WechatApiRejection,
  WECHAT_DEFAULT_BASE_URL,
  type WechatMessage,
} from './protocol.js'
import { collectWechatMediaCandidates, WechatMediaService } from './media.js'

import { createBatch, describeDelivery, textItems, WechatDeliveryJournal, type WechatBatch } from './delivery.js'
import { loadWechatUpload, WechatOutput } from './outbound.js'

const GET_UPDATES_TIMEOUT_MS = 35_000

const config = loadConfig()
if (!config.wechat.botToken || !config.wechat.accountId) {
  console.error('[WeChat] Missing QR-bound account. Bind WeChat in Desktop Settings > IM.')
  process.exit(1)
}

const baseUrl = config.wechat.baseUrl || WECHAT_DEFAULT_BASE_URL
const accountId = config.wechat.accountId
const botToken = config.wechat.botToken
const journal = new WechatDeliveryJournal(accountId)
const bridge = new WsBridge(config.serverUrl, 'wechat', undefined, {
  onDisconnect(chatId) {
    typingController.stop(chatId)
    typingTickets.delete(chatId)
    blockBuffers.get(chatId)?.reset()
    blockBuffers.delete(chatId)
    const state = getRuntimeState(chatId)
    if (!state.pendingPermissionCount) state.state = 'idle'
    state.verb = undefined
  },
})
const dedup = new MessageDedup()
const sessionStore = new SessionStore()
const { httpClient, defaultWorkDir, enqueue } = createAdapterClient(config, config.wechat)
const attachmentStore = new AttachmentStore()
const media = new WechatMediaService(attachmentStore)
const pendingProjectSelection = new ProjectPicker(httpClient)
const runtimeStates = new Map<string, ChatRuntimeState>()
const blockBuffers = new Map<string, MessageBuffer>()
const contextTokens = new Map<string, string>()
const typingTickets = new Map<string, string>()
const pendingPermissions = new Map<string, Set<string>>()
const permissionNotices = new Map<string, Map<string, WechatBatch>>()
const sending = new Set<string>()
const submittingPermissions = new Map<string, Set<string>>()
const typingController = new WechatTypingController(sendTypingIndicator)

let getUpdatesBuf = ''
const inbound = new Set<Promise<void>>()

const sessionSelectionController = new SessionSelectionController({
  httpClient,
  bridge,
  sessionStore,
  sendNotice: async (chatId, text) => { await sendText(chatId, text) },
  onServerMessage: handleServerMessage,
  clearTransientState: clearTransientChatState,
  clearProjectSelection: (chatId) => { pendingProjectSelection.delete(chatId) },
  isBusy: (chatId) => {
    const runtime = getRuntimeState(chatId)
    return runtime.state !== 'idle' || runtime.pendingPermissionCount > 0
      || (pendingPermissions.get(chatId)?.size ?? 0) > 0
  },
})

type ChatRuntimeState = {
  state: 'idle' | 'thinking' | 'streaming' | 'tool_executing' | 'permission_pending'
  verb?: string
  model?: string
  pendingPermissionCount: number
}

function getRuntimeState(chatId: string): ChatRuntimeState {
  let state = runtimeStates.get(chatId)
  if (!state) {
    state = { state: 'idle', pendingPermissionCount: 0 }
    runtimeStates.set(chatId, state)
  }
  return state
}

async function sendItem(chatId: string, clientId: string, item: WechatMessageItem, current = () => true): Promise<void> {
  const contextToken = contextTokens.get(chatId)
  const params = { baseUrl, token: botToken, to: chatId, clientId, item }
  try {
    await sendWechatItem({ ...params, contextToken })
  } catch (err) {
    if (!contextToken || !(err instanceof WechatApiRejection) || ![-14, 40001].includes(err.code)) throw err
    if (!current()) return
    if (contextTokens.get(chatId) === contextToken) contextTokens.delete(chatId)
    await sendWechatItem(params)
  }
}

// Commands and delivery reports never replace the reply they describe.
async function sendText(chatId: string, text: string): Promise<void> {
  for (const chunk of splitMessage(text, 3500)) {
    await sendItem(chatId, createWechatClientId(), { type: 1, text_item: { text: chunk } })
  }
}

function sessionId(chatId: string): string | null {
  return sessionStore.get(chatId)?.sessionId ?? null
}

async function deliverBatch(chatId: string, batch: WechatBatch, selected?: number, current = () => true): Promise<void> {
  if (sending.has(batch.id) || batch.closed) return
  sending.add(batch.id)
  try {
    for (const [index, item] of batch.items.entries()) {
      if (selected !== undefined && selected !== index + 1) continue
      if (!current() || batch.closed || batch.sessionId !== sessionId(chatId)) return
      if (item.state === 'confirmed' || item.state === 'skipped') continue
      if (item.state === 'unknown') {
        if (batch.requestId) return
        continue
      }
      const payload = item.payload
      if (!payload) return
      let message: WechatMessageItem
      if (payload.kind === 'text') {
        message = { type: 1, text_item: { text: payload.text } }
      } else {
        const upload = await loadWechatUpload(payload, sessionStore.get(chatId)?.workDir).catch(() => null)
        if (!current()) return
        if (!upload) {
          item.state = 'skipped'
          delete item.payload
          journal.save(chatId, batch)
          continue
        }
        try {
          message = await uploadWechatItem({ baseUrl, token: botToken, to: chatId }, upload.kind, upload.name, upload.buffer)
        } catch {
          // Upload staging never sends a chat message.
          item.state = 'rejected'
          journal.save(chatId, batch)
          continue
        }
      }
      if (!current() || batch.closed || sessionId(chatId) !== batch.sessionId) return
      // Commit the unknown outcome before calling sendmessage. A crash or a
      // failed receipt write must never make this item look safe to replay.
      item.state = 'unknown'
      delete item.payload
      journal.save(chatId, batch)
      try {
        await sendItem(chatId, item.clientId, message, current)
        if (!current() || batch.closed) return
        item.state = 'confirmed'
      } catch (error) {
        if (!current() || batch.closed) return
        if (error instanceof WechatApiRejection) {
          item.state = 'rejected'
          item.payload = payload
          journal.save(chatId, batch)
        }
        if (batch.requestId) throw error
        continue
      }
      journal.save(chatId, batch)
    }
  } finally {
    sending.delete(batch.id)
  }
}

async function deliveryCommand(chatId: string, input: string): Promise<boolean> {
  const match = /^\/(delivery|retry|channel)(?:\s+(.*))?$/i.exec(input)
  if (!match) return false
  const [id, number, extra] = (match[2] ?? '').split(/\s+/)
  const batches = journal.list(chatId, sessionId(chatId))
  let batch = id ? batches.find(entry => entry.id === id) : batches[0]
  if (match[1]!.toLowerCase() === 'channel') {
    const connection = bridge.isSessionOpen(chatId) ? '已连接' : '未连接'
    await sendText(chatId, `微信通道在线，当前会话${connection}。待审批 ${pendingPermissions.get(chatId)?.size ?? 0} 项。\n` +
      (batch ? describeDelivery(batch) : '暂无投递记录。'))
    return true
  }
  if (!batch) {
    await sendText(chatId, '当前会话暂无对应的投递记录。')
    return true
  }
  if (match[1]!.toLowerCase() === 'retry') {
    if (extra || (number && (!/^[1-9]\d*$/.test(number) || Number(number) > batch.items.length))) {
      await sendText(chatId, '请发送 /retry <批次> [单项编号]，可用 /delivery 查询。')
      return true
    }
    if (batch.requestId) {
      const requestId = batch.requestId
      const active = permissionNotices.get(chatId)?.get(requestId)
      if (!active || active.id !== batch.id || !pendingPermissions.get(chatId)?.has(requestId) ||
        submittingPermissions.get(chatId)?.has(requestId) || active.items.some(item => item.state === 'unknown')) {
        await sendText(chatId, '审批投递状态待核对，请先查看当前会话。')
        return true
      }
      batch = active
    }
    try {
      await deliverBatch(chatId, batch, number ? Number(number) : undefined)
    } catch {
      // Re-read the persisted result, including a rejection or unknown send.
    }
    batch = journal.list(chatId, sessionId(chatId)).find(entry => entry.id === batch?.id)
  }
  await sendText(chatId, batch ? describeDelivery(batch) : '该批次已结束。')
  return true
}

function getBlockBuffer(chatId: string): MessageBuffer {
  const existing = blockBuffers.get(chatId)
  if (existing) return existing
  const output = new WechatOutput()
  const batch = createBatch(sessionId(chatId), [])
  const current = () => blockBuffers.get(chatId) === buffer
  const buffer: MessageBuffer = new MessageBuffer(async (text, complete) => {
    if (!current()) return
    const additions = output.take(text, complete)
    if (!additions.length) return
    const first = batch.items.length
    batch.items.push(...additions)
    journal.save(chatId, batch)
    // Later stream flushes must not implicitly retry an earlier rejected part.
    for (let index = first; index < batch.items.length; index++) {
      await deliverBatch(chatId, batch, index + 1, current)
    }
    if (current() && additions.some(item => item.state !== 'confirmed')) {
      await sendText(chatId, describeDelivery(batch))
    }
  }, 3000, 200)
  blockBuffers.set(chatId, buffer)
  return buffer
}

async function sendTypingIndicator(chatId: string, status: 'typing' | 'cancel'): Promise<void> {
  try {
    const typingTicket = await getTypingTicket(chatId, status)
    if (!typingTicket) return
    await sendWechatTyping({
      baseUrl,
      token: botToken,
      ilinkUserId: chatId,
      typingTicket,
      status,
    })
  } catch (err) {
    typingTickets.delete(chatId)
    if (status === 'typing') {
      try {
        const typingTicket = await getTypingTicket(chatId, status)
        if (!typingTicket) return
        await sendWechatTyping({
          baseUrl,
          token: botToken,
          ilinkUserId: chatId,
          typingTicket,
          status,
        })
        return
      } catch {
        // Fall through to the warning below with the original error.
      }
    }
    console.warn('[WeChat] sendTyping failed:', err instanceof Error ? err.message : err)
  }
}

async function getTypingTicket(chatId: string, status: 'typing' | 'cancel'): Promise<string | null> {
  let typingTicket = typingTickets.get(chatId)
  if (!typingTicket && status === 'typing') {
    const configResp = await getWechatConfig({
      baseUrl,
      token: botToken,
      ilinkUserId: chatId,
      contextToken: contextTokens.get(chatId),
    })
    if (typeof configResp.ret === 'number' && configResp.ret !== 0) {
      throw new Error(`getconfig returned ${configResp.ret}: ${configResp.errmsg ?? ''}`)
    }
    typingTicket = configResp.typing_ticket
    if (typingTicket) typingTickets.set(chatId, typingTicket)
  }
  return typingTicket || null
}

function clearTransientChatState(chatId: string): void {
  blockBuffers.get(chatId)?.reset()
  blockBuffers.delete(chatId)
  pendingPermissions.delete(chatId)
  for (const batch of permissionNotices.get(chatId)?.values() ?? []) journal.close(chatId, batch)
  permissionNotices.delete(chatId)
  submittingPermissions.delete(chatId)
  typingController.stop(chatId)
  const runtime = getRuntimeState(chatId)
  runtime.state = 'idle'
  runtime.verb = undefined
  runtime.pendingPermissionCount = 0
}

function enqueueWechat(chatId: string, task: () => Promise<void>): void {
  const operation = enqueue(chatId, async () => {
    try {
      await task()
    } catch (err) {
      typingController.stop(chatId)
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[WeChat] Failed to handle message for ${redactChatId(chatId)}:`, err)
      try {
        await sendText(chatId, `处理消息失败：${message}`)
      } catch (sendErr) {
        console.error(`[WeChat] Failed to report message handling error for ${redactChatId(chatId)}:`, sendErr)
      }
    }
  })
  inbound.add(operation)
  const settled = () => { inbound.delete(operation) }
  void operation.then(settled, settled)
}

async function ensureExistingSession(chatId: string): Promise<SessionRestoreResult> {
  return await restoreStoredSessionBinding({
    chatId,
    bridge,
    sessionStore,
    httpClient,
    onServerMessage: (msg) => handleServerMessage(chatId, msg),
    logPrefix: '[WeChat]',
    clearTransientState: () => clearTransientChatState(chatId),
  })
}

async function buildStatusText(chatId: string): Promise<string> {
  const result = await ensureExistingSession(chatId)
  if (result.status === 'unavailable') return SESSION_RECONNECT_NOTICE
  if (result.status === 'missing') return formatImStatus(null)
  const stored = result.session

  const runtime = getRuntimeState(chatId)
  let projectName = path.basename(stored.workDir) || stored.workDir
  let branch: string | null = null

  try {
    const gitInfo = await httpClient.getGitInfo(stored.sessionId)
    projectName = gitInfo.repoName || path.basename(gitInfo.workDir) || projectName
    branch = gitInfo.branch
  } catch {
    // Keep IM status best-effort.
  }

  let taskCounts:
    | {
        total: number
        pending: number
        inProgress: number
        completed: number
      }
    | undefined

  try {
    const tasks = await httpClient.getTasksForSession(stored.sessionId)
    if (tasks.length > 0) {
      taskCounts = {
        total: tasks.length,
        pending: tasks.filter((task) => task.status === 'pending').length,
        inProgress: tasks.filter((task) => task.status === 'in_progress').length,
        completed: tasks.filter((task) => task.status === 'completed').length,
      }
    }
  } catch {
    // Keep IM status best-effort.
  }

  return formatImStatus({
    sessionId: stored.sessionId,
    projectName,
    branch,
    model: runtime.model,
    state: runtime.state,
    verb: runtime.verb,
    pendingPermissionCount: runtime.pendingPermissionCount,
    taskCounts,
  })
}

async function ensureSession(chatId: string): Promise<boolean> {
  const result = await ensureExistingSession(chatId)
  if (result.status === 'restored') return true
  if (result.status === 'unavailable') {
    await sendText(chatId, SESSION_RECONNECT_NOTICE)
    return false
  }

  const workDir = defaultWorkDir
  if (workDir) return await createSessionForChat(chatId, workDir)

  await showProjectPicker(chatId)
  return false
}

async function createSessionForChat(chatId: string, workDir: string): Promise<boolean> {
  sessionSelectionController.clear(chatId)
  try {
    bridge.resetSession(chatId)
    clearTransientChatState(chatId)
    const sessionId = await httpClient.createSession(workDir)
    sessionStore.set(chatId, sessionId, workDir)
    bridge.connectSession(chatId, sessionId)
    bridge.onServerMessage(chatId, (msg) => handleServerMessage(chatId, msg))
    const opened = await bridge.waitForOpen(chatId)
    if (!opened) {
      await sendText(chatId, '连接服务器超时，请重试。')
      return false
    }
    return true
  } catch (err) {
    await sendText(chatId, `无法创建会话: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}

async function showProjectPicker(chatId: string): Promise<void> {
  sessionSelectionController.clear(chatId)
  try {
    const scope = await pendingProjectSelection.list(chatId)
    await sendText(chatId, formatProjectPicker(scope, defaultWorkDir))
  } catch (err) {
    await sendText(chatId, `无法获取项目列表: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function startNewSession(chatId: string, query?: string): Promise<void> {
  sessionSelectionController.clear(chatId)
  const project = query
    ? await pendingProjectSelection.select(chatId, query, text => sendText(chatId, text))
    : null
  if (query && !project) return

  bridge.resetSession(chatId)
  sessionStore.delete(chatId)
  clearTransientChatState(chatId)
  pendingProjectSelection.delete(chatId)

  const workDir = project?.realPath ?? defaultWorkDir
  if (!workDir) return showProjectPicker(chatId)
  if (await createSessionForChat(chatId, workDir)) {
    const message = project
      ? `已新建会话：${project.projectName}${project.branch ? ` (${project.branch})` : ''}`
      : '已新建会话，可以开始对话了。'
    await sendText(chatId, message)
  }
}

async function handleServerMessage(chatId: string, msg: ServerMessage): Promise<void> {
  const runtime = getRuntimeState(chatId)
  const settled: string[] = []
  if (syncImPermissionState(chatId, msg, runtime, pendingPermissions, {
    submittingPermissions,
    requestSyncState: (id) => bridge.requestSyncState(id),
    onSettled: (id) => {
      const notices = permissionNotices.get(chatId)
      const batch = notices?.get(id)
      if (batch) journal.close(chatId, batch)
      notices?.delete(id)
      if (!notices?.size) permissionNotices.delete(chatId)
      settled.push(id)
    },
  })) {
    if (msg.type === 'error') await sendText(chatId, msg.message)
    for (const id of settled) await sendText(chatId, `权限请求 ${id} 已不再等待确认。`)
    return
  }

  switch (msg.type) {
    case 'connected':
      break

    case 'status':
      runtime.state = msg.state
      runtime.verb = typeof msg.verb === 'string' ? msg.verb : undefined
      if (msg.state === 'thinking' || msg.state === 'tool_executing') {
        typingController.start(chatId)
      } else if (msg.state === 'idle') {
        typingController.stop(chatId)
      }
      break
    case 'content_start':
      if (msg.blockType === 'text') {
        runtime.state = 'streaming'
      } else if (msg.blockType === 'tool_use') {
        runtime.state = 'tool_executing'
        runtime.verb = typeof msg.toolName === 'string' ? msg.toolName : runtime.verb
        typingController.start(chatId)
      }
      break
    case 'content_delta':
      if (typeof msg.text === 'string' && msg.text) {
        getBlockBuffer(chatId).append(msg.text)
      }
      break
    case 'tool_use_complete':
      runtime.state = 'tool_executing'
      runtime.verb = typeof msg.toolName === 'string' ? msg.toolName : runtime.verb
      typingController.start(chatId)
      break
    case 'tool_result':
      runtime.state = 'thinking'
      runtime.verb = undefined
      typingController.start(chatId)
      break
    case 'permission_request': {
      const { requestId } = msg
      if (submittingPermissions.get(chatId)?.has(requestId)) break
      // A snapshot establishes pending ownership, but says nothing about WeChat delivery.
      const notices = permissionNotices.get(chatId) ?? new Map<string, WechatBatch>()
      const session = sessionId(chatId)
      const previous = notices.get(requestId) ?? journal.list(chatId, session).find(entry => entry.requestId === requestId)
      const notice = previous ?? createBatch(session, textItems(
        `${formatPermissionRequest(msg.toolName, msg.input, requestId)}\n\n${formatPermissionInstructions(requestId)}`,
      ), requestId)
      notices.set(requestId, notice)
      permissionNotices.set(chatId, notices)
      const pending = pendingPermissions.get(chatId) ?? new Set<string>()
      pending.add(requestId)
      pendingPermissions.set(chatId, pending)
      runtime.pendingPermissionCount = pending.size
      runtime.state = 'permission_pending'
      typingController.stop(chatId)
      if (!previous) journal.save(chatId, notice)
      await deliverBatch(chatId, notice, undefined, () =>
        permissionNotices.get(chatId)?.get(requestId) === notice && !submittingPermissions.get(chatId)?.has(requestId))
      break
    }
    case 'message_complete': {
      runtime.state = 'idle'
      runtime.verb = undefined
      typingController.stop(chatId)
      await blockBuffers.get(chatId)?.complete()
      blockBuffers.delete(chatId)
      break
    }
    case 'error':
      runtime.state = 'idle'
      runtime.verb = undefined
      typingController.stop(chatId)
      blockBuffers.get(chatId)?.reset()
      blockBuffers.delete(chatId)
      await sendText(chatId, `错误: ${msg.message}`)
      break
    case 'system_notification':
      if (msg.subtype === 'init' && msg.data && typeof msg.data === 'object') {
        const model = (msg.data as Record<string, unknown>).model
        if (typeof model === 'string' && model.trim()) runtime.model = model
      }
      break
  }
}

async function routeUserMessage(message: WechatMessage): Promise<void> {
  const chatId = message.from_user_id
  if (!chatId || (message.to_user_id && message.to_user_id !== accountId) || message.message_type === 2) return
  const messageKey = `${chatId}:${message.message_id ?? message.client_id ?? ''}:${message.seq ?? ''}:${message.create_time_ms ?? ''}`
  if (!dedup.tryRecord(messageKey)) return
  if (message.context_token) contextTokens.set(chatId, message.context_token)

  const text = extractWechatText(message.item_list).trim()
  const mediaCandidates = collectWechatMediaCandidates(message.item_list)
  if (!text && mediaCandidates.length === 0) return
  console.log(`[WeChat] Received from ${redactChatId(chatId)}`)

  if (!isAllowedUser('wechat', chatId)) {
    const success = text
      ? tryPair(text, { userId: chatId, displayName: 'WeChat User' }, 'wechat')
      : false
    await sendText(
      chatId,
      success
        ? '配对成功！现在可以开始聊天了。\n\n发送消息即可与 AgentMates 对话。发送 /help 查看可用命令。'
        : '未授权。请先在 EchoFlow AgentMates 桌面端完成微信扫码绑定，再生成 IM 配对码后发送给我。',
    )
    return
  }

  enqueueWechat(chatId, async () => {
    if (!isAllowedUser('wechat', chatId)) return
    const hasAttachments = mediaCandidates.length > 0
    if (!hasAttachments && await deliveryCommand(chatId, text)) return
    if (!hasAttachments && (text === '/help' || text === '帮助')) {
      await sendText(chatId, formatImHelp() + '\n/channel 查看微信通道状态\n/delivery [批次] 查询投递\n/retry [批次] [编号] 补发明确未送达的内容')
      return
    }
    if (!hasAttachments && (text === '/status' || text === '状态')) {
      await sendText(chatId, await buildStatusText(chatId))
      return
    }
    if (!hasAttachments && (text === '/projects' || text === '项目列表')) {
      await showProjectPicker(chatId)
      return
    }
    if (!hasAttachments && (text === '/new' || text === '新会话' || text.startsWith('/new '))) {
      const arg = text.startsWith('/new ') ? text.slice(5).trim() : ''
      await startNewSession(chatId, arg || undefined)
      return
    }
    if (!hasAttachments && (text === '/stop' || text === '停止')) {
      const result = await ensureExistingSession(chatId)
      if (result.status !== 'restored') {
        await sendText(chatId, result.status === 'unavailable' ? SESSION_RECONNECT_NOTICE : formatImStatus(null))
        return
      }
      const sent = bridge.sendStopGeneration(chatId)
      await sendText(chatId, sent ? '已发送停止信号。' : '停止信号发送失败，请检查连接后重试。')
      return
    }
    if (!hasAttachments && (text === '/clear' || text === '清空')) {
      const result = await ensureExistingSession(chatId)
      if (result.status !== 'restored') {
        await sendText(chatId, result.status === 'unavailable' ? SESSION_RECONNECT_NOTICE : formatImStatus(null))
        return
      }
      clearTransientChatState(chatId)
      const sent = bridge.sendUserMessage(chatId, '/clear')
      if (sent) getRuntimeState(chatId).state = 'thinking'
      await sendText(chatId, sent ? '已清空当前会话上下文。' : '无法发送 /clear，请先发送 /new 重新连接会话。')
      return
    }
    const permissionDecision = !hasAttachments ? parsePermissionCommand(text, pendingPermissions.get(chatId)) : null
    if (permissionDecision) {
      const result = submitImPermissionDecision(
        chatId, permissionDecision, pendingPermissions.get(chatId), submittingPermissions, bridge,
      )
      await sendText(chatId, formatImPermissionSubmissionNotice(result, permissionDecision.requestId))
      return
    }
    if (!hasAttachments && await sessionSelectionController.handleInput(chatId, text)) return

    if (!hasAttachments && pendingProjectSelection.has(chatId)) {
      await startNewSession(chatId, text)
      return
    }

    const ready = await ensureSession(chatId)
    if (!ready) return
    const attachments = await collectAttachments(chatId, mediaCandidates)
    const effectiveText = text || (attachments.length > 0 ? '(用户发送了附件)' : '')
    if (!effectiveText && attachments.length === 0) return
    const sent = bridge.sendUserMessage(chatId, effectiveText, attachments.length ? attachments : undefined)
    if (sent) {
      typingController.start(chatId)
      getRuntimeState(chatId).state = 'thinking'
    } else {
      typingController.stop(chatId)
      await sendText(chatId, '消息发送失败，连接可能已断开。请发送 /new 重新开始。')
    }
  })
}

async function collectAttachments(
  chatId: string,
  candidates: ReturnType<typeof collectWechatMediaCandidates>,
): Promise<AttachmentRef[]> {
  if (candidates.length === 0) return []
  const stored = sessionStore.get(chatId)
  const sessionId = stored?.sessionId ?? chatId
  const settled = await Promise.allSettled(candidates.map((candidate) => media.downloadCandidate(candidate, sessionId)))
  const attachments: AttachmentRef[] = []
  let failures = 0
  for (const result of settled) {
    if (result.status === 'rejected') {
      failures += 1
      console.error('[WeChat] media download failed:', result.reason)
      continue
    }
    const local = result.value
    const check = checkAttachmentLimit(local.kind, local.size, local.mimeType)
    if (!check.ok) {
      await sendText(chatId, check.hint)
      continue
    }
    if (local.kind === 'image') {
      attachments.push({
        type: 'image',
        name: local.name,
        data: local.buffer.toString('base64'),
        mimeType: local.mimeType,
      })
    } else {
      attachments.push({
        type: 'file',
        name: local.name,
        path: local.path,
        mimeType: local.mimeType,
      })
    }
  }
  if (failures > 0) {
    await sendText(
      chatId,
      failures === candidates.length ? '附件下载失败，请稍后重试。' : `${failures} 个附件下载失败，已跳过。`,
    )
  }
  return attachments
}

async function pollLoop(signal: AbortSignal): Promise<void> {
  while (!adapterMigrationLifecycle.isQuiescing) {
    try {
      const resp = await getWechatUpdates({
        baseUrl,
        token: botToken,
        getUpdatesBuf,
        timeoutMs: GET_UPDATES_TIMEOUT_MS,
        signal,
      })
      if (adapterMigrationLifecycle.isQuiescing) return
      if (resp.get_updates_buf) getUpdatesBuf = resp.get_updates_buf
      const hasRetError = typeof resp.ret === 'number' && resp.ret !== 0
      const hasErrCode = typeof resp.errcode === 'number' && resp.errcode !== 0
      if (hasRetError || hasErrCode) {
        console.warn(`[WeChat] getupdates error: ${resp.errcode ?? resp.ret} ${resp.errmsg ?? ''}`)
      } else {
        for (const msg of resp.msgs ?? []) {
          if (adapterMigrationLifecycle.isQuiescing) return
          await routeUserMessage(msg)
        }
        continue
      }
    } catch (err) {
      if (adapterMigrationLifecycle.isQuiescing) return
      console.error('[WeChat] poll loop error:', err instanceof Error ? err.message : err)
    }
    await delay(3000, undefined, { signal }).catch(err => {
      if (!signal.aborted) throw err
    })
  }
}

function redactChatId(chatId: string): string {
  if (chatId.length <= 12) return chatId
  return `${chatId.slice(0, 6)}...${chatId.slice(-6)}`
}

console.log('[WeChat] Starting adapter...')
console.log(`[WeChat] Account: ${accountId}`)
export function startWeChatAdapter(): void {
  void attachmentStore.gc().catch((err) => {
    console.warn('[WeChat] AttachmentStore.gc failed:', err instanceof Error ? err.message : err)
  })
  const stopPolling = new AbortController()
  const polling = adapterMigrationLifecycle.track(pollLoop(stopPolling.signal))
  registerAdapterShutdown(async () => {
    console.log('[WeChat] Shutting down...')
    stopPolling.abort()
    // Accepted commands may still need the bridge to finish writing their session binding.
    await Promise.allSettled([polling, ...inbound])
    for (const buffer of blockBuffers.values()) buffer.reset()
    blockBuffers.clear()
    typingController.destroy()
    bridge.destroy()
    dedup.destroy()
  })
}

export { bridge, dedup, sessionStore, sessionSelectionController, handleServerMessage, getRuntimeState, clearTransientChatState, createSessionForChat, showProjectPicker, routeUserMessage, startNewSession, typingController }
