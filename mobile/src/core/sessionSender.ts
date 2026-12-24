import type { ChatState, ClientMessage, Host, PermissionRequest } from './types'
import type { TeamControl } from './teamPlan'

type Sender = (message: ClientMessage) => boolean

type Decisions = {
  host?: Host
  incarnationId: string
  members: TeamControl['members']
  requests: PermissionRequest[]
  ready: boolean
  error?: ChatState['error']
}
type ActiveDecisions = Decisions & { respond(request: PermissionRequest, message: ClientMessage): boolean }
type Registration = { send: Sender; decisions?: ActiveDecisions; host?: Host }
const senders = new Map<string, Registration>()
const listeners = new Map<string, Set<() => void>>()
const key = (hostId: string, sessionId: string) => JSON.stringify([hostId, sessionId])

function changed(target: string) {
  listeners.get(target)?.forEach(listener => listener())
}

export function watchSessionDecisions(hostId: string, sessionId: string, listener: () => void) {
  const target = key(hostId, sessionId)
  const group = listeners.get(target) ?? new Set()
  group.add(listener)
  listeners.set(target, group)
  return () => {
    group.delete(listener)
    if (!group.size && listeners.get(target) === group) listeners.delete(target)
  }
}

export function sessionDecisions(hostId: string, sessionId: string) {
  return senders.get(key(hostId, sessionId))?.decisions
}

/** A worker question arrives on its leader's socket. Never infer ownership from a display name. */
export function memberQuestion(active?: ActiveDecisions, incarnationId?: string, sessionId?: string) {
  if (!active || !sessionId || !incarnationId || active.incarnationId !== incarnationId) return
  const request = active.requests.find(item => {
    if (item.toolName !== 'AskUserQuestion' || item.requestId.startsWith('runtime:')) return false
    const owners = active.members.filter(member => member.requestIds.includes(item.requestId))
    return owners.length === 1 && owners[0]!.sessionId === sessionId && owners[0]!.state === 'waiting_approval'
  })
  if (!request) return
  return {
    request,
    ready: active.ready,
    serverError: active.error,
    send: (message: ClientMessage) => active.respond(request, message),
  }
}

function isQuestionResponse(message: ClientMessage) {
  if (message.type === 'ask_user_question_activity') return true
  if (message.type !== 'permission_response' || message.rule !== undefined ||
      message.runtimeOverride !== undefined || message.permissionUpdates !== undefined) return false
  if (!message.allowed) return message.updatedInput === undefined
  const answers = message.updatedInput?.answers
  return message.denyMessage === undefined && !!answers && typeof answers === 'object' &&
    !Array.isArray(answers) && Object.values(answers).every(value => typeof value === 'string')
}

/**
 * 会话页把它的 WebSocket 发送函数登记在这里，其他页面（如子 Agent 全屏页）
 * 不必再开一条连接就能发「停止后台任务」。返回注销函数；同一会话后登记的覆盖先登记的。
 */
export function registerSessionSender(hostId: string, sessionId: string, send: Sender,
  current?: (request: PermissionRequest) => boolean, host?: Host) {
  const target = key(hostId, sessionId)
  const registration: Registration = { send, host }
  senders.set(target, registration)
  changed(target)
  function publish(data?: Decisions) {
    if (senders.get(target) !== registration) return
    const decisions: ActiveDecisions | undefined = data && {
      ...data,
      respond(request, message) {
        if (!data.ready || sessionDecisions(hostId, sessionId) !== decisions || !data.requests.includes(request) ||
            (current && !current(request)) || request.toolName !== 'AskUserQuestion' ||
            !('requestId' in message) || !isQuestionResponse(message) ||
            message.requestId !== request.requestId) return false
        return send(message)
      },
    }
    registration.decisions = decisions
    changed(target)
  }
  return Object.assign(() => {
    if (senders.get(target) !== registration) return
    senders.delete(target)
    changed(target)
  }, { publish })
}

/** A confirmation dialog belongs to the socket registration that opened it. */
export function captureSessionSender(host: Host, sessionId: string): Sender {
  const target = key(host.id, sessionId)
  const owner = senders.get(target)
  return message => !!owner && (!owner.host || owner.host === host) &&
    senders.get(target) === owner && owner.send(message)
}

/** 没有登记或连接没就绪时返回 false。 */
export function sendToSession(hostId: string, sessionId: string, message: ClientMessage) {
  return senders.get(key(hostId, sessionId))?.send(message) ?? false
}
