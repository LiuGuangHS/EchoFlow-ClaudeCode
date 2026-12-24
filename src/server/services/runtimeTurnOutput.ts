import { randomUUID } from 'node:crypto'
import type { FileHistorySnapshot } from '../../utils/fileHistory.js'
import type { RuntimeEvent, RuntimeSession } from '../runtime/contract.js'
import type { ServerMessage } from '../ws/events.js'
import type { RuntimeTranscriptBlock, SessionService } from './sessionService.js'
import { runtimeToolName } from './sessionTurnEvents.js'

export const runtimeIncomplete = {
  type: 'error', code: 'RUNTIME_TURN_INCOMPLETE', message: 'Check the session before sending again.', retryable: false,
} as const

type Tool = { id: string; parentToolUseId?: string }

/** The visible blocks and the existing session writer share one set of UUIDs. */
export function runtimeTurnOutput(
  sessions: SessionService, sessionId: string, owner: RuntimeSession, emit: (frame: ServerMessage) => void,
  current: () => boolean, parentUuid?: string,
) {
  const blocks: RuntimeTranscriptBlock[] = []
  const tools = new Map<string, Tool>()
  const questions = new Map<string, Tool>()
  let reply = ''
  let title: string | undefined
  let usageChanged = false
  let hadTools = false
  let hasFileOperations = false
  let failed = false
  let failure: Extract<ServerMessage, { type: 'error' }> | undefined
  let writes = Promise.resolve()
  let reason: Extract<RuntimeEvent, { kind: 'turn.completed' }>['reason'] = 'error'

  function result(tool: Tool, content: string, isError: boolean) {
    const { id, parentToolUseId } = tool
    blocks.push({ type: 'tool_result', uuid: randomUUID(), tool_use_id: id, content, is_error: isError, parentToolUseId })
    emit({ type: 'tool_result', toolUseId: id, content, isError, parentToolUseId })
  }

  function flush(final: boolean, fileHistory?: FileHistorySnapshot) {
    const usage = final && usageChanged ? owner.snapshot : undefined
    if (failed || (!blocks.length && !usage && !fileHistory)) return
    const batch = blocks.splice(0)
    // Keep reading the driver during disk I/O. A process can exit immediately
    // after reporting a known result, which must beat the unknown-outcome fallback.
    writes = writes.then(async () => {
      if (failed) return
      try {
        await sessions.appendRuntimeMessage(sessionId, owner, { blocks: batch, parentUuid, usage, fileHistory }, current)
        parentUuid = batch.at(-1)?.uuid ?? parentUuid
      } catch {
        // An append can have partially succeeded. Never replay it or link past it.
        failed = true
      }
    })
  }

  function consume(event: RuntimeEvent): void {
    switch (event.kind) {
      case 'request.retry':
        emit({ type: 'api_retry', attempt: event.attempt, maxRetries: event.maxRetries, retryDelayMs: event.delayMs,
          errorStatus: event.failure.status, errorType: event.failure.code, errorMessage: event.failure.message })
        break
      case 'request.failed':
        failure = { type: 'error', code: event.failure.code, message: event.failure.message, retryable: false }
        break
      case 'assistant.message':
      case 'assistant.delta': {
        if (!event.text) break
        const last = blocks.at(-1)
        if (last?.type === 'text') last.text += event.text
        else {
          const uuid = randomUUID()
          emit({ type: 'content_start', blockType: 'text', messageUuid: uuid })
          blocks.push({ type: 'text', uuid, text: event.text })
        }
        reply += event.text
        emit({ type: 'content_delta', text: event.text })
        break
      }
      case 'tool.started': {
        const id = event.toolUseId ?? randomUUID()
        const name = runtimeToolName(event.name)
        const input = event.preview?.input ?? {}
        const parentToolUseId = event.parentToolUseId
        tools.set(event.toolCallId, { id, parentToolUseId })
        hadTools = true
        hasFileOperations ||= name === 'Edit' || name === 'Write' || name === 'Bash'
        blocks.push({ type: 'tool_use', uuid: randomUUID(), id, name, input, parentToolUseId })
        emit({ type: 'tool_use_complete', toolUseId: id, toolName: name, input, parentToolUseId })
        return flush(false)
      }
      case 'tool.completed': {
        const tool = tools.get(event.toolCallId)
        if (!tool) break
        tools.delete(event.toolCallId)
        result(tool, event.incomplete ? 'Tool outcome unknown.' : event.resultSummary ?? '', event.isError)
        break
      }
      case 'assistant.thinking':
        emit({ type: 'thinking', text: event.text })
        break
      case 'approval.requested': {
        const { request } = event
        if (!request.form || !request.toolUseId) break
        hadTools = true
        questions.set(request.requestId, { id: request.toolUseId, parentToolUseId: request.parentToolUseId })
        blocks.push({ type: 'tool_use', uuid: randomUUID(), id: request.toolUseId, name: 'AskUserQuestion',
          input: { questions: request.form.questions }, parentToolUseId: request.parentToolUseId })
        return flush(false)
      }
      case 'approval.resolved': {
        const form = questions.get(event.requestId)
        if (!form) break
        questions.delete(event.requestId)
        const accepted = event.decision.optionId === 'accept'
        result(form, accepted ? 'Answer submitted.' : 'Question declined.', !accepted)
        break
      }
      case 'session.title':
        title = event.title
        break
      case 'usage':
        usageChanged ||= Boolean(event.cost || (event.contextUsed !== undefined && event.contextSize))
        break
      case 'turn.completed':
        reason = event.reason
        usageChanged ||= Boolean(event.sessionUsage)
        break
    }
  }

  async function finish(cancelled: boolean, fileHistory?: FileHistorySnapshot) {
    for (const form of questions.values()) result(form, 'Question cancelled.', true)
    for (const tool of tools.values()) result(tool, 'Tool outcome unknown.', true)
    if (reason === 'error' && !cancelled && hadTools) {
      blocks.push({ type: 'text', uuid: randomUUID(), text: '[' + runtimeIncomplete.code + '] ' + runtimeIncomplete.message })
    }
    flush(true, fileHistory)
    await writes
    return { completed: !failed && reason === 'end_turn', saved: !failed, title, reply }
  }

  function guide(uuid: string, content: string | Record<string, unknown>[]) {
    blocks.push({ type: 'guide', uuid, content })
    flush(false)
  }

  return {
    consume, guide, finish, drain: () => writes,
    get error() { return failed ? runtimeIncomplete : failure ?? runtimeIncomplete },
    get hadTools() { return hadTools },
    get hasFileOperations() { return hasFileOperations },
  }
}
