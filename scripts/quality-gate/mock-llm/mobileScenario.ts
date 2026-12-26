import type { LocalConnection } from '../../../mobile/modules/echoflow-local-runtime'
import type { ChatState } from '../../../mobile/src/core/chat'
import { notificationPermissionResponse, runtimeMatches } from '../../../mobile/src/core/chatActions'
import type { ApiClient } from '../../../mobile/src/core/client'
import { newStreamId } from '../../../mobile/src/core/resumableStream'
import { SessionTransport, type SocketFactory } from '../../../mobile/src/core/sessionTransport'
import type { PermissionRequest } from '../../../mobile/src/core/types'

export type LocalRuntimeConnection = LocalConnection & { providerId: string }
type Decision = 'allow' | 'deny'
type Result = { exists: boolean; matches: boolean }
type WriteRequest = PermissionRequest & { input: { file_path: string; content: string } }
export type LocalRuntimeTestState = { chat?: ChatState } & (
  | { phase: 'connecting' | 'configuring' | 'running' | 'checking' }
  | { phase: 'approval'; request: WriteRequest }
  | { phase: 'done'; result: Result }
  | { phase: 'failed'; error: string }
)

type Dependencies = {
  client: Pick<ApiClient, 'host' | 'verify' | 'createSession' | 'history' | 'get'>
  socketFactory: SocketFactory
  random: Parameters<typeof newStreamId>[0]
  inspect(): Promise<Result>
  onState(state: LocalRuntimeTestState): void
}

function expectedWrite(request: PermissionRequest, workDir: string): request is WriteRequest {
  const input = request.input
  return request.toolName === 'Write' && !!input && typeof input === 'object' &&
    'file_path' in input && input.file_path === workDir + '/tasks.md' &&
    'content' in input && input.content === '# 待办清单\n\n- [ ] 确认本机运行\n'
}

/** One temporary session. The caller owns the native instance and stops it after dispose(). */
export function startLocalRuntimeTest(
  connection: LocalRuntimeConnection,
  { client, socketFactory, random, inspect, onState }: Dependencies
) {
  const { workDir, credential, providerId } = connection
  const model = { providerId, modelId: 'mock-model' }
  const abort = new AbortController()
  const { signal } = abort
  let transport: SessionTransport | undefined
  let phase: LocalRuntimeTestState['phase'] = 'connecting'
  let requestId: string | undefined
  let decision: Decision | undefined
  let baseline: number | undefined

  function dispose() {
    abort.abort()
    transport?.dispose()
  }

  function publish(state: LocalRuntimeTestState) {
    if (signal.aborted) return
    phase = state.phase
    if (phase === 'failed' || phase === 'done') dispose()
    onState({ chat: transport?.state, ...state })
  }

  function fail(error: string) {
    publish({ phase: 'failed', error })
  }

  async function checkResult(action: Decision) {
    publish({ phase: 'checking' })
    try {
      const result = await inspect()
      if (typeof result?.exists !== 'boolean' || typeof result.matches !== 'boolean')
        return fail('无法核对 tasks.md 的写入结果')
      if (action === 'allow' && (!result.exists || !result.matches))
        return fail(result.exists ? 'tasks.md 内容与预期不符' : '批准后未找到 tasks.md')
      if (action === 'deny' && (result.exists || result.matches))
        return fail('拒绝后仍检测到 tasks.md 或检查结果异常')
      publish({ phase: 'done', result })
    } catch {
      fail('读取本机测试结果失败')
    }
  }

  function update(chat: ChatState) {
    if (signal.aborted || !transport || phase === 'checking') return
    if (chat.error) return fail('本机会话执行失败')
    if (!chat.connected || transport.connection !== 'ready') return
    if (phase === 'connecting') {
      publish({ phase: 'configuring' })
      if (!transport.send({ type: 'set_runtime_config', ...model })) fail('无法选择离线模拟模型')
      return
    }
    if (chat.configPending) return
    if (!runtimeMatches(chat.runtime, model)) return fail('未确认离线模拟模型')
    if (phase === 'configuring') {
      baseline = chat.usageRevision
      // send 同步发布待发送消息，先推进状态，避免再次发送。
      phase = 'running'
      if (!transport.send({ type: 'user_message', content: '请把待办清单写入 tasks.md' }))
        fail('本机测试消息发送失败')
      return
    }
    const [request] = chat.permissions
    if (chat.computerUsePermissions.length || chat.permissions.length > 1 ||
        (request && (!expectedWrite(request, workDir) || (requestId && requestId !== request.requestId))))
      return fail('收到与本次测试不符的审批请求')
    // 只有 message_complete 会递增 usageRevision，停止或断线后的 idle 不算完成。
    if (chat.usageRevision !== baseline) {
      if (!decision) return fail('本轮结束前未收到你的审批决定')
      void checkResult(decision)
      return
    }
    if (request && !decision) {
      requestId = request.requestId
      publish({ phase: 'approval', request })
    } else {
      publish({ phase: 'running' })
    }
  }

  function decide(action: Decision) {
    if (signal.aborted || !transport || phase !== 'approval' || decision) return false
    const message = notificationPermissionResponse(transport.state, action, requestId)
    if (!message || !transport.send(message)) {
      fail('审批提交失败，无法确认执行结果')
      return false
    }
    decision = action
    publish({ phase: 'running' })
    return true
  }

  async function connect() {
    let error = '本机实例验证失败'
    try {
      await client.verify({ signal })
      if (signal.aborted) return
      error = '创建本机测试会话失败'
      const { sessionId } = await client.createSession({ workDir, permissionMode: 'default' })
      if (signal.aborted) return
      if (!sessionId) return fail(error)
      error = '连接本机测试会话失败'
      transport = new SessionTransport({
        client, credential, sessionId, platform: 'native', socketFactory,
        newStreamId: () => newStreamId(random),
        onState: update,
        onConnection(state) {
          if (state === 'ready' && transport) update(transport.state)
          if (state === 'pairing_required') fail('本机实例验证失败')
        },
        onError: () => fail(error),
      })
      transport.start()
    } catch {
      fail(error)
    }
  }

  void connect()
  return { decide, dispose }
}
