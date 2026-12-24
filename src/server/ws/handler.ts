import { readRuntimeModes, reportedServiceTier, sameRuntimeModes, supportsClaudeFast, supportsClaudeXHigh, type FastModeStatus, type RuntimeConfig, type RuntimeModes } from '../../shared/runtimeModes.js'
import { getMobileActivityTiming, mobileActivityClock } from './mobileActivityClock.js'
import { getSideChat, isSideChatId } from '../services/sideChatRegistry.js'
import { runtimeIncomplete, runtimeTurnOutput } from '../services/runtimeTurnOutput.js'
import { cancelRuntimeSuggestion, suggestRuntimePrompt } from '../services/runtimePromptAssist.js'
import { antigravityInstallation } from '../services/antigravityLifecycle.js'
import { startRuntimeFileHistory } from '../services/runtimeFileHistory.js'
import { withRuntimeHistory } from '../services/runtimeHistory.js'
import { migrationMaintenance } from '../migrationMaintenance.js'
/**
 * WebSocket connection handler
 *
 * 管理 WebSocket 连接生命周期，处理消息路由。
 * 用户消息通过 CLI 子进程（stream-json 模式）处理，
 * CLI stdout 消息被转换为 ServerMessage 并转发到 WebSocket。
 */

import type { ServerWebSocket } from 'bun'
import { persistRuntimeConfiguration, startAntigravitySession } from '../services/sessionExecutionBinding.js'
import { isAbsolute } from 'node:path'
import { readScheduledTaskMetadata, scheduledTaskDisplayText, type ScheduledTaskMetadata } from '../../utils/scheduledTaskMessage.js'
import { sessionMessageUuid } from '../../utils/sessionMessageInbox.js'
import { parseSessionCollaborationEnvelope } from '../../utils/sessionCollaborationEnvelope.js'
import { isShutdownTeamPrompt } from '../../utils/swarm/teamShutdownPrompt.js'
import { isTeamLeadNotice } from '../../utils/swarm/teamLeadNotice.js'
import { admitSessionUserTurn, emitSessionTurnEvent, runtimeTurnMessage } from '../services/sessionTurnEvents.js'
import type { RuntimeHost } from '../runtime/controlPlane.js'
import { RuntimeConfigurationUnknownError, type RuntimeConfigKey, type RuntimeEvent, type RuntimeSession } from '../runtime/contract.js'
import type { BrowserSessions } from '../services/browserSessions.js'
import type { AntigravityLocalTools } from '../services/antigravityLocalTools.js'
import type { BrowserSummary } from '../services/browserUseService.js'
import { SessionTurnOwnership } from '../services/sessionTurnOwnership.js'
import { ApiError } from '../middleware/errorHandler.js'
import type { SessionRuntimeSelection } from '../../shared/sessionDelegation.js'
import { validateSessionRuntime, resolveSessionRuntime } from '../services/sessionModelCatalog.js'
import { resolveSessionReferenceContext, runtimeReferenceContext, splitSessionReferenceContext } from '../services/sessionReferenceContext.js'

export type SessionConnection = Pick<ServerWebSocket<WebSocketData>, 'data' | 'send' | 'close'>
import type {
  AgentRunStreamMessage,
  ClientMessage,
  PermissionMode,
  ServerMessage,
  TokenUsage,
  TurnTiming,
} from './events.js'
import { CLI_RUNTIME_APPLIED_EVENT, RUNTIME_CONFIG_APPLIED_EVENT } from './events.js'
import { resolveClaudeCodeRuntimeId, resolveClaudeCodeRuntimePath, type ClaudeCodeRuntimeId } from '../services/claudeCodeRuntimeService.js'
import { PLAN_EXECUTION_CONTINUE_MESSAGE } from '../../constants/messages.js'
import * as os from 'node:os'
import {
  ConversationStartupError,
  conversationService,
} from '../services/conversationService.js'
import { endTeamsForParent, hasActiveTeamWorkForParent, listTeamPlanRuntimeParentIds, noteLeadUserMessage } from '../services/teamPlanRuntime.js'
import { powerActivityClock } from '../services/powerActivityClock.js'
import { releasePowerActivityLease } from '../services/powerActivityLease.js'
import { computerUseApprovalService } from '../services/computerUseApprovalService.js'
import {
  sessionService,
} from '../services/sessionService.js'
import { SettingsService } from '../services/settingsService.js'
import { ProviderService } from '../services/providerService.js'
import {
  getPresetDefaultEnv,
  getPresetReasoningProviderKind,
} from '../services/providerRuntimeEnv.js'
import { isOpenAIOfficialProviderId } from '../services/openaiOfficialProvider.js'
import { isGrokOfficialProviderId } from '../services/grokOfficialProvider.js'
import {
  DEEPSEEK_ACCOUNT_PROVIDER,
  isDeepSeekAccountProviderId,
} from '../services/deepseekAccountProvider.js'
import { getDesktopOpenAICodexModelCatalog } from '../services/openaiModelCatalog.js'
import {
  OPENAI_DEFAULT_MAIN_MODEL,
  getOpenAIModelCatalogEntry,
  isOpenAIReasoningEffort,
} from '../../services/openaiAuth/models.js'
import { GROK_DEFAULT_MAIN_MODEL, resolveGrokModel } from '../../services/grokAuth/models.js'
import { getDesktopGrokModelCatalog } from '../services/grokModelCatalog.js'
import { resolveClaudeOfficialRuntimeModel } from '../services/claudeOfficialRuntime.js'
import {
  getModelReasoningCapabilityOverride,
  isModelReasoningEffort,
  MODEL_REASONING_EFFORTS,
  normalizeModelReasoningEffort,
  resolveModelReasoningProfile,
} from '../../shared/modelReasoning.js'
import { resolveEchoFlowSiHubFormat } from '../../shared/modelApiFormats.js'
import { diagnosticsService } from '../services/diagnosticsService.js'
import {
  buildConversationTitleInput,
  deriveTitle,
  generateTitle,
  resolveTitleLanguagePreference,
  saveAiTitle,
  type TitleConversationTurn,
} from '../services/titleService.js'
import { parseSlashCommand } from '../../utils/slashCommandParsing.js'
import { archiveRemoteSession } from '../../utils/teleport/api.js'
import {
  prepareRuntimeWorkspace,
  shouldCreateWorktreeForSessionLaunch,
  verifyRuntimeWorkspace,
  withRuntimeCheckout,
} from '../services/repositoryLaunchService.js'
import { getDisconnectGraceMs } from './disconnectGraceConfig.js'
import {
  isPetClientMessageAllowed,
  toPetServerMessage,
} from '../petAccessPolicy.js'
import {
  activeBackgroundTaskIds,
  activeAgentTasks,
  activeNonAgentTasks,
  authoritativeStoppedTaskIds,
  agentStopRequestedSessions,
  nonAgentStopRequestedSessions,
  runtimeExitStoppedSessions,
  runtimeExitFailedSessions,
  getCliBackgroundTaskLifecycle,
  isAgentTaskType,
  untrackCliBackgroundTask,
  clearAgentRuntimeState,
  markTaskAuthoritativelyStopped,
  hasActiveBackgroundTasks,
  clearAgentStopFinalizationRetry,
  markActiveAgentsStopping,
} from './agentTaskState.js'
import type {
  ActiveAgentTaskState,
  ActiveNonAgentTaskState,
  CliBackgroundTaskLifecycle,
} from './agentTaskState.js'
import {
  ROOT_STREAM_SCOPE,
  extractAssistantStreamTextForTitle,
  extractAssistantMessageTextForTitle,
  cliParentToolUseId,
  cliStreamScope,
  scopedToolUseId,
  extractAssistantText,
  normalizeAskUserQuestionToolResult,
  classifyRuntimeErrorCode,
  toApiRetryServerMessage,
  toStreamingFallbackServerMessage,
  extractLocalCommandOutput,
  isCompactLocalCommandOutput,
  extractLocalCommand,
  extractGoalEvent,
  looksLikeGoalCommandOutput,
  getCompactBoundaryMessage,
  isCompactSummaryMessageContent,
  extractReplayUserText,
  normalizeCliTaskNotification,
} from './cliMessageParsing.js'
import {
  resetCurrentStreamAttempt,
  streamBlockKey,
  rememberActiveBlockScope,
  forgetActiveBlockScope,
  resolveActiveBlockKey,
  pendingToolBlockKey,
  rememberToolParentUseId,
  forgetToolParentUseId,
  consumeToolParentUseId,
} from './streamBlocks.js'
import type {
  SessionStreamState,
} from './streamBlocks.js'
import { projectLiveToolResult } from '../services/toolImageMedia.js'

const settingsService = new SettingsService()
const providerService = new ProviderService()

function buildSdkWebSocketUrl(
  ws: SessionConnection,
  sessionId: string,
): string {
  const url = new URL(`ws://${ws.data.serverHost}:${ws.data.serverPort}/sdk/${sessionId}`)
  url.searchParams.set('token', crypto.randomUUID())
  return url.toString()
}

/**
 * Cache slash commands from CLI init messages, keyed by sessionId.
 */
export type SessionSlashCommand = {
  name: string
  description: string
  argumentHint?: string
}

const sessionSlashCommands = new Map<string, SessionSlashCommand[]>()

/**
 * Timers for delayed session cleanup after client disconnect.
 * If a client reconnects before the timer fires, the timer is cancelled.
 */
// The longest automatic question wait is 30 minutes; leave room for its
// bounded model request before reclaiming a disconnected CLI.
const PENDING_PERMISSION_DISCONNECT_CLEANUP_MS = 31 * 60_000
// A background shell task may legitimately outlive a disconnected client, but
// nothing else bounds one that never emits a terminal notification — so a
// forgotten run_in_background loop would pin the CLI (and its process group)
// forever. Cap that keep-alive at the same order as the permission bound;
// once it elapses with the client still gone, the shared runtime is stopped and
// terminal bookends are published.
const BACKGROUND_TASK_DISCONNECT_MAX_MS = 31 * 60_000
/**
 * Close code for an SDK socket whose token is unknown or superseded. The CLI
 * transport treats 4003 as permanent (WebSocketTransport PERMANENT_CLOSE_CODES)
 * and shuts the runtime down. A retryable code (1008) kept a CLI the server no
 * longer tracks alive forever: the upgrade succeeds before the token check, and
 * every successful open resets the transport's reconnect give-up budget.
 */
const SDK_SOCKET_REJECTED_CLOSE_CODE = 4003
const sessionCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>()
/**
 * Idle-grace decisions that expired while the session's CLI was still starting
 * (issue #1485). stopSession cannot reach a runtime that startSession has not
 * registered yet, so the decision waits for that startup. A reconnect, a newer
 * schedule or runtime cleanup supersedes the pending decision.
 */
const startupDeferredDisconnectCleanups = new Map<string, object>()
const backgroundTaskCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>()
/**
 * Per-session removers for the active-work watcher (issue #764). When the last
 * client disconnects while a turn or background task is still running, we let
 * that work finish instead of killing the CLI, then start the idle grace timer.
 * The remover is also cleared on reconnect/cleanup.
 */
const sessionDisconnectWatchers = new Map<string, () => void>()

/**
 * Track sessions where user requested stop. Until a replacement turn begins
 * or the runtime is cleaned up, this keeps late foreground output from
 * reviving the renderer and suppresses the CLI_ERROR produced by the interrupt.
 */
const sessionStopRequested = new Set<string>()

/**
 * Track user message count and title state per session for auto-title generation.
 */
const sessionTitleState = new Map<string, {
  userMessageCount: number
  hasCustomTitle: boolean
  hasExistingTranscript: boolean
  persistTitleSource: boolean
  firstUserMessage: string
  completedTurns: TitleConversationTurn[]
  activeTurn?: TitleConversationTurn & { count: number }
  startedGenerationKeys: Set<string>
  generationSeq: number
}>()

type RuntimeOverride = RuntimeModes & {
  providerId: string | null
  modelId: string
  effort?: string
  requestedConfig?: RuntimeConfig
}
const strictCollaborationRuntimeSessions = new Set<string>()

type ActiveUserTurnState = {
  runtimeHost?: RuntimeHost
  localController?: AbortController
  guideQueue?: Promise<void>
  steer?: (message: RuntimeInputMessage, historyText: string) => Promise<void>
  powerCompletionRecorded?: boolean
  admissionPending?: boolean
  messageSent: boolean
  collaborationAck?: 'queued' | 'consumed'
  sendStarted?: boolean
  interruptBoundaryPending?: boolean
  waitingAfterEarlierResult?: boolean
  replacementAfterStop?: boolean
  expectedReplayUuid?: string
  scheduledTask?: ScheduledTaskMetadata
  expectedLocalCommand?: NonNullable<ReturnType<typeof parseSlashCommand>>
  cancelled?: boolean
}




const runtimeOverrides = new Map<string, RuntimeOverride>()
// A rejected optimistic choice must not silently send later prompts to the
// previous process. Keep the rejection until a valid selection or cleanup.
const rejectedRuntimeConfigs = new Map<string, string>()
const activeUserTurns = new SessionTurnOwnership<ActiveUserTurnState>()
const activeCliRuns = new Set<string>()
type ExecutingInput = { replyUuids: string[]; consumedTurnUuid?: string; explicitBatch?: boolean }
const executingInputUuids = new Map<string, ExecutingInput>()
const resultInputs = new WeakMap<object, { sessionId: string; input?: ExecutingInput }>()
type ImReplyReceipt = Extract<ServerMessage, { type: 'input_committed' }>
const imReplyReceipts = new Map<string, Map<string, { owner: string; message: ImReplyReceipt }>>()
const MAX_IM_REPLY_RECEIPTS_PER_SESSION = 256
/**
 * CLI runs that delivered their root foreground `result` and are now only
 * waiting on background tasks. print.ts keeps run() (session_state_changed:
 * running) alive in its waiting_for_agents loop until every background task
 * ends, so `idle` never arrives while a background shell still runs. Root
 * model output in the same run (a task-notification follow-up) clears the mark
 * until that follow-up's own root result.
 */
const cliRunsAwaitingBackgroundTasks = new Set<string>()
const pendingInterruptedTurnResults = new Map<string, number>()
const interruptedTurnResultMessages = new WeakMap<object, string>()
const scheduledTurnResults = new WeakMap<object, { sessionId: string; metadata: ScheduledTaskMetadata }>()
const sessionClearInProgress = new Set<string>()
const deferredRuntimeRestarts = new Map<string, RuntimeOverride>()
const cliRuntimeOverrides = new Map<string, ClaudeCodeRuntimeId>()
const deferredCliRuntimeRestarts = new Map<string, { runtimeId: ClaudeCodeRuntimeId; requester: SessionConnection }>()
const rejectedCliRuntimeConfigs = new Map<string, string>()
const ANTIGRAVITY_OPEN_FAILED = 'Antigravity could not open the selected session.'
const deferredPermissionModes = new Map<string, PermissionMode>()

export type SessionChatActivityState =
  | 'waiting'
  | 'failed'
  | 'review'
  | 'running'
  | 'idle'

/**
 * Pet/activity status deliberately reuses the authoritative WebSocket turn and
 * permission state above. Only failures and the legacy REST queue fallback
 * need their own memory; successful completion returns directly to idle.
 */
const terminalSessionChatStates = new Map<string, 'failed'>()
const legacyQueuedSessionChats = new Set<string>()
const interruptedSessionChats = new Set<string>()

function beginSessionChatActivity(sessionId: string): void {
  powerActivityClock.changed()
  mobileActivityClock.start(sessionId)
  terminalSessionChatStates.delete(sessionId)
  legacyQueuedSessionChats.delete(sessionId)
  interruptedSessionChats.delete(sessionId)
}

function failSessionChatActivity(sessionId: string): void {
  powerActivityClock.changed()
  mobileActivityClock.finish(sessionId)
  legacyQueuedSessionChats.delete(sessionId)
  interruptedSessionChats.delete(sessionId)
  terminalSessionChatStates.set(sessionId, 'failed')
}

function settleSessionChatActivity(sessionId: string, cliMsg: any): void {
  if (cliMsg?.type !== 'result' || isAgentRunMessageFrame(cliMsg)) return
  const turn = activeUserTurns.get(sessionId)
  const unsettled = turn ? !turn.powerCompletionRecorded : legacyQueuedSessionChats.has(sessionId)
  if (unsettled) {
    if (turn) turn.powerCompletionRecorded = true
    if (!turn?.cancelled && !interruptedSessionChats.has(sessionId) && cliMsg.is_error === false
      && (!cliMsg.subtype || cliMsg.subtype === 'success')) powerActivityClock.completed()
    else powerActivityClock.changed()
  }
  mobileActivityClock.finish(sessionId)

  legacyQueuedSessionChats.delete(sessionId)
  if (interruptedSessionChats.has(sessionId)) {
    terminalSessionChatStates.delete(sessionId)
    return
  }
  if (cliMsg.is_error) {
    terminalSessionChatStates.set(sessionId, 'failed')
    return
  }

  // A successful result is complete. Keeping the tab open does not imply that
  // the user has an outstanding review action.
  terminalSessionChatStates.delete(sessionId)
}







function trackCliBackgroundTaskLifecycle(
  sessionId: string,
  cliMsg: any,
): CliBackgroundTaskLifecycle | null {
  const rawTaskId = cliMsg?.type === 'system' && typeof cliMsg.task_id === 'string'
    ? cliMsg.task_id.trim()
    : ''
  if (rawTaskId && authoritativeStoppedTaskIds.get(sessionId)?.has(rawTaskId)) {
    // The lifecycle parser intentionally ignores progress and tool-activity
    // messages. Check the raw task id first so no late task-scoped event can
    // revive an Agent after its durable stopped bookend has been published.
    return {
      taskId: rawTaskId,
      running: false,
      status: 'stopped',
      suppressForward: true,
    }
  }

  const lifecycle = getCliBackgroundTaskLifecycle(cliMsg)
  if (!lifecycle) return null

  const existingNonAgentTask = activeNonAgentTasks.get(sessionId)?.get(lifecycle.taskId)
  if (existingNonAgentTask?.localStopConfirmed) {
    void emitAuthoritativeNonAgentStopped(sessionId, existingNonAgentTask)
    return { ...lifecycle, running: false, status: 'stopped', suppressForward: true }
  }

  const existingAgentTask = activeAgentTasks.get(sessionId)?.get(lifecycle.taskId)
  if (
    lifecycle.running &&
    existingAgentTask?.stopIntent &&
    existingAgentTask.localStopConfirmed
  ) {
    // Once the local task has acknowledged Stop, any queued start/progress
    // event is stale. Do not let it revive Activity or cancel idle cleanup
    // while strict archive/bookend finalization is being retried.
    return {
      ...lifecycle,
      running: false,
      status: 'stopped',
      suppressForward: true,
    }
  }

  if (lifecycle.running) {
    let taskIds = activeBackgroundTaskIds.get(sessionId)
    if (!taskIds) {
      taskIds = new Set()
      activeBackgroundTaskIds.set(sessionId, taskIds)
    }
    if (!taskIds.has(lifecycle.taskId)) powerActivityClock.changed()
    taskIds.add(lifecycle.taskId)
    if (isAgentTaskType(lifecycle.taskType)) {
      let sessionAgentTasks = activeAgentTasks.get(sessionId)
      if (!sessionAgentTasks) {
        sessionAgentTasks = new Map()
        activeAgentTasks.set(sessionId, sessionAgentTasks)
      }
      const existing = sessionAgentTasks.get(lifecycle.taskId)
      if (existing) {
        existing.toolUseId = lifecycle.toolUseId ?? existing.toolUseId
        if (lifecycle.remoteSessionId) existing.remoteSessionId = lifecycle.remoteSessionId
        if (lifecycle.description) existing.description = lifecycle.description
        if (lifecycle.ownerAgentId) existing.ownerAgentId = lifecycle.ownerAgentId
      } else {
        sessionAgentTasks.set(lifecycle.taskId, {
          taskId: lifecycle.taskId,
          taskType: lifecycle.taskType,
          toolUseId: lifecycle.toolUseId ?? lifecycle.taskId,
          ...(lifecycle.remoteSessionId
            ? { remoteSessionId: lifecycle.remoteSessionId }
            : {}),
          ...(lifecycle.description ? { description: lifecycle.description } : {}),
          ...(lifecycle.ownerAgentId ? { ownerAgentId: lifecycle.ownerAgentId } : {}),
          stopIntent: false,
          stopRequested: false,
          localStopConfirmed: false,
          bookendPending: false,
          finalizationRetryCount: 0,
        })
      }
    } else {
      let sessionNonAgentTasks = activeNonAgentTasks.get(sessionId)
      if (!sessionNonAgentTasks) {
        sessionNonAgentTasks = new Map()
        activeNonAgentTasks.set(sessionId, sessionNonAgentTasks)
      }
      const existing = sessionNonAgentTasks.get(lifecycle.taskId)
      if (existing) {
        existing.toolUseId = lifecycle.toolUseId ?? existing.toolUseId
        if (lifecycle.taskType) existing.taskType = lifecycle.taskType
        if (lifecycle.description) existing.description = lifecycle.description
        if (lifecycle.ownerAgentId) existing.ownerAgentId = lifecycle.ownerAgentId
      } else {
        sessionNonAgentTasks.set(lifecycle.taskId, {
          taskId: lifecycle.taskId,
          ...(lifecycle.taskType ? { taskType: lifecycle.taskType } : {}),
          toolUseId: lifecycle.toolUseId ?? lifecycle.taskId,
          ...(lifecycle.description ? { description: lifecycle.description } : {}),
          ...(lifecycle.ownerAgentId ? { ownerAgentId: lifecycle.ownerAgentId } : {}),
        })
      }
    }
    return lifecycle
  }

  const sessionAgentTasks = activeAgentTasks.get(sessionId)
  const agentTask = sessionAgentTasks?.get(lifecycle.taskId)
  if (agentTask?.stopIntent) {
    // A terminal event proves the local Agent process/poller has stopped. Turn
    // it into the same durable synthetic bookend used by the control response
    // so a renderer that disconnected during Stop can reconcile from history.
    // Remote Agents additionally remain gated on strict archive confirmation.
    agentTask.localStopConfirmed = true
    void emitAuthoritativeAgentStopped(sessionId, agentTask)
    return { ...lifecycle, suppressForward: true }
  }

  if (existingNonAgentTask?.stopRequested) {
    existingNonAgentTask.localStopConfirmed = true
    void emitAuthoritativeNonAgentStopped(sessionId, existingNonAgentTask)
    return { ...lifecycle, suppressForward: true }
  }
  if (activeBackgroundTaskIds.get(sessionId)?.has(lifecycle.taskId)) {
    if (lifecycle.status === 'completed') powerActivityClock.completed()
    else powerActivityClock.changed()
  }
  untrackCliBackgroundTask(sessionId, lifecycle.taskId)
  return lifecycle
}


function projectUserReplay(cliMsg: any): Extract<ServerMessage, { type: 'user_message_replay' }> | undefined {
  if (cliMsg.isSynthetic === true) return
  const text = extractReplayUserText(cliMsg)
  if (!text) return
  const type = 'user_message_replay' as const
  const identity = typeof cliMsg.uuid === 'string' ? { type, messageUuid: cliMsg.uuid } : { type }
  const scheduledTask = readScheduledTaskMetadata(cliMsg.scheduledTask)
  if (scheduledTask) return { ...identity, content: String(scheduledTaskDisplayText(text)), scheduledTask }
  if (isShutdownTeamPrompt(cliMsg.message?.content) || isTeamLeadNotice(cliMsg.message?.content)) return
  const envelope = parseSessionCollaborationEnvelope(text)
  if (envelope) return {
    ...identity, content: envelope.text,
    collaboration: { sourceSessionId: envelope.senderSessionId, messageId: envelope.messageId },
  }
  if (!cliMsg.isMeta) return { ...identity, ...splitSessionReferenceContext(text) }
}

function inputTurnUuids(cliMsg: any): string[] | undefined {
  if (cliMsg?.type === 'system' && cliMsg.subtype === 'input_turn_start' &&
      Array.isArray(cliMsg.message_uuids) && cliMsg.message_uuids.every((id: unknown) => typeof id === 'string')) {
    return cliMsg.message_uuids
  }
}

function getResultInput(sessionId: string, result: object): ExecutingInput | undefined {
  const recorded = resultInputs.get(result)
  if (recorded?.sessionId === sessionId) return recorded.input
  // Client forwarding and turn completion can run in either order on reconnect.
  const input = executingInputUuids.get(sessionId)
  resultInputs.set(result, { sessionId, input })
  return input
}

function isRuntimeExitResult(sessionId: string, cliMsg: any): boolean {
  // ConversationService removes the exited process before publishing its terminal result.
  return cliMsg?.type === 'result' && cliMsg.is_error === true && !conversationService.hasSession(sessionId)
}

function forgetRuntimeInput(sessionId: string): void {
  executingInputUuids.delete(sessionId)
  imReplyReceipts.delete(sessionId)
}

function belongsToEarlierInput(sessionId: string, turn: ActiveUserTurnState, cliMsg?: any): boolean {
  if (!turn.expectedReplayUuid || isRuntimeExitResult(sessionId, cliMsg)) return false
  const input = cliMsg?.type === 'result' ? getResultInput(sessionId, cliMsg) : executingInputUuids.get(sessionId)
  if (!input || input.consumedTurnUuid === turn.expectedReplayUuid ||
    input.replyUuids.includes(turn.expectedReplayUuid)) return false
  // A legacy guide can change the reply target without proving a queued control turn is separate.
  if (!input.explicitBatch && !turn.cancelled && (turn.collaborationAck || turn.scheduledTask)) return false
  return true
}

function trackInputBatch(sessionId: string, replyUuids: string[], explicitBatch = false): void {
  const previous = executingInputUuids.get(sessionId)
  if (previous?.replyUuids === replyUuids && (!explicitBatch || previous.explicitBatch)) return
  for (const id of previous?.replyUuids ?? []) {
    if (!replyUuids.includes(id)) retireImReplyReceipt(sessionId, id)
  }
  // A held result can still settle the active turn after an intervening batch.
  const uuid = activeUserTurns.get(sessionId)?.expectedReplayUuid
  const consumedTurnUuid = uuid && (previous?.consumedTurnUuid === uuid || previous?.replyUuids.includes(uuid))
    ? uuid : undefined
  executingInputUuids.set(sessionId, { replyUuids, consumedTurnUuid, explicitBatch: explicitBatch || previous?.explicitBatch })
}

function trackCliRunState(sessionId: string, cliMsg: any): 'running' | 'idle' | null {
  const uuids = inputTurnUuids(cliMsg)
  if (uuids || (cliMsg?.type === 'user' && cliMsg.isReplay === true)) {
    acknowledgeActiveTurnReplay(sessionId, cliMsg)
    if (uuids) {
      trackInputBatch(sessionId, uuids, true)
    } else if (!shouldSuppressCliOutputDuringStop(sessionId, cliMsg, null)) {
      const replay = projectUserReplay(cliMsg)
      const current = executingInputUuids.get(sessionId)
      if (replay && !current?.replyUuids.includes(replay.messageUuid ?? '')) {
        if (replay.messageUuid || current?.explicitBatch || current?.consumedTurnUuid) {
          trackInputBatch(sessionId, replay.messageUuid ? [replay.messageUuid] : [])
        } else {
          executingInputUuids.delete(sessionId)
          for (const id of current?.replyUuids ?? []) retireImReplyReceipt(sessionId, id)
        }
      }
    }
  } else if (cliMsg?.type === 'system' && cliMsg.subtype === 'session_message_receipt') {
    const turn = activeUserTurns.get(sessionId)
    if (turn?.expectedReplayUuid && matchesActiveTurnReplay(turn, cliMsg)) {
      // The CLI can consume an inbox prompt during a tool call in another batch.
      const uuid = turn.expectedReplayUuid
      const input = executingInputUuids.get(sessionId)
      if (input?.consumedTurnUuid !== uuid) {
        executingInputUuids.set(sessionId, { ...input, replyUuids: input?.replyUuids ?? [], consumedTurnUuid: uuid })
      }
    }
  } else if (cliMsg?.type === 'result') {
    const input = getResultInput(sessionId, cliMsg)
    if (input && executingInputUuids.get(sessionId) === input) {
      executingInputUuids.delete(sessionId)
      for (const id of input.replyUuids) retireImReplyReceipt(sessionId, id)
    }
  }
  if (cliMsg?.type === 'result' && legacyQueuedSessionChats.has(sessionId)) settleSessionChatActivity(sessionId, cliMsg)
  if (isRuntimeExitResult(sessionId, cliMsg)) {
    forgetRuntimeInput(sessionId)
    pendingInterruptedTurnResults.delete(sessionId)
    activeCliRuns.delete(sessionId)
    cliRunsAwaitingBackgroundTasks.delete(sessionId)
    return 'idle'
  }
  trackCliRunForegroundBoundary(sessionId, cliMsg)
  if (cliMsg?.type !== 'system' || cliMsg.subtype !== 'session_state_changed') {
    return null
  }
  if (cliMsg.state === 'running') {
    if (!activeCliRuns.has(sessionId)) powerActivityClock.changed()
    activeCliRuns.add(sessionId)
    resumeCliRunForeground(sessionId)
    return 'running'
  }
  if (cliMsg.state === 'idle') {
    executingInputUuids.delete(sessionId)
    if (activeCliRuns.has(sessionId)) powerActivityClock.changed()
    activeCliRuns.delete(sessionId)
    cliRunsAwaitingBackgroundTasks.delete(sessionId)
    return 'idle'
  }
  return null
}

/**
 * The root `result` leaves a still-running CLI waiting only on background
 * tasks. A new root model turn in that run (a task-notification follow-up
 * starts with system/init and streams root output) takes the mark back, along
 * with any background-only ceiling armed from it, until its own root result.
 */
function trackCliRunForegroundBoundary(sessionId: string, cliMsg: any): void {
  if (cliMsg?.type === 'result') {
    if (activeCliRuns.has(sessionId)) cliRunsAwaitingBackgroundTasks.add(sessionId)
    return
  }
  if (isRootModelActivity(cliMsg)) resumeCliRunForeground(sessionId)
}

function isRootModelActivity(cliMsg: any): boolean {
  if (cliMsg?.type === 'system') return cliMsg.subtype === 'init'
  return (cliMsg?.type === 'assistant' || cliMsg?.type === 'stream_event') &&
    cliParentToolUseId(cliMsg) === undefined
}

function resumeCliRunForeground(sessionId: string): void {
  if (!cliRunsAwaitingBackgroundTasks.delete(sessionId)) return
  clearBackgroundTaskDisconnectCeiling(sessionId)
}

/**
 * A replaced runtime's own `idle` can be lost: it is rejected with the retired
 * SDK token, or never sent while that CLI shuts down. Left `running`, the run
 * would count as active work forever, so neither the server nor a client that
 * releases a hidden session once its CLI is idle could ever let go (#1485).
 */
function endReplacedCliRun(sessionId: string): void {
  forgetRuntimeInput(sessionId)
  pendingInterruptedTurnResults.delete(sessionId)
  const turn = activeUserTurns.get(sessionId)
  if (turn?.messageSent) clearActiveUserTurn(sessionId, turn)
  cliRunsAwaitingBackgroundTasks.delete(sessionId)
  if (!activeCliRuns.delete(sessionId)) return
  sendToSession(sessionId, {
    type: 'system_notification',
    subtype: 'session_state_changed',
    data: { type: 'system', subtype: 'session_state_changed', state: 'idle' },
  })
}

function hasActiveCliRun(sessionId: string): boolean {
  return activeCliRuns.has(sessionId)
}

function hasActiveSessionWork(sessionId: string): boolean {
  return hasPendingOrActiveUserTurn(sessionId) ||
    hasActiveCliRun(sessionId) ||
    hasActiveBackgroundTasks(sessionId) ||
    // An idle lead still owns a working team; reaping it after the renderer
    // disconnects (sleep, reload) would strand every member mid-task.
    hasActiveTeamWorkForParent(sessionId)
}

/** Archiving changes visibility only; it must never hide work at admission or
 * require stopping a CLI, permission request, background task, or team. */
export function assertSessionCanArchive(sessionId: string): void {
  if (hasActiveSessionWork(sessionId) || getSessionChatActivityState(sessionId) === 'waiting' || legacyQueuedSessionChats.has(sessionId)) {
    throw new ApiError(409, 'Wait for this session to finish before archiving it', 'SESSION_ACTIVE')
  }
}

export function getSessionChatActivityState(sessionId: string): SessionChatActivityState {
  // An explicit stop wins over permission queues that the CLI has not emitted
  // cancellation events for yet. Otherwise the stopped pet would remain stuck
  // in waiting until that asynchronous cleanup arrived.
  if (interruptedSessionChats.has(sessionId)) return 'idle'
  if (
    (activeUserTurns.get(sessionId)?.runtimeHost ?? engineOutputs.get(sessionId)?.host)?.pendingApprovals(sessionId).length ||
    conversationService.getPendingPermissionRequests(sessionId).length > 0 ||
    computerUseApprovalService.getPendingRequests(sessionId).length > 0
  ) {
    return 'waiting'
  }
  if (
    activeUserTurns.has(sessionId) ||
    hasActiveCliRun(sessionId) ||
    hasActiveBackgroundTasks(sessionId)
  ) return 'running'
  return terminalSessionChatStates.get(sessionId)
    ?? (legacyQueuedSessionChats.has(sessionId) ? 'running' : 'idle')
}

export type LiveSessionActivity = {
  id: string
  activityState: Extract<SessionChatActivityState, 'running' | 'waiting'>
}

/** Power safety uses work ownership, never the visual Stop/failed projection. */
export function hasSessionPowerActivity(): boolean {
  if (conversationService.hasPendingTeamStops() || conversationService.hasPromptSuggestionPowerActivity()) return true
  const ids = new Set([
    ...conversationService.getActiveSessions(), ...activeUserTurns.keys(),
    ...activeCliRuns, ...legacyQueuedSessionChats, ...activeBackgroundTaskIds.keys(),
    ...computerUseApprovalService.getPendingSessionIds(),
    ...runtimeTransitionPromises.keys(), ...sessionStartupPromises.keys(), ...sessionClearInProgress,
  ])
  for (const id of ids) {
    if (activeUserTurns.has(id) || activeCliRuns.has(id) || legacyQueuedSessionChats.has(id)
      || runtimeTransitionPromises.has(id) || sessionStartupPromises.has(id) || sessionClearInProgress.has(id)
      || hasActiveBackgroundTasks(id)
      || conversationService.getPendingPermissionRequests(id).length > 0
      || computerUseApprovalService.getPendingRequests(id).length > 0) return true
  }
  return false
}

/**
 * Every session that is working or waiting on the user right now, in one
 * answer. The phone's session list has to sort sessions it never opened a
 * socket to, and asking each one would cost a request per row. Team workers
 * are left out by default: their requests already surface on the lead. The
 * power aggregate also counts team runtime work, including retry backoff.
 */
export function listLiveSessionActivity(options: { includeTeamWorkers?: boolean } = {}): LiveSessionActivity[] {
  const ids = new Set<string>([
    ...conversationService.getActiveSessions(),
    ...activeUserTurns.keys(),
    ...activeCliRuns,
    ...legacyQueuedSessionChats,
    // Independent workers can keep working after their lead CLI exits.
    ...(options.includeTeamWorkers ? listTeamPlanRuntimeParentIds() : []),
  ])
  const live: LiveSessionActivity[] = []
  for (const id of ids) {
    // Power management must see workers even when their lead's turn is idle.
    // The phone/pet projection still hides them by default.
    if (!options.includeTeamWorkers && conversationService.isTeamWorkerSession(id)) continue
    const activityState = getSessionChatActivityState(id)
    if (activityState === 'running' || activityState === 'waiting') {
      live.push({ id, activityState })
    } else if (options.includeTeamWorkers && hasActiveTeamWorkForParent(id)) {
      // TeamPlanRuntime starts workers outside this handler's turn observer.
      // Its own lifecycle also covers automatic continuation between turns.
      live.push({ id, activityState: 'running' })
    }
  }
  return live
}

export function listMobileSessionActivity() {
  const ids = new Set([
    ...conversationService.getActiveSessions(), ...activeUserTurns.keys(),
    ...activeCliRuns, ...legacyQueuedSessionChats, ...terminalSessionChatStates.keys(),
    ...activeAgentTasks.keys(), ...activeNonAgentTasks.keys(),
  ])
  return [...ids].filter(id => !conversationService.isTeamWorkerSession(id)).map(id => {
    const activityState = getSessionChatActivityState(id)
    const request = activityState === 'waiting' ? conversationService.getPendingPermissionRequests(id)[0] : undefined
    const pending = activityState === 'waiting'
      ? (activeUserTurns.get(id)?.runtimeHost ?? engineOutputs.get(id)?.host)?.pendingApprovals(id)[0] : undefined
    const computerUse = activityState === 'waiting' ? computerUseApprovalService.getPendingRequests(id)[0] : undefined
    const timing = getMobileActivityTiming(id)
    const questions = request?.toolName === 'AskUserQuestion' ? request.input.questions : undefined
    const firstQuestion = Array.isArray(questions) ? questions[0] : undefined
    const text = request?.toolName === 'Bash' ? request.input.command : firstQuestion && typeof firstQuestion === 'object' ? firstQuestion.question : undefined
    // Project only the visible decision text; never serialize arbitrary tool input.
    const preview = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
    return {
      id, activityState, ...timing,
      // Only a turn still in flight can stall; a finished turn kept "running" by a
      // background task has no further output to wait for.
      ...(timing ? { stalled: activityState === 'running' && timing.completedAt === undefined && Date.now() - timing.lastProgressAt >= 300000 } : {}),
      ...(request ? {
        requestId: request.requestId,
        toolName: request.toolName,
        preview: preview || (request.toolName === 'AskUserQuestion' ? '等待你回答问题' : request.toolName === 'ExitPlanMode' ? '计划等待确认' : '等待工具权限确认'),
        ...(request.autoAnswerDeadline !== undefined ? { autoAnswerDeadline: request.autoAnswerDeadline } : {}),
      } : pending ? {
        requestId: runtimeRequestId(pending.turnId, pending.event.request.requestId),
        toolName: pending.event.request.form ? 'AskUserQuestion' : pending.event.request.tool?.name ?? 'RuntimeTool',
        preview: (pending.event.request.form?.questions[0]?.question || pending.event.request.title).slice(0, 200),
      } : computerUse ? { requestId: computerUse.requestId, toolName: 'ComputerUse', preview: '等待电脑操作权限确认' } : {}),
    }
  })
}

/** Compatibility fallback for the legacy REST enqueue endpoint. */
export function markSessionChatQueued(sessionId: string): void {
  beginSessionChatActivity(sessionId)
  legacyQueuedSessionChats.add(sessionId)
}

/** Compatibility reset for the legacy REST stop endpoint. */
export function clearLegacySessionChatState(sessionId: string): void {
  legacyQueuedSessionChats.delete(sessionId)
  terminalSessionChatStates.delete(sessionId)
  interruptedSessionChats.delete(sessionId)
}
const validPermissionModes = new Set<PermissionMode>([
  'default',
  'acceptEdits',
  'plan',
  'bypassPermissions',
  'dontAsk',
  'auto',
])

function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && validPermissionModes.has(value as PermissionMode)
}

const runtimeTransitionPromises = new Map<string, Promise<void>>()
const sessionStartupPromises = new Map<string, Promise<void>>()
const runtimeOverrideVersions = new Map<string, number>()
const sessionStartupRuntimeVersions = new Map<string, number>()
const lastResolvedStartupWorkDirs = new Map<string, string>()
const prewarmPendingSessions = new Set<string>()
const prewarmedSessions = new Set<string>()
const prewarmIdleTimers = new Map<string, ReturnType<typeof setTimeout>>()
const DEFAULT_PREWARM_IDLE_TIMEOUT_MS = 5 * 60_000
const VALID_CLAUDE_EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

async function sendRepositoryStartupStatus(
  ws: SessionConnection,
  sessionId: string,
  reason: 'user_message' | 'prewarm_session',
): Promise<void> {
  if (reason !== 'user_message') return

  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
  const repository = launchInfo?.repository
  if (!repository) return

  if (shouldCreateWorktreeForSessionLaunch(launchInfo)) {
    sendMessage(ws, { type: 'status', state: 'thinking', verb: 'Creating worktree' })
  }
}

export function getSlashCommands(sessionId: string): SessionSlashCommand[] {
  const snapshot = getRuntimeSnapshot(sessionId)
  if (snapshot) return snapshot.commands ?? []
  return sessionSlashCommands.get(sessionId) || []
}

export function getRuntimeSnapshot(sessionId: string) {
  const host = activeUserTurns.get(sessionId)?.runtimeHost ?? activeSessions.get(sessionId)?.values().next().value?.data.runtimeHost
  return host?.hasSession(sessionId) ? host.getSession(sessionId).snapshot : undefined
}

function usageNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Generation timings the CLI reports on its `result` message.
 *
 * These used to be dropped here, which is why nothing downstream could say how fast tokens were
 * being produced. `decode_ms` is the one that matters: it spans only the time the model spent
 * emitting tokens, so `output_tokens / decode_ms` is a rate rather than a number diluted by
 * prefill and tool execution. All four are 0/absent together when the turn produced no timed
 * stream (non-streaming fallback, or a CLI too old to report them).
 */
function translateCliTiming(cliMsg: Record<string, unknown>): TurnTiming | undefined {
  const durationMs = usageNumber(cliMsg.duration_ms)
  const durationApiMs = usageNumber(cliMsg.duration_api_ms)
  const decodeMs = usageNumber(cliMsg.decode_ms)
  const ttftMs = usageNumber(cliMsg.ttft_ms)
  if (durationMs === 0 && durationApiMs === 0 && decodeMs === 0 && ttftMs === 0) {
    return undefined
  }
  return {
    duration_ms: durationMs,
    duration_api_ms: durationApiMs,
    ttft_ms: ttftMs,
    decode_ms: decodeMs,
  }
}

function translateCliUsage(usage: unknown): TokenUsage {
  const record = usage && typeof usage === 'object'
    ? usage as Record<string, unknown>
    : {}
  const cacheReadTokens = usageNumber(record.cache_read_input_tokens ?? record.cache_read_tokens)
  const cacheCreationTokens = usageNumber(record.cache_creation_input_tokens ?? record.cache_creation_tokens)

  return {
    input_tokens: usageNumber(record.input_tokens),
    output_tokens: usageNumber(record.output_tokens),
    ...(cacheReadTokens > 0 ? { cache_read_tokens: cacheReadTokens } : {}),
    ...(cacheCreationTokens > 0 ? { cache_creation_tokens: cacheCreationTokens } : {}),
  }
}

export type WebSocketData = {
  browserSessions?: BrowserSessions
  localTools?: AntigravityLocalTools
  runtimeHost?: RuntimeHost
  localRuntimeControl?: boolean
  /** Set by the paired-device listener after authentication. */
  remoteDeviceId?: string
  sessionId: string
  connectedAt: number
  /** `p2p` is the desktop WebRTC endpoint's relay link; index.ts routes it to the P2P broker. */
  channel: 'client' | 'sdk' | 'p2p'
  clientKind?: 'full' | 'pet'
  /** In-memory main-listener H5 grant; never inferred from query parameters. */
  h5Authorization?: string
  /** Only a machine-token authenticated local socket may take over an IM lease. */
  powerActivityLeaseAuthorized?: boolean
  /** Private receipt scope established at the machine-token authenticated upgrade. */
  replyOwner?: string
  sdkToken: string | null
  serverPort: number
  serverHost: string
  /** The client fetches tool-result images by reference (`?media=ref`). */
  mediaRefs?: boolean
  /** The client shows next-prompt suggestions in its composer (`?suggestions=1`). */
  promptSuggestions?: boolean
  /** The client opted into a resumable stream (see resumableStreams.ts). */
  resume?: import('./resumableStreams.js').ResumeRequest
  /** This socket's close must end its resumable stream (revoke, origin change, user disable). */
  terminal?: boolean
}

// Active WebSocket clients, grouped by session. Desktop, H5, and IM adapters can
// legitimately watch the same running session at the same time.
const activeSessions = new Map<string, Set<SessionConnection>>()
let activePetClient: SessionConnection | null = null

const clientOutputCallbacks = new Map<
  SessionConnection,
  {
    sessionId: string
    callback: (cliMsg: any) => void
  }
>()
const taskNotificationPersistence = new Map<string, Map<string, Promise<void>>>()
const sessionTranscriptEpochs = new Map<string, number>()

export const handleWebSocket = {
  // SDK user-message replay retains original images even when the provider
  // request uses uploaded file references. Ten 5 MiB images plus their envelope
  // exceed Bun's default 16 MiB frame limit and otherwise reconnect forever,
  // preventing the following result from reaching the renderer.
  maxPayloadLength: 64 * 1024 * 1024,
  open(ws: SessionConnection) {
    const { sessionId, channel, sdkToken } = ws.data

    if (channel === 'sdk') {
      if (!conversationService.authorizeSdkConnection(sessionId, sdkToken)) {
        console.warn(`[WS] Rejected SDK connection for session: ${sessionId}`)
        ws.close(SDK_SOCKET_REJECTED_CLOSE_CODE, 'Invalid SDK token')
        return
      }

      conversationService.attachSdkConnection(sessionId, ws)
      console.log(`[WS] SDK connected for session: ${sessionId}`)
      return
    }

    if (getSideChat(sessionId)?.purpose === 'theme' && !ws.data.localRuntimeControl) {
      ws.close(1008, 'Local theme editor required')
      return
    }
    if (ws.data.clientKind === 'pet') {
      const previousPetClient = activePetClient
      activePetClient = ws
      if (previousPetClient && previousPetClient !== ws) {
        previousPetClient.close(1000, 'Pet session switched')
      }
    }

    console.log(`[WS] Client connected for session: ${sessionId}`)

    // Cancel pending cleanup timer if client reconnects
    const pendingTimer = sessionCleanupTimers.get(sessionId)
    if (pendingTimer) {
      clearTimeout(pendingTimer)
      sessionCleanupTimers.delete(sessionId)
    }
    startupDeferredDisconnectCleanups.delete(sessionId)
    // Cancel any "let the running turn finish, then clean up" watcher too —
    // the session is observed again (issue #764).
    cancelSessionDisconnectWatcher(sessionId)
    clearBackgroundTaskDisconnectCeiling(sessionId)

    addActiveClient(sessionId, ws)
    if (prewarmPendingSessions.has(sessionId) || prewarmedSessions.has(sessionId)) {
      bindPrewarmMetadataCapture(sessionId)
    } else {
      bindClientSessionOutput(sessionId, ws)
    }

    const msg: ServerMessage = { type: 'connected', sessionId }
    sendMessage(ws, msg)
    // The persisted transcript is authoritative for a custom title, while the
    // SQLite session-list projection can still be catching up after startup.
    // Replay the title to the connected renderer so the page header, tab, and
    // sidebar do not wait for the background reconciliation watcher.
    void sessionService.getCustomTitle(sessionId).then((title) => {
      if (!title || !activeSessions.get(sessionId)?.has(ws)) return
      sendMessage(ws, { type: 'session_title_updated', sessionId, title })
    }).catch(() => {
      // A missing or temporarily unreadable transcript must not reject the
      // WebSocket connection; the normal session-list refresh remains a fallback.
    })
    syncPermissionRequests(ws)
    void syncCliRuntime(ws)
    replayAgentStopFailures(ws, sessionId)
    for (const task of activeNonAgentTasks.get(sessionId)?.values() ?? []) {
      if (task.localStopConfirmed) void emitAuthoritativeNonAgentStopped(sessionId, task)
    }
  },

  message(ws: SessionConnection, rawMessage: string | Buffer) {
    if (ws.data.channel === 'sdk') {
      const { sessionId, sdkToken } = ws.data
      if (!conversationService.authorizeSdkConnection(sessionId, sdkToken)) {
        console.warn(`[WS] Rejected stale SDK message for session: ${sessionId}`)
        ws.close(SDK_SOCKET_REJECTED_CLOSE_CODE, 'Stale SDK token')
        return
      }
      const payload = typeof rawMessage === 'string' ? rawMessage : rawMessage.toString()
      conversationService.handleSdkPayload(sessionId, payload, {
        canAcceptPermissionRequest: (message) =>
          canAcceptPermissionRequestDuringStop(sessionId, message),
      })
      return
    }

    // Raising the SDK receive budget must not raise the renderer input budget.
    // The public-access gateway applies its own smaller limit before this handler.
    if (Buffer.byteLength(rawMessage) > 16 * 1024 * 1024) {
      ws.close(1009, 'Client message exceeds 16 MiB')
      return
    }

    try {
      const message = JSON.parse(
        typeof rawMessage === 'string' ? rawMessage : rawMessage.toString()
      ) as ClientMessage

      if (message.type === 'user_message' && message.replyAnchor != null &&
          (typeof message.replyAnchor !== 'string' || !message.replyAnchor.length || message.replyAnchor.length > 256)) {
        delete message.replyAnchor
      }

      if (migrationMaintenance.isActive && message.type !== 'ping' && message.type !== 'sync_state') {
        if (message.type === 'user_message') releaseAcceptedPowerLease(ws, message.powerActivityLeaseId)
        if (
          (message.type === 'permission_response' || message.type === 'computer_use_permission_response') &&
          typeof message.requestId === 'string' && message.requestId.length > 0
        ) {
          sendApprovalError(ws, {
            type: 'error',
            message: 'Data migration is in progress',
            code: 'MIGRATION_IN_PROGRESS',
            requestId: message.requestId,
            permissionType: message.type === 'permission_response' ? 'tool' : 'computer_use',
            approvalOutcome: 'rejected',
          })
        } else if (message.type === 'user_message' && message.replyAnchor !== undefined) {
          sendMessage(ws, { type: 'error', code: 'MIGRATION_IN_PROGRESS', message: 'Data migration is in progress', replyAnchor: message.replyAnchor })
          const { sessionId } = ws.data
          if (!hasLiveUserTurnForClient(sessionId) && !executingInputUuids.has(sessionId)) {
            sendMessage(ws, { type: 'status', state: 'idle' })
          }
        } else {
          sendError(ws, 'Data migration is in progress', 'MIGRATION_IN_PROGRESS')
        }
        return
      }

      if (ws.data.clientKind === 'pet' && !isPetClientMessageAllowed(message)) {
        sendError(
          ws,
          `Message type ${(message as { type?: unknown }).type ?? 'unknown'} is not available to the pet window`,
          'PET_CAPABILITY_DENIED',
        )
        return
      }

      switch (message.type) {
        case 'user_message': {
          const { sessionId, runtimeHost } = ws.data
          const running = activeUserTurns.get(sessionId)
          const engine = engineOutputs.get(sessionId)
          if (message.guideId !== undefined || (runtimeHost?.hasSession(sessionId) &&
              (running || engine?.blocked || runtimeHost.pendingApprovals(sessionId).length) && message.content.trim() !== '/clear')) {
            releaseAcceptedPowerLease(ws, message.powerActivityLeaseId)
            void migrationMaintenance.track(handleRuntimeGuide(ws, message, running))
            break
          }
          const activeTurn: ActiveUserTurnState = { messageSent: false }
          const powerLeaseId = message.powerActivityLeaseId
          migrationMaintenance.track(handleUserMessage(ws, message, activeTurn)).catch((err) => {
            const sessionId = ws.data.sessionId
            void diagnosticsService.recordEvent({
              type: 'ws_user_message_failed',
              severity: 'error',
              sessionId,
              summary: err instanceof Error ? err.message : String(err),
              details: err,
            })
            console.error(`[WS] Unhandled error in handleUserMessage:`, err)
            // A queued/newer turn may have replaced this handler while an
            // earlier await was pending. Only the handler that still owns the
            // active-turn token may terminate the desktop state.
            if (
              activeUserTurns.get(sessionId) === activeTurn &&
              !activeTurn.cancelled
            ) {
              failSessionChatActivity(sessionId)
              releaseUserTurnWithoutResult(sessionId, activeTurn)
              emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'result', is_error: true, result: 'The request could not be started.' } })
              const titleState = sessionTitleState.get(sessionId)
              if (titleState) titleState.activeTurn = undefined
              sendMessage(ws, {
                type: 'error',
                message: err instanceof ApiError ? err.message : 'The request could not be started. Please retry.',
                code: err instanceof ApiError ? err.code : 'USER_TURN_FAILED',
                replyAnchor: message.replyAnchor,
                retryable: true,
              })
              sendMessage(ws, { type: 'status', state: 'idle' })
            }
          }).finally(() => releaseAcceptedPowerLease(ws, powerLeaseId))
          break
        }

        case 'permission_response':
          handlePermissionResponse(ws, message)
          break

        case 'ask_user_question_activity':
          conversationService.cancelAutoQuestionAnswer(ws.data.sessionId, message.requestId)
          break

        case 'computer_use_permission_response':
          handleComputerUsePermissionResponse(ws, message)
          break

        case 'set_permission_mode':
          void migrationMaintenance.track(handleSetPermissionMode(ws, message))
          break

        case 'set_runtime_config':
          void migrationMaintenance.track(handleSetRuntimeConfig(ws, message))
          break

        case 'set_cli_runtime':
          void migrationMaintenance.track(handleSetCliRuntime(ws, message))
          break

        case 'set_antigravity_config':
          void migrationMaintenance.track(handleAntigravityConfig(ws, message))
          break

        case 'open_antigravity':
          void migrationMaintenance.track(openAntigravitySession(ws, message))
          break

        case 'prewarm_session':
          void migrationMaintenance.track(handlePrewarmSession(ws))
          break

        case 'sync_state':
          syncPermissionRequests(ws)
          void syncCliRuntime(ws)
          sendMessage(ws, {
            type: 'session_state',
            turnState: hasLiveUserTurnForClient(ws.data.sessionId)
              ? 'running'
              : 'idle',
            activeBackgroundTaskIds: [
              ...(activeBackgroundTaskIds.get(ws.data.sessionId) ?? []),
            ],
          })
          break

        case 'stop_generation':
          handleStopGeneration(ws, { reapBackgroundTasks: true })
          break

        case 'stop_background_task':
          void migrationMaintenance.track(handleStopBackgroundTask(ws, message))
          break

        case 'ping':
          sendMessage(ws, { type: 'pong' })
          break

        default:
          sendError(ws, `Unknown message type: ${(message as any).type}`, 'UNKNOWN_TYPE')
      }
    } catch (error) {
      sendError(ws, `Invalid message format: ${error}`, 'PARSE_ERROR')
    }
  },

  close(ws: SessionConnection, code: number, reason: string) {
    const { sessionId, channel } = ws.data

    if (channel === 'sdk') {
      console.log(`[WS] SDK disconnected from session: ${sessionId} (${code}: ${reason})`)
      conversationService.detachSdkConnection(sessionId, ws)
      return
    }

    if (activePetClient === ws) activePetClient = null

    console.log(`[WS] Client disconnected from session: ${sessionId} (${code}: ${reason})`)
    if (!removeActiveClient(sessionId, ws)) {
      console.log(`[WS] Ignoring stale client disconnect for session: ${sessionId}`)
      return
    }
    removeClientOutputCallback(ws)

    if (hasActiveClients(sessionId)) {
      return
    }

    // No clients left. A foreground turn or background task that is still
    // running must finish (issue #764) — never kill it just because a renderer
    // closed. Defer cleanup until all active work completes, then apply the
    // idle grace period. Sessions that are already idle go straight to the timer.
    if (hasActiveSessionWork(sessionId)) {
      // If the CLI runtime is already gone but turn/task bookkeeping lingers,
      // no completion event will ever arrive to clear it. Publish terminal
      // bookends now so a later reconnect does not re-hydrate a ghost "Running".
      // A deliberate restart never reaches here: it stops the runtime without
      // emitting an error result, and startSession re-creates the session.
      if (!conversationService.hasSession(sessionId) && hasTrackedTaskRecords(sessionId)) {
        const knownExit = runtimeExitStoppedSessions.has(sessionId)
        runtimeExitStoppedSessions.add(sessionId)
        if (!knownExit) runtimeExitFailedSessions.add(sessionId)
        activeCliRuns.delete(sessionId)
        cliRunsAwaitingBackgroundTasks.delete(sessionId)
        const turn = activeUserTurns.get(sessionId)
        if (turn && !sessionStartupPromises.has(sessionId)) clearActiveUserTurn(sessionId, turn)
        void emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)
        void emitAuthoritativeStoppedForActiveAgents(sessionId)
        scheduleDisconnectCleanup(sessionId)
        return
      }
      // A turn blocked on permission cannot finish without user input. Keep the
      // completion watcher for early cleanup, but also enforce the existing
      // pending-permission maximum so an abandoned prompt cannot pin the CLI.
      if (conversationService.getPendingPermissionRequests(sessionId).length > 0 || ws.data.runtimeHost?.pendingApprovals(sessionId).length) {
        scheduleDisconnectCleanup(sessionId, ws.data.runtimeHost)
      }
      console.log(`[WS] Session ${sessionId} still running after disconnect; keeping CLI alive until active work finishes`)
      watchTurnCompletionForCleanup(sessionId)
      return
    }

    scheduleDisconnectCleanup(sessionId, ws.data.runtimeHost)
    watchTurnCompletionForCleanup(sessionId)
  },

  drain(ws: SessionConnection) {
    // Backpressure handling - called when the socket is ready to receive more data
  },
}

// ============================================================================
// Message handlers
// ============================================================================

function releaseAcceptedPowerLease(ws: SessionConnection, leaseId: unknown): void {
  if (ws.data.powerActivityLeaseAuthorized === true) releasePowerActivityLease(leaseId)
}

type RuntimeInputMessage = Extract<ClientMessage, { type: 'user_message' }>

function handleRuntimeGuide(ws: SessionConnection, message: RuntimeInputMessage, turn?: ActiveUserTurnState) {
  const { sessionId, runtimeHost: host, localRuntimeControl } = ws.data
  const guideId = typeof message.guideId === 'string' && /^[\w-]{1,128}$/.test(message.guideId) ? message.guideId : undefined
  function reject(code = 'RUNTIME_BUSY') {
    sendMessage(ws, { type: 'error', code, guideId, message: 'The active turn cannot take this guide.', replyAnchor: message.replyAnchor })
  }
  if (!host || !turn?.steer || turn.runtimeHost !== host || turn.cancelled || !turn.messageSent ||
      (!localRuntimeControl && turn.localController) || host.pendingApprovals(sessionId).length) {
    reject()
    return Promise.resolve()
  }
  const submit = async () => {
    if ((message.guideId !== undefined && !guideId) || typeof message.content !== 'string' ||
        message.ultracode || message.replyAnchor || getDesktopSlashCommand(message.content) ||
        (!localRuntimeControl && (message.sessionReferences?.length || message.attachments?.some(item => item.path)))) {
      return reject('RUNTIME_GUIDE_UNSUPPORTED')
    }
    if (turn.cancelled || activeUserTurns.get(sessionId) !== turn) return reject()
    const historyText = await resolveSessionReferenceContext(message.content, message.sessionReferences,
      id => sessionService.getSessionSummary(id).then(Boolean))
    if (!turn.steer || turn.cancelled || activeUserTurns.get(sessionId) !== turn) return reject()
    await turn.steer(message, historyText)
  }
  // Keep attachment preparation in submission order, even across two clients.
  turn.guideQueue = (turn.guideQueue ?? Promise.resolve()).then(submit).catch(() => reject())
  return turn.guideQueue
}

async function prepareRuntimeInput(
  sessionId: string, owner: RuntimeSession, message: RuntimeInputMessage, historyText: string,
  tools?: AntigravityLocalTools, signal?: AbortSignal,
) {
  const context = await (tools && signal && tools.prepareInput(sessionId, owner, message.content, message.sessionReferences, signal)
    || runtimeReferenceContext(message.content, message.sessionReferences,
      id => sessionService.getSessionHistoryPage(id, { limit: 24, mediaRefs: true, projectContext: false, signal }), { signal }))
  const prepared = message.attachments?.length
    ? await conversationService.prepareRuntimeAttachments(sessionId, message.attachments, owner.capabilities.prompt.image.state === 'native')
    : undefined
  const references = [...(prepared?.files ?? []), ...context.references]
  return {
    content: prepared?.history(historyText),
    prompt: {
      text: context.text,
      ...(prepared?.media.length && { attachments: prepared.media }),
      ...(references.length && { references }),
    },
  }
}

const engineOutputs = new Map<string, { host: RuntimeHost; owner: RuntimeSession; finished: Promise<void>; blocked: boolean }>()

async function publishRuntimeTitle(host: RuntimeHost, sessionId: string, owner: RuntimeSession, title?: string) {
  if (!title || isSideChatId(sessionId) || !isCurrentRuntime(host, sessionId, owner)) return
  if (await saveAiTitle(sessionId, title).catch(() => false) && isCurrentRuntime(host, sessionId, owner)) {
    sendToSession(sessionId, { type: 'session_title_updated', sessionId, title })
  }
}

export async function consumeEngineTurn(
  host: RuntimeHost, sessionId: string, owner: RuntimeSession, events: AsyncIterable<RuntimeEvent>,
) {
  if (!owner.accountFingerprint) {
    for await (const _event of events) { /* The host publishes events for unbound drivers. */ }
    return
  }
  let visible = false
  const completion = Promise.withResolvers<void>()
  const entry = { host, owner, finished: completion.promise, blocked: false }
  const openTools = new Set<string>()
  const current = () => engineOutputs.get(sessionId) === entry && isCurrentRuntime(host, sessionId, owner)
  const output = runtimeTurnOutput(sessionService, sessionId, owner, message => {
    if (!current()) return
    if (!visible) {
      visible = true
      beginSessionChatActivity(sessionId)
      sendToSession(sessionId, { type: 'status', state: 'thinking' })
    }
    sendToSession(sessionId, message)
  }, current)
  engineOutputs.set(sessionId, entry)
  try {
    for await (const event of events) {
      if (!current()) break
      if (event.kind === 'tool.started') openTools.add(event.toolCallId)
      if (event.kind === 'tool.completed') openTools.delete(event.toolCallId)
      entry.blocked = openTools.size > 0 || host.pendingApprovals(sessionId).length > 0
      output.consume(event)
    }
    if (!current()) return
    const { title, completed, reply, timing } = await output.finish(false)
    if (!current()) return
    await publishRuntimeTitle(host, sessionId, owner, title)
    if ((!visible && completed) || !current()) return
    const result = { type: 'result', is_error: !completed, result: reply }
    settleSessionChatActivity(sessionId, result)
    emitSessionTurnEvent({ type: 'output', sessionId, message: result })
    sendToSession(sessionId, completed
      ? { type: 'message_complete', usage: translateCliUsage(undefined), usageScope: 'unavailable', ...(timing ? { timing } : {}) }
      : output.error)
  } catch {
    if (visible && current()) sendToSession(sessionId, runtimeIncomplete)
  } finally {
    if (engineOutputs.get(sessionId) === entry) {
      engineOutputs.delete(sessionId)
      if (!activeUserTurns.has(sessionId)) flushAntigravityConfig(host, sessionId, owner)
      if (visible && isCurrentRuntime(host, sessionId, owner) && !activeUserTurns.get(sessionId)?.messageSent) {
        sendToSession(sessionId, { type: 'status', state: 'idle' })
      }
      scheduleDisconnectedSessionCleanupIfIdle(sessionId, host)
    }
    completion.resolve()
  }
}

async function runBoundRuntimeTurn(
  host: RuntimeHost,
  sessionId: string,
  turn: ActiveUserTurnState,
  message: Extract<ClientMessage, { type: 'user_message' }>,
  historyText: string,
  workDir: string,
  { browserSessions: browsers, localTools }: WebSocketData,
) {
  const owner = host.getSession(sessionId)
  turn.runtimeHost = host
  cancelRuntimeSuggestion(host, sessionId)
  const uuid = turn.expectedReplayUuid!
  const ownsTurn = () => activeUserTurns.get(sessionId) === turn
  const current = () => ownsTurn() && !turn.cancelled
  const canSubmit = () => current() && isCurrentRuntime(host, sessionId, owner)
  const background = engineOutputs.get(sessionId)
  if (background?.owner === owner) {
    if (host.pendingApprovals(sessionId).length) throw ApiError.conflict('Resolve the active request first')
    await background.finished
    if (!canSubmit()) return
  }
  const controller = localTools ? new AbortController() : undefined
  turn.localController = controller
  const { prompt, content } = await prepareRuntimeInput(sessionId, owner, message, historyText, localTools, controller?.signal)
  if (!current()) return
  if (!isCurrentRuntime(host, sessionId, owner)) throw ApiError.conflict('Runtime changed during input preparation')
  const history = !isSideChatId(sessionId) && sessionService.shouldPersistSession()
    ? await startRuntimeFileHistory(sessionId, workDir, uuid) : undefined
  const binding = (await sessionService.getSessionLaunchInfo(sessionId))?.executionBinding
  const isAgyCompact = binding?.engineId === 'antigravity' && /^\/compact(?:\s+|$)/i.test(message.content.trim())
  let keepFiles = false
  // A crashed process may leave confirmed tool starts without terminal frames.
  let exitedInstallation: string | undefined
  const unsubscribe = host.onConnectionExit(({ installationId }) => {
    if (!host.hasSession(sessionId)) exitedInstallation ??= installationId
  })
  const canWrite = () => ownsTurn() && (isCurrentRuntime(host, sessionId, owner) ||
    Boolean(exitedInstallation && !host.hasSession(sessionId)))
  const output = runtimeTurnOutput(sessionService, sessionId, owner,
    frame => sendToSession(sessionId, frame), canWrite, uuid)
  let completed = false
  let reply = ''
  try {
    if (!canSubmit()) return
    const inherited = isAgyCompact ? undefined : await sessionService.appendRuntimeMessage(sessionId, owner, {
      text: historyText, uuid, content,
    }, canSubmit)
    if (!canSubmit()) return
    const browserTurn = browsers?.begin(sessionId, owner, uuid)
    const localTurn = controller && localTools?.begin(sessionId, owner, uuid, controller.signal, message.sessionReferences)
    try {
      const events = host.send(sessionId, {
        ...prompt,
        text: inherited ? withRuntimeHistory(prompt.text, inherited, isSideChatId(sessionId)) : prompt.text,
        ...(history && { beforeTool: history.beforeTool }),
        ...(localTurn && { resolveLocalTool: localTurn.resolveTool }),
      })
      localTurn?.activate()
      const guides = new Map<string, { message: RuntimeInputMessage; content: string | Record<string, unknown>[] }>()
      turn.steer = async (guide, text) => {
        if (!canSubmit() || !turn.steer || host.pendingApprovals(sessionId).length) throw ApiError.conflict('Runtime is busy')
        const input = await prepareRuntimeInput(sessionId, owner, guide, text, localTools, controller?.signal)
        if (!canSubmit() || !turn.steer) throw ApiError.conflict('Runtime changed')
        const id = crypto.randomUUID()
        host.steer(sessionId, input.prompt, id)
        guides.set(id, { message: guide, content: input.content ?? text })
      }
      turn.messageSent = true
      emitSessionTurnEvent({ type: 'input-committed', sessionId })
      if (!isAgyCompact) {
        sendToSession(sessionId, {
          type: 'user_message_replay', content: message.content, messageUuid: uuid,
          ...(message.sessionReferences?.length && { sessionReferences: message.sessionReferences }),
        })
      }
      for await (const event of events) {
        if (!ownsTurn()) break
        if (event.kind === 'input.steered') {
          const guide = guides.get(event.messageUuid)
          if (!guide) continue
          guides.delete(event.messageUuid)
          localTurn?.replaceReferences(guide.message.sessionReferences)
          output.guide(event.messageUuid, guide.content)
          emitSessionTurnEvent({ type: 'input-committed', sessionId })
          const { content, guideId, sessionReferences } = guide.message
          sendToSession(sessionId, { type: 'user_message_replay', messageUuid: event.messageUuid, content, guideId, sessionReferences })
          continue
        }
        if (turn.cancelled && !(event.kind === 'tool.completed' && event.incomplete)) continue
        output.consume(event)
      }
    } finally {
      turn.steer = undefined
      browserTurn?.dispose()
      controller?.abort()
      await localTurn?.dispose()
    }
    if (!canWrite() || (turn.cancelled && !sessionStopRequested.has(sessionId))) return
    if (!host.hasSession(sessionId)) {
      if (!current() || !exitedInstallation || !output.hadTools) return
      const binding = (await sessionService.getSessionLaunchInfo(sessionId))?.executionBinding
      if (!current() || host.hasSession(sessionId) || binding?.installationId !== exitedInstallation ||
          binding.nativeSessionId !== owner.nativeSessionId || binding.accountFingerprint !== owner.accountFingerprint) return
    }
    const snapshot = output.hasFileOperations ? await history?.finish() : undefined
    const saved = await output.finish(Boolean(turn.cancelled), isAgyCompact ? undefined : snapshot)
    keepFiles = Boolean(saved.saved && snapshot)
    if (current()) await publishRuntimeTitle(host, sessionId, owner, saved.title)
    completed = saved.completed
    reply = saved.reply
  } catch {
    // The prompt may already have been consumed. Never reroute or suggest automatic retry.
    completed = false
  } finally {
    await output.drain()
    unsubscribe()
    if (!keepFiles) await history?.dispose().catch(() => {})
    if (current()) {
      const result = { type: 'result', is_error: !completed, result: reply }
      settleSessionChatActivity(sessionId, result)
      emitSessionTurnEvent({ type: 'output', sessionId, message: result })
      if (completed) sendToSession(sessionId, {
        type: 'message_complete', usage: translateCliUsage(undefined), usageScope: 'unavailable',
        ...(output.timing ? { timing: output.timing } : {}),
      })
      else sendToSession(sessionId, output.error)
    }
    const notifyIdle = ownsTurn() && (!turn.cancelled || sessionStopRequested.has(sessionId))
    releaseUserTurnWithoutResult(sessionId, turn)
    if (notifyIdle) sendToSession(sessionId, { type: 'status', state: 'idle' })
    if (notifyIdle && completed && !turn.cancelled && !isSideChatId(sessionId)) {
      void suggestAfterRuntimeTurn(host, sessionId, owner).catch(() => {})
    }
  }
}

async function handleUserMessage(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'user_message' }>,
  activeTurn: ActiveUserTurnState,
  delivery?: { messageId: string; sourceSessionId?: string; scheduledTask?: ScheduledTaskMetadata; canSend?: () => boolean; beforeSend?: () => Promise<boolean>; signal?: AbortSignal },
) {
  const persistTitleSource = sessionService.shouldPersistSession()
  const { sessionId } = ws.data
  const collaboration = delivery && !delivery.scheduledTask

  const desktopSlashCommand = delivery ? null : getDesktopSlashCommand(message.content)
  if (desktopSlashCommand?.commandName === 'clear' && desktopSlashCommand.args.trim()) {
    sendMessage(ws, {
      type: 'error', replyAnchor: message.replyAnchor,
      message: 'The /clear command does not accept arguments.',
      code: 'INVALID_SLASH_COMMAND_ARGS',
    })
    sendMessage(ws, { type: 'status', state: 'idle' })
    return
  }

  if (desktopSlashCommand?.commandName === 'clear') {
    await handleDesktopClearCommand(ws, message.replyAnchor)
    return
  }

  // Keep a stopped-turn fence until the replacement replay proves that later
  // output belongs to this turn, while allowing validated input to start its
  // own activity lifecycle.
  beginSessionChatActivity(sessionId)
  clearPrewarmState(sessionId)

  // Send thinking status
  sendMessage(ws, { type: 'status', state: 'thinking', verb: 'Thinking' })

  activeTurn.expectedReplayUuid ??= crypto.randomUUID()
  activeTurn.expectedLocalCommand = desktopSlashCommand ?? undefined
  activeTurn.replacementAfterStop =
    sessionStopRequested.has(sessionId) || agentStopRequestedSessions.has(sessionId)
  activeTurn.admissionPending = !collaboration
  activeUserTurns.set(sessionId, activeTurn)
  releaseAcceptedPowerLease(ws, message.powerActivityLeaseId)
  nonAgentStopRequestedSessions.delete(sessionId)
  clearBackgroundTaskDisconnectCeiling(sessionId)

  const content = await resolveSessionReferenceContext(message.content, message.sessionReferences,
    async id => Boolean(await sessionService.getSessionSummary(id)))
  if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
  let admission: Awaited<ReturnType<typeof admitSessionUserTurn>> | undefined
  if (!collaboration) {
    try {
      admission = await admitSessionUserTurn(sessionId, () =>
        activeUserTurns.get(sessionId) === activeTurn && !activeTurn.cancelled)
    } catch (error) {
      if (activeUserTurns.get(sessionId) === activeTurn && !activeTurn.cancelled) {
        releaseUserTurnWithoutResult(sessionId, activeTurn)
        sendMessage(ws, {
          type: 'error', replyAnchor: message.replyAnchor,
          message: error instanceof Error ? error.message : 'The request could not be started. Please retry.',
          code: error instanceof ApiError ? error.code : 'USER_TURN_FAILED',
          retryable: true,
        })
        sendMessage(ws, { type: 'status', state: 'idle' })
      }
      return
    }
  }
  try {
    if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
    activeTurn.admissionPending = false
    if (!delivery) emitSessionTurnEvent({ type: 'user-input', sessionId })

    const initialRuntimeTransition = await waitForRuntimeTransitionBeforeUserTurn(ws, sessionId, message.replyAnchor)
    if (
      !initialRuntimeTransition.ok ||
      activeUserTurns.get(sessionId) !== activeTurn ||
      activeTurn.cancelled
    ) {
      releaseUserTurnWithoutResult(sessionId, activeTurn)
      return
    }
    if (initialRuntimeTransition.waited) {
      sendMessage(ws, { type: 'status', state: 'thinking', verb: 'Thinking' })
    }

    if (delivery) {
      await getCliDeliveryLaunch(sessionId)
      if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
      if (delivery.scheduledTask) emitSessionTurnEvent({ type: 'user-input', sessionId })
    }
    const host = ws.data.runtimeHost
    if (host?.hasSession(sessionId)) {
      const binding = (await sessionService.getSessionLaunchInfo(sessionId))?.executionBinding
      const isAgyCompact = binding?.engineId === 'antigravity' && desktopSlashCommand?.commandName === 'compact' &&
        /^\/compact(?:\s+|$)/i.test(message.content.trim())
      const commandAllowed = isAgyCompact || !desktopSlashCommand ||
        host.getSession(sessionId).snapshot?.commands?.some(command => command.name === desktopSlashCommand.commandName)
      if (delivery || !commandAllowed || message.ultracode) {
        throw ApiError.conflict('The bound runtime does not support this operation')
      }
      if (!ws.data.localRuntimeControl && (message.sessionReferences?.length || message.attachments?.some(item => item.path))) {
        throw ApiError.conflict('Local file and session references require the desktop host')
      }
      const workDir = await sessionService.getSessionWorkDir(sessionId)
      if (!workDir) throw ApiError.conflict('Runtime workspace is unavailable')
      await withRuntimeCheckout(workDir, async () => {
        if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
        await runBoundRuntimeTurn(host, sessionId, activeTurn, message, content, workDir, ws.data)
      })
      return
    }

    // Track and emit the first placeholder title before CLI startup/streaming.
    let titleState = sessionTitleState.get(sessionId)
    if (!titleState) {
      const { hasCustomTitle, hasExistingTranscript } = await readTitleStateMetadata(sessionId)
      if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
      titleState = {
        userMessageCount: 0,
        hasCustomTitle,
        hasExistingTranscript,
        persistTitleSource,
        firstUserMessage: '',
        completedTurns: [],
        startedGenerationKeys: new Set<string>(),
        generationSeq: 0,
      }
      sessionTitleState.set(sessionId, titleState)
    }
    const titleInput = delivery?.scheduledTask ? '' : getTitleInputForUserMessage(message.content, desktopSlashCommand)
    let titleTurnNumber: number | null = null
    if (titleInput) {
      titleState.persistTitleSource &&= persistTitleSource
      titleState.userMessageCount++
      titleTurnNumber = titleState.userMessageCount
      titleState.activeTurn = {
        count: titleTurnNumber,
        userText: titleInput,
        assistantText: '',
      }
      if (titleState.userMessageCount === 1) {
        titleState.firstUserMessage = titleInput
      }
      // Finish the local title write before startup scans and replaces the
      // empty transcript. Concurrent metadata I/O can invalidate those reads.
      await triggerTitleGeneration(ws, sessionId, 'user-message')
    }

    if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return

    // 启动 CLI 子进程（如果还没有）
    try {
      await ensureCliSessionStarted(ws, sessionId, 'user_message')
    } catch (err) {
      if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
      const errMsg = err instanceof Error ? err.message : String(err)
      const code =
        err instanceof ConversationStartupError ? err.code : 'CLI_START_FAILED'
      console.error(`[WS] CLI start failed for ${sessionId}: ${errMsg}`)
      const diagnosticMessage = await buildSessionStartupDiagnosticMessage(sessionId, errMsg)
      if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
      sendMessage(ws, {
        type: 'error', replyAnchor: message.replyAnchor,
        message: diagnosticMessage,
        code,
        retryable:
          err instanceof ConversationStartupError ? err.retryable : false,
      })
      sendMessage(ws, { type: 'status', state: 'idle' })
      failSessionChatActivity(sessionId)
      releaseUserTurnWithoutResult(sessionId, activeTurn)
      if (!collaboration) emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'result', is_error: true, result: diagnosticMessage } })
      return
    }

    if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) {
      stopRuntimeStartedByCancelledAdmission(sessionId, activeTurn)
      return
    }

    const startupRuntimeTransition = await waitForRuntimeTransitionBeforeUserTurn(ws, sessionId, message.replyAnchor)
    if (
      startupRuntimeTransition.ok &&
      activeUserTurns.get(sessionId) === activeTurn &&
      !activeTurn.cancelled
    ) {
      if (startupRuntimeTransition.waited) {
        sendMessage(ws, { type: 'status', state: 'thinking', verb: 'Thinking' })
      }
    } else {
      releaseUserTurnWithoutResult(sessionId, activeTurn)
      return
    }

    const oneTurnUltracode = message.ultracode === true && !delivery && message.replyAnchor === undefined && !desktopSlashCommand
    if (oneTurnUltracode) {
      const runtime = conversationService.getSessionRuntimeSelection(sessionId)
      if (!ws.data.localRuntimeControl || runtime?.providerId !== null || !supportsClaudeXHigh(runtime.modelId) ||
          conversationService.getSessionCliRuntimeId(sessionId) === 'installed') {
        throw ApiError.badRequest('One-turn Ultracode requires the bundled desktop runtime and an xhigh-capable Claude model.')
      }
    }
    bindSessionTurnObserver(sessionId)

    // Register the callback before sending the turn so startup errors are not lost.
    // Keep output muted until the current user turn is enqueued to avoid forwarding
    // any pre-turn SDK chatter as fresh chat history.
    let userMessageSent = false
    const shouldForwardCurrentTurnLocalCommand =
      createCurrentTurnLocalCommandForwarder(desktopSlashCommand)
    const removeTitleOutputCallback = titleTurnNumber === null
      ? null
      : bindTitleSessionOutput(ws, sessionId, activeTurn, () => userMessageSent)

    bindAllClientSessionOutputs(sessionId, {
      shouldForward: (cliMsg) => {
        if (
          userMessageSent ||
          belongsToEarlierInput(sessionId, activeTurn, cliMsg) ||
          (cliMsg.type === 'result' && cliMsg.is_error) ||
          isAgentRunMessageFrame(cliMsg)
        ) {
          return true
        }
        return shouldForwardCurrentTurnLocalCommand(cliMsg)
      },
    })
    const removeActiveTurnOutputCallback = bindActiveUserTurnCompletion(ws, sessionId, activeTurn)

    // The renderer may have left while the CLI was still starting, before this
    // turn could flip messageSent=true. The disconnect handler cannot attach an
    // effective output watcher until the ConversationService session exists, so
    // refresh it here, immediately before sending the turn, to observe a
    // permission request that arrives after the disconnect.
    refreshDisconnectedTurnCleanupWatcher(sessionId)

    activeTurn.sendStarted = true
    const sent = delivery
      ? await (async () => {
          if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return false
          const request = delivery.scheduledTask
            ? { subtype: 'enqueue_scheduled_task', message_id: delivery.messageId, text: content, scheduled_task: delivery.scheduledTask, start_if_idle: true }
            : { subtype: 'enqueue_session_message', message_id: delivery.messageId, sender_session_id: delivery.sourceSessionId, text: content, start_if_idle: true }
          const result = await conversationService.requestControl(sessionId, request, 10_000, delivery.signal,
            () => activeUserTurns.get(sessionId) === activeTurn && !activeTurn.cancelled && (delivery.canSend?.() ?? true), delivery.beforeSend)
          if (result.status !== 'queued' && result.status !== 'consumed') return false
          activeTurn.collaborationAck = result.status
          activeTurn.messageSent = true
          if (result.status === 'consumed') {
            clearActiveUserTurn(sessionId, activeTurn)
            removeActiveTurnOutputCallback()
          }
          return true
        })()
      : await conversationService.sendMessage(
      sessionId,
      content,
      message.attachments,
      {
        canSend: () =>
          activeUserTurns.get(sessionId) === activeTurn && !activeTurn.cancelled,
        messageUuid: activeTurn.expectedReplayUuid,
        ...(ws.data.browserSessions && !desktopSlashCommand && message.replyAnchor === undefined
          ? { browserSessions: ws.data.browserSessions } : {}),
        ...(oneTurnUltracode ? { ultracode: true } : {}),
        onCommitted: () => {
          userMessageSent = true
          activeTurn.messageSent = true
          if (message.replyAnchor !== undefined) {
            commitImReply(ws, { type: 'input_committed', messageUuid: activeTurn.expectedReplayUuid!, replyAnchor: message.replyAnchor })
          }
        },
      },
    )
    if (delivery && sent && activeTurn.messageSent && !activeUserTurns.has(sessionId)) return
    if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) {
      // Once onCommitted has run the SDK owns this turn and will still emit its
      // terminal result. Keep the completion callback long enough to consume
      // that boundary; only an admission revoked before the socket write is safe
      // to detach immediately.
      if (!activeTurn.messageSent) removeActiveTurnOutputCallback()
      removeTitleOutputCallback?.()
      discardActiveTitleTurn(sessionId, titleTurnNumber)
      if (!activeTurn.messageSent) {
        stopRuntimeStartedByCancelledAdmission(sessionId, activeTurn)
      }
      return
    }
    if (!sent) {
      removeActiveTurnOutputCallback()
      releaseUserTurnWithoutResult(sessionId, activeTurn)
      removeTitleOutputCallback?.()
      discardActiveTitleTurn(sessionId, titleTurnNumber)
      sendMessage(ws, {
        type: 'error', replyAnchor: message.replyAnchor,
        message: 'CLI process is not running. The session may have ended or the process crashed.',
        code: 'CLI_NOT_RUNNING',
      })
      sendMessage(ws, { type: 'status', state: 'idle' })
      failSessionChatActivity(sessionId)
      if (!collaboration) emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'result', is_error: true, result: 'CLI process is not running.' } })
      return
    }

    userMessageSent = true
    activeTurn.messageSent = true
    if (!collaboration) emitSessionTurnEvent({ type: 'input-committed', sessionId })
    // After the user's own words, so the lead weighs them first.
    if (!delivery) {
      void noteLeadUserMessage(sessionId).catch(error =>
        console.error('[WS] cannot tell the lead about its stopped team members', error),
      )
    }
  } finally {
    if (!activeTurn.messageSent) await admission?.release()
  }
}

/** Shared turn admission for desktop input and independent background sessions. */
export async function submitSessionTurn(
  sessionId: string,
  content: string,
  options: { serverHost: string; serverPort: number; messageId: string; sourceSessionId: string; canSend?: () => boolean; beforeSend?: () => Promise<boolean> },
): Promise<{ status: 'queued' | 'consumed' }> {
  if (options.canSend && !options.canSend()) throw new Error('Session delivery was cancelled')
  if (hasPendingOrActiveUserTurn(sessionId)) throw new Error('Session already has an active turn')
  let failure: string | undefined
  const connection = sessionTurnConnection(sessionId, options, message => {
    if (message.type === 'error') failure = message.message
  })
  const turn: ActiveUserTurnState = { messageSent: false, expectedReplayUuid: sessionMessageUuid(options.messageId) }
  try {
    await handleUserMessage(connection, { type: 'user_message', content }, turn, options)
  } catch (error) {
    if (activeUserTurns.get(sessionId) === turn) {
      releaseUserTurnWithoutResult(sessionId, turn)
      failSessionChatActivity(sessionId)
    }
    throw error
  }
  if (!turn.messageSent) throw new Error(failure ?? 'Session turn was cancelled before delivery')
  if (!turn.collaborationAck) throw new Error('CLI did not acknowledge the session message')
  return { status: turn.collaborationAck }
}

/** Host-only scheduled input uses normal admission and its own provenance. */
export async function submitScheduledTaskTurn(
  sessionId: string,
  content: string,
  options: { serverHost: string; serverPort: number; messageId: string; scheduledTask: ScheduledTaskMetadata; canSend?: () => boolean; beforeSend?: () => Promise<boolean>; signal?: AbortSignal },
): Promise<{ status: 'queued' | 'consumed' }> {
  if (options.signal?.aborted || (options.canSend && !options.canSend())) throw new Error('Scheduled delivery was cancelled')
  if (getSessionTurnState(sessionId) !== 'idle') throw new Error('Session already has an active turn')
  let failure: string | undefined
  const connection = sessionTurnConnection(sessionId, options, message => {
    if (message.type === 'error') failure = message.message
  })
  const turn: ActiveUserTurnState = { messageSent: false, expectedReplayUuid: sessionMessageUuid(options.messageId), scheduledTask: options.scheduledTask }
  try {
    await handleUserMessage(connection, { type: 'user_message', content }, turn, options)
  } catch (error) {
    if (activeUserTurns.get(sessionId) === turn) {
      releaseUserTurnWithoutResult(sessionId, turn)
      failSessionChatActivity(sessionId)
    }
    throw error
  }
  if (!turn.messageSent || !turn.collaborationAck) throw new Error(failure ?? 'CLI did not acknowledge the scheduled task')
  return { status: turn.collaborationAck }
}

function sessionTurnConnection(
  sessionId: string,
  endpoint: { serverHost: string; serverPort: number },
  observe?: (message: ServerMessage) => void,
): SessionConnection {
  return {
    data: { sessionId, connectedAt: Date.now(), channel: 'client', sdkToken: null, ...endpoint },
    send(data) {
      const message = JSON.parse(String(data)) as ServerMessage
      observe?.(message)
      sendToSession(sessionId, message)
      return 1
    },
    close() {},
  }
}

export function stopSessionTurn(sessionId: string): void {
  handleStopGeneration(sessionTurnConnection(sessionId, { serverHost: '127.0.0.1', serverPort: 0 }))
}

/** Cancel only the scheduled delivery that still owns this session's turn. */
export function stopScheduledTaskTurn(sessionId: string, messageId: string): void {
  if (activeUserTurns.get(sessionId)?.expectedReplayUuid !== sessionMessageUuid(messageId)) return
  stopSessionTurn(sessionId)
}

// Background connections carry no RuntimeHost. Check the durable binding before
// using any live CLI, provider override or global default for delivery.
async function getCliDeliveryLaunch(sessionId: string) {
  const saved = await sessionService.getSessionLaunchInfo(sessionId)
  const binding = saved?.executionBinding
  if (binding && binding.driverId !== 'legacy-echoflow-runtime') {
    throw new ApiError(409, `The ${binding.engineId} runtime does not support CLI delivery receipts.`, 'SESSION_ENGINE_UNAVAILABLE')
  }
  return saved
}

/** Read the applied process snapshot; never substitute the global provider for a stale explicit choice. */
export async function getCollaborationRuntime(sessionId: string): Promise<SessionRuntimeSelection> {
  const saved = await getCliDeliveryLaunch(sessionId)
  strictCollaborationRuntimeSessions.add(sessionId)
  const live = conversationService.getSessionRuntimeSelection(sessionId)
  if (live) return resolveSessionRuntime({}, live)
  const selected = runtimeOverrides.get(sessionId)
  if (selected && !deferredRuntimeRestarts.has(sessionId)) return resolveSessionRuntime({}, {
    providerId: selected.providerId, modelId: selected.modelId,
    ...(selected.effort ? { effortLevel: selected.effort } : {}),
    ...(selected.openAIFastMode !== undefined ? { openAIFastMode: selected.openAIFastMode } : {}),
  })
  if (saved?.runtimeModelId) return resolveSessionRuntime({}, {
    providerId: saved.runtimeProviderId ?? null, modelId: saved.runtimeModelId,
    ...(saved.effortLevel ? { effortLevel: saved.effortLevel } : {}),
    ...(saved.openAIFastMode !== undefined ? { openAIFastMode: saved.openAIFastMode } : {}),
  })
  const { activeId } = await providerService.listProviders()
  return resolveSessionRuntime({ providerId: activeId }, { providerId: activeId, modelId: 'default' })
}

/** Programmatic user Stop: revoke admissions and wait for process shutdown, not a UI idle frame. */
export async function stopCollaborationRuntime(sessionId: string): Promise<void> {
  await enqueueRuntimeTransition(sessionId, async () => {
    const pendingStartup = sessionStartupPromises.get(sessionId)
    handleStopGeneration(sessionTurnConnection(sessionId, { serverHost: '127.0.0.1', serverPort: 0 }), { reapBackgroundTasks: true })
    await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
    if (pendingStartup) {
      await pendingStartup.catch(() => undefined)
      await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
    }
    const activeTurn = activeUserTurns.get(sessionId)
    if (activeTurn?.cancelled) releaseUserTurnWithoutResult(sessionId, activeTurn)
    endReplacedCliRun(sessionId)
    await emitAuthoritativeStoppedForActiveAgents(sessionId)
    await emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)
  })
}

/** Apply an idle worker's complete runtime without a renderer or a speculative CLI launch. */
export async function applyCollaborationRuntime(sessionId: string, selection: SessionRuntimeSelection): Promise<void> {
  await enqueueRuntimeTransition(sessionId, async () => {
    await getCliDeliveryLaunch(sessionId)
    strictCollaborationRuntimeSessions.add(sessionId)
    if (getSessionTurnState(sessionId) !== 'idle') throw ApiError.conflict('Wait for the session to stop before changing its model')
    const runtime = await validateSessionRuntime(selection)
    if (getSessionTurnState(sessionId) !== 'idle') throw ApiError.conflict('Session started while validating its model')
    // Resolve the durable destination before stopping anything; a missing session
    // must not look like a successfully acknowledged selection.
    await resolveRuntimeRestartWorkDir(sessionId)
    await conversationService.stopSessionAndWait(sessionId, undefined, { keepTeamWorkers: true, requireExit: true })
    endReplacedCliRun(sessionId)
    const override: RuntimeOverride = {
      providerId: runtime.providerId, modelId: runtime.modelId,
      ...(runtime.effortLevel ? { effort: runtime.effortLevel } : {}),
      ...(runtime.openAIFastMode !== undefined ? { openAIFastMode: runtime.openAIFastMode } : {}),
    }
    await persistSessionRuntimeConfig(sessionId, override)
    runtimeOverrides.set(sessionId, override)
    runtimeOverrideVersions.set(sessionId, (runtimeOverrideVersions.get(sessionId) ?? 0) + 1)
    deferredRuntimeRestarts.delete(sessionId)
    rejectedRuntimeConfigs.delete(sessionId)
    broadcastAppliedRuntimeConfig(sessionId)
  })
}

export function revokeSessionAdmissionsForMigration(): void {
  for (const turn of activeUserTurns.values()) {
    turn.cancelled = true
    turn.localController?.abort()
  }
  for (const timer of prewarmIdleTimers.values()) clearTimeout(timer)
  for (const timer of sessionCleanupTimers.values()) clearTimeout(timer)
  prewarmIdleTimers.clear()
  sessionCleanupTimers.clear()
  startupDeferredDisconnectCleanups.clear()
  for (const remove of sessionDisconnectWatchers.values()) remove()
  sessionDisconnectWatchers.clear()
  for (const tasks of activeAgentTasks.values()) {
    for (const task of tasks.values()) clearAgentStopFinalizationRetry(task)
  }
}

export async function drainSessionWritesForMigration(): Promise<void> {
  await Promise.allSettled([...runtimeTransitionPromises.values(), ...sessionStartupPromises.values()])
  await Promise.all([...taskNotificationPersistence.values()].flatMap(writes => [...writes.values()]))
}

export function isSessionTurnStopped(sessionId: string): boolean {
  return interruptedSessionChats.has(sessionId) || activeUserTurns.get(sessionId)?.cancelled === true
}

export function getSessionTurnState(sessionId: string): 'running' | 'blocked' | 'idle' {
  // A manual turn awaiting capacity owns its token, but must not make the
  // collaboration dispatcher treat an unadmitted worker as already running.
  if (activeUserTurns.get(sessionId)?.admissionPending) return 'blocked'
  if (conversationService.getPendingPermissionRequests(sessionId).length > 0 ||
    computerUseApprovalService.getPendingRequests(sessionId).length > 0) return 'blocked'
  return hasPendingOrActiveUserTurn(sessionId) || activeCliRuns.has(sessionId) ? 'running' : 'idle'
}

const sessionTurnObservers = new Map<string, (message: any) => void>()
function bindSessionTurnObserver(sessionId: string): void {
  const previous = sessionTurnObservers.get(sessionId)
  if (previous) conversationService.removeOutputCallback(sessionId, previous)
  const callback = (message: any) => {
    // The observer is independent of renderer subscriptions, so background
    // sessions keep their task/permission lifecycle when no page is open.
    const cliRunState = trackCliRunState(sessionId, message)
    if (!hasActiveClients(sessionId)) {
      const taskLifecycle = trackCliBackgroundTaskLifecycle(sessionId, message)
      stopLateAgentTaskIfRequested(sessionId, taskLifecycle)
      stopLateNonAgentTaskIfRequested(sessionId, taskLifecycle)
      closeLateNonAgentTaskAfterRuntimeExit(sessionId, taskLifecycle)
      closeStoppedAgentsAfterRuntimeExit(sessionId, message)
      // Renderer output reaches this through translateCliMessage. A delegated
      // worker starts with no page open, and its init is the only signal that
      // moves its title from the launch placeholder into the worktree transcript.
      cacheSessionInitMetadata(sessionId, message)
      if (!sessionStartupPromises.has(sessionId)) {
        refreshBackgroundTaskDisconnectCeiling(sessionId)
        // Control-only sessions never had a renderer disconnect. Observe their
        // completion after work actually starts; an initial idle frame must
        // not arm cleanup ahead of a side-question/Agent control request.
        if (!sessionDisconnectWatchers.has(sessionId) &&
          (cliRunState === 'running' || taskLifecycle?.running === true)) {
          watchTurnCompletionForCleanup(sessionId)
        }
      }
      if (!taskLifecycle?.suppressForward) {
        persistThenForwardCliMessage(sessionId, message, () => {})
      }
    }
    queueMicrotask(() => {
      if (sessionTurnObservers.get(sessionId) === callback) {
        emitSessionTurnEvent({ type: 'output', sessionId, message })
      }
    })
  }
  sessionTurnObservers.set(sessionId, callback)
  conversationService.onOutput(sessionId, callback)
}

function clearSessionTurnObserver(sessionId: string): void {
  const callback = sessionTurnObservers.get(sessionId)
  sessionTurnObservers.delete(sessionId)
  if (callback) conversationService.removeOutputCallback(sessionId, callback)
}

function clearActiveUserTurn(sessionId: string, activeTurn: ActiveUserTurnState): void {
  if (activeUserTurns.release(sessionId, activeTurn)) {
    const host = activeTurn.runtimeHost
    if (host?.hasSession(sessionId)) flushAntigravityConfig(host, sessionId, host.getSession(sessionId))
    powerActivityClock.changed()
    refreshBackgroundTaskDisconnectCeiling(sessionId)
  }
}

/**
 * Release a user turn that ends without a CLI result (it never reached the
 * CLI). While it was registered, close() armed only an output watcher, and no
 * CLI output will follow, so a session nobody watches would otherwise keep its
 * live CLI with no idle grace at all (issue #1485).
 */
function releaseUserTurnWithoutResult(sessionId: string, activeTurn: ActiveUserTurnState): void {
  if (activeUserTurns.get(sessionId) !== activeTurn) return
  clearActiveUserTurn(sessionId, activeTurn)
  scheduleDisconnectedSessionCleanupIfIdle(sessionId, activeTurn.runtimeHost)
}

function matchesActiveTurnReplay(activeTurn: ActiveUserTurnState, cliMsg: any): boolean {
  if (cliMsg?.type === 'system' && cliMsg.subtype === 'session_message_receipt' &&
    cliMsg.status === 'consumed' && cliMsg.source_uuid === activeTurn.expectedReplayUuid) return true
  return cliMsg?.type === 'user' &&
    cliMsg.isReplay === true &&
    typeof cliMsg.uuid === 'string' &&
    cliMsg.uuid === activeTurn.expectedReplayUuid
}

function matchesActiveTurnLocalCommand(
  activeTurn: ActiveUserTurnState,
  cliMsg: any,
): boolean {
  return Boolean(
    activeTurn.expectedLocalCommand &&
    isMatchingCurrentTurnLocalCommand(cliMsg, activeTurn.expectedLocalCommand),
  )
}

function addPendingInterruptedTurnResult(sessionId: string): void {
  pendingInterruptedTurnResults.set(
    sessionId,
    (pendingInterruptedTurnResults.get(sessionId) ?? 0) + 1,
  )
}

function removePendingInterruptedTurnResult(sessionId: string): void {
  const count = pendingInterruptedTurnResults.get(sessionId) ?? 0
  if (count <= 1) {
    pendingInterruptedTurnResults.delete(sessionId)
    return
  }
  pendingInterruptedTurnResults.set(sessionId, count - 1)
}

function forceStopSharedRuntimeForAgentCancellation(sessionId: string): void {
  // A killed runtime cannot emit the foreground turn's interrupted result.
  // Remove that boundary before admitting a replacement (including a local
  // slash command), otherwise its result can be consumed as the dead turn's.
  pendingInterruptedTurnResults.delete(sessionId)
  runtimeExitStoppedSessions.add(sessionId)
  // Losing the CLI cannot confirm every shell descendant stopped: POSIX jobs
  // can create their own process groups, and Windows has no lifetime guard.
  runtimeExitFailedSessions.add(sessionId)
  conversationService.stopSession(sessionId)
  forgetRuntimeInput(sessionId)
  activeCliRuns.delete(sessionId)
  cliRunsAwaitingBackgroundTasks.delete(sessionId)
  clearBackgroundTaskDisconnectCeiling(sessionId)
  cancelSessionDisconnectWatcher(sessionId)
  const stoppedTurn = activeUserTurns.get(sessionId)
  if (stoppedTurn?.messageSent || stoppedTurn?.cancelled) clearActiveUserTurn(sessionId, stoppedTurn)
  void emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId).then(() => {
    scheduleDisconnectedSessionCleanupIfIdle(sessionId)
  })
}

function consumeInterruptedTurnResult(sessionId: string, cliMsg: any): boolean {
  if (!cliMsg || typeof cliMsg !== 'object' || cliMsg.type !== 'result') return false
  if (interruptedTurnResultMessages.get(cliMsg) === sessionId) return true
  if (!pendingInterruptedTurnResults.has(sessionId)) return false
  removePendingInterruptedTurnResult(sessionId)
  interruptedTurnResultMessages.set(cliMsg, sessionId)
  return true
}

function acknowledgeActiveTurnReplay(sessionId: string, cliMsg: any): boolean {
  const activeTurn = activeUserTurns.get(sessionId)
  const replayMatches = activeTurn && (matchesActiveTurnReplay(activeTurn, cliMsg) ||
    (activeTurn.expectedReplayUuid && inputTurnUuids(cliMsg)?.includes(activeTurn.expectedReplayUuid)))
  const localCommandMatches = activeTurn && !pendingInterruptedTurnResults.has(sessionId)
    ? matchesActiveTurnLocalCommand(activeTurn, cliMsg)
    : false
  if (activeTurn && (replayMatches || localCommandMatches)) activeTurn.waitingAfterEarlierResult = false
  if (
    !activeTurn ||
    activeTurn.cancelled ||
    activeTurn.replacementAfterStop !== true ||
    activeTurn.sendStarted !== true ||
    (!replayMatches && !localCommandMatches)
  ) {
    return false
  }

  // The SDK preserves the outbound user-message UUID on normal replays. Pure
  // local slash commands instead expose their parsed command marker after the
  // interrupted result boundary. Either signal proves output now belongs to
  // this replacement turn.
  activeTurn.replacementAfterStop = false
  activeTurn.messageSent = true
  activeTurn.interruptBoundaryPending = false
  if (interruptedSessionChats.has(sessionId)) beginSessionChatActivity(sessionId)
  pendingInterruptedTurnResults.delete(sessionId)
  sessionStopRequested.delete(sessionId)
  agentStopRequestedSessions.delete(sessionId)
  nonAgentStopRequestedSessions.delete(sessionId)
  runtimeExitStoppedSessions.delete(sessionId)
  runtimeExitFailedSessions.delete(sessionId)
  return true
}

function stopRuntimeStartedByCancelledAdmission(
  sessionId: string,
  activeTurn: ActiveUserTurnState,
): void {
  if (
    activeTurn.cancelled &&
    !activeUserTurns.has(sessionId) &&
    conversationService.hasSession(sessionId)
  ) {
    conversationService.stopSession(sessionId)
  }
}

function bindActiveUserTurnCompletion(
  ws: SessionConnection,
  sessionId: string,
  activeTurn: ActiveUserTurnState,
): () => void {
  const callback = (cliMsg: any) => {
    const isResult = cliMsg?.type === 'result'
    const runtimeExit = isRuntimeExitResult(sessionId, cliMsg)
    const interruptedResult = !runtimeExit && consumeInterruptedTurnResult(sessionId, cliMsg)
    const stillOwnsTurn = activeUserTurns.get(sessionId) === activeTurn
    const earlierInput = isResult && belongsToEarlierInput(sessionId, activeTurn, cliMsg)
    if (earlierInput) {
      if (stillOwnsTurn) activeTurn.waitingAfterEarlierResult = true
      if (stillOwnsTurn && sessionStopRequested.has(sessionId) && activeTurn.messageSent && !activeTurn.collaborationAck) {
        // A late start can reveal that Stop interrupted the earlier input.
        activeTurn.cancelled = false
        activeTurn.replacementAfterStop = true
        activeTurn.interruptBoundaryPending = false
      }
      // The CLI interrupt dequeues inbox deliveries, but leaves ordinary input queued.
      if (!(stillOwnsTurn && interruptedResult && activeTurn.cancelled && activeTurn.collaborationAck)) return
    }
    if (isResult && !earlierInput && activeTurn.scheduledTask) {
      scheduledTurnResults.set(cliMsg, { sessionId, metadata: activeTurn.scheduledTask })
    }
    if (activeTurn.cancelled) {
      if (!isResult || (stillOwnsTurn && interruptedResult && pendingInterruptedTurnResults.has(sessionId))) return
    } else {
      acknowledgeActiveTurnReplay(sessionId, cliMsg)
      if (!runtimeExit && (activeTurn.replacementAfterStop || interruptedResult)) return
      if (stillOwnsTurn) mobileActivityClock.progress(sessionId)
      if (!isResult || (!activeTurn.messageSent && !cliMsg.is_error)) return
    }

    // Legacy runtimes may complete without publishing any consumed UUIDs.
    if (activeTurn.expectedReplayUuid) retireImReplyReceipt(sessionId, activeTurn.expectedReplayUuid)
    conversationService.removeOutputCallback(sessionId, callback)
    if (!stillOwnsTurn) return
    settleSessionChatActivity(sessionId, cliMsg)
    clearActiveUserTurn(sessionId, activeTurn)
    if (!activeTurn.cancelled) clearPrewarmState(sessionId)
    applyDeferredPermissionModeAfterActiveTurn(ws, sessionId)
    applyDeferredRuntimeRestartAfterActiveTurn(ws, sessionId)
  }

  conversationService.onOutput(sessionId, callback)
  return () => conversationService.removeOutputCallback(sessionId, callback)
}

function shouldDeferRuntimeRestartForActiveTurn(sessionId: string): boolean {
  const activeTurn = activeUserTurns.get(sessionId)
  // sendMessage can await input preparation before committing to its runtime owner.
  return activeTurn?.sendStarted === true || activeTurn?.messageSent === true
}

function applyDeferredPermissionModeAfterActiveTurn(
  ws: SessionConnection,
  sessionId: string,
): void {
  const deferredMode = deferredPermissionModes.get(sessionId)
  if (!deferredMode) return

  deferredPermissionModes.delete(sessionId)
  void enqueueRuntimeTransition(sessionId, async () => {
    if (!conversationService.hasSession(sessionId)) return
    await applyPermissionModeToActiveSession(ws, sessionId, deferredMode)
  })
}

function applyDeferredRuntimeRestartAfterActiveTurn(
  ws: SessionConnection,
  sessionId: string,
): void {
  const deferred = deferredRuntimeRestarts.get(sessionId)
  const deferredCliRuntime = deferredCliRuntimeRestarts.get(sessionId)
  if (!deferred && !deferredCliRuntime) return
  if (shouldDeferRuntimeRestartForActiveTurn(sessionId)) return

  deferredRuntimeRestarts.delete(sessionId)
  deferredCliRuntimeRestarts.delete(sessionId)
  void enqueueRuntimeTransition(sessionId, async () => {
    const currentOverride = runtimeOverrides.get(sessionId)
    const modelSelectionCurrent = deferred && currentOverride &&
      currentOverride.providerId === deferred.providerId &&
      currentOverride.modelId === deferred.modelId &&
      currentOverride.effort === deferred.effort &&
      sameRuntimeModes(currentOverride, deferred)
    const cliSelection = deferredCliRuntime?.runtimeId === cliRuntimeOverrides.get(sessionId)
      ? deferredCliRuntime : undefined
    if (!modelSelectionCurrent && !cliSelection) return
    if (!conversationService.hasSession(sessionId)) {
      if (cliSelection) {
        await commitCliRuntime(sessionId, cliSelection.runtimeId)
        rejectedCliRuntimeConfigs.delete(sessionId)
        sendToSession(sessionId, { type: CLI_RUNTIME_APPLIED_EVENT, cliRuntimeId: cliSelection.runtimeId })
      }
      return
    }
    await restartSessionWithRuntimeConfig(ws, sessionId, cliSelection?.requester)
  }).catch((error) => {
    if (deferredCliRuntime) rejectedCliRuntimeConfigs.set(sessionId, 'The CLI runtime selection could not be applied.')
    console.error(`[WS] Failed to apply deferred runtime for ${sessionId}:`, error)
    sendMessage(deferredCliRuntime?.requester ?? ws, { type: 'error', message: 'Unable to apply the deferred runtime selection.', code: 'CLI_RESTART_FAILED' })
  })
}

async function handleDesktopClearCommand(
  ws: SessionConnection,
  replyAnchor?: string | null,
) {
  const turnToCancel = activeUserTurns.get(ws.data.sessionId)
  if (turnToCancel) {
    turnToCancel.cancelled = true
    turnToCancel.localController?.abort()
  }
  await enqueueRuntimeTransition(ws.data.sessionId, () =>
    performDesktopClearCommand(ws, turnToCancel, replyAnchor),
  )
}

async function performDesktopClearCommand(
  ws: SessionConnection,
  turnToCancel: ActiveUserTurnState | undefined,
  replyAnchor?: string | null,
) {
  const { sessionId } = ws.data

  const workDir = conversationService.getSessionWorkDir(sessionId)
  const permissionMode = conversationService.hasSession(sessionId)
    ? conversationService.getSessionPermissionMode(sessionId)
    : undefined
  const agentTasks = [...(activeAgentTasks.get(sessionId)?.values() ?? [])]
  markActiveAgentsStopping(sessionId)
  sessionClearInProgress.add(sessionId)
  if (turnToCancel) clearActiveUserTurn(sessionId, turnToCancel)
  const activeTitleState = sessionTitleState.get(sessionId)
  if (activeTitleState) activeTitleState.activeTurn = undefined
  const pendingStartup = sessionStartupPromises.get(sessionId)
  forgetRuntimeInput(sessionId)
  conversationService.stopSession(sessionId)
  // Clearing the lead's context ends its reviewed team for good.
  void endTeamsForParent(sessionId).catch(error => console.error(`[WS] Failed to end the cleared session's team: ${error}`))
  pendingInterruptedTurnResults.delete(sessionId)
  // Clearing replaces the transcript, so do not enqueue terminal bookends that
  // could finish after the replacement write and repopulate the cleared file.
  // Detach callbacks before clearing, then archive the captured remote handles
  // on an independent bounded retry path after the transcript replacement.
  conversationService.clearOutputCallbacks(sessionId)
  clearPrewarmState(sessionId)

  if (pendingStartup) {
    await pendingStartup.catch(() => undefined)
    // The startup may have created a runtime after the first stopSession call.
    // Keep the clear transition locked until that stale admission is drained.
    conversationService.stopSession(sessionId)
    conversationService.clearOutputCallbacks(sessionId)
    clearPrewarmState(sessionId)
  }

  try {
    const host = ws.data.runtimeHost
    const runtime = host?.hasSession(sessionId) ? host.getSession(sessionId) : undefined
    if (runtime) await host?.closeSession(sessionId, true)
    await sessionService.clearSessionTranscript(sessionId, workDir || undefined, permissionMode)
    ws.data.browserSessions?.forget(sessionId)
    if (runtime) sendToSession(sessionId, { type: 'antigravity_session', state: 'resume', modelId: runtime.modelId })
  } catch (err) {
    sessionClearInProgress.delete(sessionId)
    resumeAgentFinalizationAfterFailedClear(sessionId, agentTasks)
    runtimeExitStoppedSessions.add(sessionId)
    await emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)
    const errMsg = err instanceof Error ? err.message : String(err)
    for (const client of activeSessions.get(sessionId) ?? []) {
      sendMessage(client, { type: 'error', message: errMsg, code: 'SESSION_CLEAR_FAILED', replyAnchor: client === ws ? replyAnchor : undefined })
    }
    sendToSession(sessionId, { type: 'status', state: 'idle' })
    return
  }

  sessionTranscriptEpochs.set(
    sessionId,
    (sessionTranscriptEpochs.get(sessionId) ?? 0) + 1,
  )

  clearAgentRuntimeState(sessionId)
  taskNotificationPersistence.delete(sessionId)
  sessionSlashCommands.delete(sessionId)
  sessionTitleState.delete(sessionId)
  cleanupStreamState(sessionId)
  sessionClearInProgress.delete(sessionId)

  sendToSession(sessionId, {
    type: 'system_notification',
    subtype: 'session_cleared',
    message: 'Conversation cleared',
  })
  sendToSession(sessionId, {
    type: 'message_complete',
    usage: { input_tokens: 0, output_tokens: 0 },
  })
  void stopAgentsForSessionClear(sessionId, agentTasks).then((agentStopResults) => {
    agentStopResults.forEach((stopped, index) => {
      if (stopped) return
      const task = agentTasks[index]
      if (!task) return
      sendToSession(sessionId, {
        type: 'background_task_stop_failed',
        taskId: task.taskId,
        message: 'Conversation cleared, but one or more background Agents could not be fully stopped.',
      })
    })
  })
}

async function handlePrewarmSession(ws: SessionConnection) {
  const { sessionId } = ws.data
  if (conversationService.hasSession(sessionId) || sessionStartupPromises.has(sessionId)) {
    return
  }

  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)

  // Re-check after async gap: a user_message may have arrived during the await
  // and already started (or is starting) the CLI session. If so, skip prewarm
  // entirely — the user turn owns this session now, and calling markPrewarmed()
  // would arm an idle timer that later kills the active conversation.
  if (conversationService.hasSession(sessionId) || sessionStartupPromises.has(sessionId)) {
    return
  }

  if (launchInfo?.executionBinding?.driverId === 'antigravity-acp' || runtimeTransitionPromises.has(sessionId)) return
  if (launchInfo?.repository) {
    console.log(`[WS] Skipping prewarm for pending repository launch session ${sessionId}`)
    return
  }

  prewarmPendingSessions.add(sessionId)
  void ensureCliSessionStarted(ws, sessionId, 'prewarm_session')
    .then(() => {
      const stillPending = prewarmPendingSessions.delete(sessionId)
      if (!stillPending) return
      // Safety: if a user message arrived and claimed this session while we
      // were waiting for startup, do NOT arm the prewarm idle timer — the
      // session is now owned by the user conversation, not prewarm. Use the
      // turn-registered check (not messageSent) so the CLI-startup window is
      // covered: in the concurrent race the turn is registered but messageSent
      // is still false when this .then runs, which made the old guard dead code.
      if (hasPendingOrActiveUserTurn(sessionId)) {
        return
      }
      bindPrewarmMetadataCapture(sessionId)
      markPrewarmed(sessionId)
    })
    .catch((err) => {
      prewarmPendingSessions.delete(sessionId)
      console.warn(
        `[WS] Prewarm failed for ${sessionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      )
    })
}

const EXIT_PLAN_MODE_TOOL_NAME = 'ExitPlanMode'
const planApprovalTransitions = new Map<string, Set<string>>()

function imReplyOwner(ws: SessionConnection): string | undefined {
  return ws.data.powerActivityLeaseAuthorized ? ws.data.replyOwner : undefined
}

function commitImReply(ws: SessionConnection, message: ImReplyReceipt): void {
  const { sessionId } = ws.data
  const owner = imReplyOwner(ws)
  if (!owner) {
    sendMessage(ws, message)
    return
  }
  let receipts = imReplyReceipts.get(sessionId)
  if (!receipts) imReplyReceipts.set(sessionId, receipts = new Map())
  if (receipts.size >= MAX_IM_REPLY_RECEIPTS_PER_SESSION) receipts.delete(receipts.keys().next().value!)
  receipts.set(message.messageUuid, { owner, message })
  for (const client of activeSessions.get(sessionId) ?? []) {
    if (imReplyOwner(client) === owner) sendMessage(client, message)
  }
}

function retireImReplyReceipt(sessionId: string, messageUuid: string): void {
  const receipts = imReplyReceipts.get(sessionId)
  if (receipts?.delete(messageUuid) && receipts.size === 0) imReplyReceipts.delete(sessionId)
}

function syncPermissionRequests(ws: SessionConnection): void {
  const { sessionId } = ws.data
  if (ws.data.browserSessions) {
    sendMessage(ws, { type: 'browser_activity', sessionId, activities: ws.data.browserSessions.snapshot(sessionId) })
  }
  const runtimeIds: string[] = []
  if (ws.data.clientKind !== 'pet') {
    for (const { event, turnId, origin } of ws.data.runtimeHost?.pendingApprovals(sessionId) ?? []) {
      sendMessage(ws, runtimeTurnMessage(event, turnId, origin))
      const permission = runtimePermissionMessage(event, turnId)
      if (permission?.type === 'permission_request') {
        sendMessage(ws, permission)
        runtimeIds.push(permission.requestId)
      }
    }
  }
  const owner = imReplyOwner(ws)
  if (owner) {
    for (const receipt of imReplyReceipts.get(sessionId)?.values() ?? []) {
      if (receipt.owner === owner) sendMessage(ws, receipt.message)
    }
  }
  const executingInput = hasStoppedTurnBoundary(sessionId) ? undefined : executingInputUuids.get(sessionId)
  sendMessage(ws, { type: 'input_turn_snapshot', messageUuids: executingInput?.replyUuids ?? [] })
  sendMessage(ws, {
    type: 'permission_requests_snapshot',
    toolRequestIds: [...replayPendingPermissionRequests(ws, sessionId), ...runtimeIds],
    computerUseRequestIds: replayPendingComputerUsePermissionRequests(ws, sessionId),
    turnActive: runtimeIds.length > 0 || Boolean(executingInput) || hasLiveUserTurnForClient(sessionId),
  })
}

async function syncCliRuntime(ws: SessionConnection): Promise<void> {
  const { sessionId } = ws.data
  try {
    const launchInfo = conversationService.hasSession(sessionId)
      ? null : await sessionService.getSessionLaunchInfo(sessionId)
    if (!activeSessions.get(sessionId)?.has(ws)) return
    // The send gate belongs to the session, so every window must see the same failure.
    if (rejectedCliRuntimeConfigs.get(sessionId) === ANTIGRAVITY_OPEN_FAILED) {
      sendMessage(ws, { type: 'antigravity_session', state: 'failed', repositoryLaunch: true })
      return
    }
    const cliRuntimeId = conversationService.hasSession(sessionId)
      ? conversationService.getSessionCliRuntimeId(sessionId) : launchInfo?.cliRuntimeId
    if (cliRuntimeId) sendMessage(ws, { type: CLI_RUNTIME_APPLIED_EVENT, cliRuntimeId })
    if (runtimeTransitionPromises.has(sessionId) && launchInfo?.executionBinding?.driverId !== 'antigravity-acp') return
    if (!deferredRuntimeRestarts.has(sessionId) && !rejectedRuntimeConfigs.has(sessionId) && !launchInfo?.executionBinding) {
      const selection = runtimeOverrides.get(sessionId)
      if (selection) {
        sendMessage(ws, appliedRuntimeConfig(sessionId, selection))
      } else if (launchInfo?.runtimeModelId) {
        sendMessage(ws, appliedRuntimeConfig(sessionId, {
          providerId: launchInfo.runtimeProviderId ?? null,
          modelId: launchInfo.runtimeModelId,
          effort: launchInfo.effortLevel,
          ...readRuntimeModes(launchInfo),
        }))
      }
    }
    if (!launchInfo || ws.data.clientKind === 'pet') return
    const binding = launchInfo.executionBinding
    if (binding?.driverId === 'antigravity-acp') {
      const active = ws.data.runtimeHost?.hasSession(sessionId) ? ws.data.runtimeHost.getSession(sessionId) : undefined
      sendMessage(ws, {
        type: 'antigravity_session', state: active ? 'active' : 'resume', modelId: active?.modelId ?? binding.modelId,
        ...(active && deferredAntigravity.has(active) && { configStatus: 'deferred' as const }),
        ...(ws.data.localRuntimeControl && { workDir: binding.cwd }),
        image: active?.capabilities.prompt.image.state === 'native', snapshot: active?.snapshot,
      })
    } else if (ws.data.localRuntimeControl && antigravityInstallation(ws.data.runtimeHost).executablePath && !cliRuntimeId && !binding && !launchInfo.transcriptMessageCount &&
        !isSideChatId(sessionId) && !activeUserTurns.has(sessionId)) {
      sendMessage(ws, { type: 'antigravity_session', state: 'available', repositoryLaunch: true })
    }
  } catch {
    // An unreadable transcript must not prevent reconnecting.
  }
}

function sendApprovalError(ws: SessionConnection, message: Extract<ServerMessage, { type: 'error' }>): void {
  sendMessage(ws, message)
  if (!message.requestId) return
  for (const client of activeSessions.get(ws.data.sessionId) ?? []) {
    if (client !== ws) sendMessage(client, message)
  }
}

function finalizePermissionResponse(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'permission_response' }>,
  contentBlocks?: Record<string, unknown>[],
): boolean {
  const { sessionId } = ws.data
  if (!conversationService.getPendingPermissionToolName(sessionId, message.requestId)) return false
  const resolved = contentBlocks
    ? conversationService.respondToPermission(
        sessionId,
        message.requestId,
        message.allowed,
        message.rule,
        message.updatedInput,
        message.denyMessage,
        message.permissionUpdates,
        false,
        contentBlocks as Parameters<typeof conversationService.respondToPermission>[8],
      )
    : conversationService.respondToPermission(
        sessionId,
        message.requestId,
        message.allowed,
        message.rule,
        message.updatedInput,
        message.denyMessage,
        message.permissionUpdates,
      )
  if (resolved) {
    emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'control_response', request_id: message.requestId } })
    sendToSession(sessionId, {
      type: 'permission_resolved',
      requestId: message.requestId,
      permissionType: 'tool',
      allowed: message.allowed,
    })
  }
  console.log(`[WS] Permission response for ${message.requestId}: ${message.allowed}`)
  return resolved
}

// Reuse the desktop, mobile and IM tool card. The turn scopes the wire id,
// even if two native sessions use the same request id.
export function runtimeRequestId(turnId: string, requestId: string) {
  return 'runtime:' + turnId + ':' + requestId
}

export function runtimePermissionMessage(event: RuntimeEvent, turnId: string): ServerMessage | undefined {
  if (event.kind === 'approval.requested' && event.request.kind === 'user-input' && event.request.form) {
    return {
      type: 'permission_request', requestId: runtimeRequestId(turnId, event.request.requestId),
      toolUseId: event.request.toolUseId, toolName: 'AskUserQuestion',
      description: event.request.title, input: { questions: event.request.form.questions },
    }
  }
  if (event.kind === 'approval.requested' && event.request.kind === 'tool') {
    const { request } = event
    const always = request.options.filter(option => option.effect === 'allow-always')
    return {
      type: 'permission_request', requestId: runtimeRequestId(turnId, request.requestId),
      ...(request.toolUseId && { toolUseId: request.toolUseId }),
      ...(request.parentToolUseId && { parentToolUseId: request.parentToolUseId }),
      toolName: request.tool?.name ?? 'RuntimeTool', description: request.title,
      input: request.tool?.input ?? { title: request.title },
      allowAlwaysLabel: always.length === 1 ? always[0]!.label || null : null,
    }
  }
  if (event.kind === 'approval.resolved') {
    return {
      type: 'permission_resolved', requestId: runtimeRequestId(turnId, event.requestId), permissionType: 'tool',
      allowed: event.decision.effect?.startsWith('allow-') ?? false,
    }
  }
}

async function respondRuntimePermission(ws: SessionConnection, message: Extract<ClientMessage, { type: 'permission_response' }>) {
  const { runtimeHost, sessionId } = ws.data
  const pending = runtimeHost?.pendingApprovals(sessionId).find(({ event, turnId }) =>
    runtimeRequestId(turnId, event.request.requestId) === message.requestId)
  const reject = (approvalOutcome: 'rejected' | 'uncertain') => sendMessage(ws, {
    type: 'error', code: 'RUNTIME_APPROVAL_SYNC_REQUIRED', requestId: message.requestId, permissionType: 'tool',
    message: 'Synchronize the session to check the approval outcome.', approvalOutcome,
  })
  if (!pending || !runtimeHost) return reject('uncertain')
  const { event, turnId } = pending
  const form = event.request.kind === 'user-input' ? event.request.form : undefined
  const always = message.rule === 'always' && message.allowed && !form
  if (message.rule !== undefined && !always) return reject('rejected')
  const effect = always ? 'allow-always' : message.allowed ? 'allow-once' : 'deny'
  const matches = event.request.options.filter(item => item.effect === effect)
  const option = matches.length === 1 ? matches[0] : undefined
  if (!option || (always && !option.label) || (!form && event.request.kind !== 'tool') || typeof message.allowed !== 'boolean' ||
      message.permissionUpdates?.length || message.runtimeOverride || (message.updatedInput && (!form || !message.allowed))) return reject('rejected')
  const answer = message.allowed ? form?.readAnswers(message.updatedInput?.answers) : undefined
  if (form && message.allowed && !answer) return reject('rejected')
  try {
    await runtimeHost.respondApproval(sessionId, event.request.requestId, option.id, { runId: event.runId, turnId }, answer)
  } catch {
    reject('uncertain')
  }
}

function handlePermissionResponse(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'permission_response' }>
) {
  const { sessionId } = ws.data
  if (typeof message.requestId === 'string' && /^runtime:[a-f0-9-]{36}:/.test(message.requestId)) {
    void migrationMaintenance.track(respondRuntimePermission(ws, message))
    return
  }
  const toolName = conversationService.getPendingPermissionToolName(sessionId, message.requestId)
  if (!toolName) return
  const transitions = planApprovalTransitions.get(sessionId) ?? new Set<string>()
  if (transitions.has(message.requestId)) return
  if (message.allowed && message.runtimeOverride && toolName === EXIT_PLAN_MODE_TOOL_NAME) {
    const submission = { started: false }
    transitions.add(message.requestId)
    planApprovalTransitions.set(sessionId, transitions)
    void handlePlanApprovalWithRuntimeOverride(ws, message, submission).catch((err) => {
      console.error(`[WS] Plan approval with runtime override failed for ${sessionId}:`, err)
      const pending = !submission.started && conversationService.getPendingPermissionToolName(sessionId, message.requestId)
      sendApprovalError(ws, {
        type: 'error',
        message: pending
          ? 'Failed to apply the execution model. The plan is still waiting for approval.'
          : 'Failed to complete the execution model transition. Synchronize the session before continuing.',
        code: 'RUNTIME_CONFIG_INVALID',
        requestId: message.requestId,
        permissionType: 'tool',
        approvalOutcome: pending ? 'rejected' : 'uncertain',
      })
    }).finally(() => {
      if (!submission.started || !conversationService.getPendingPermissionToolName(sessionId, message.requestId)) {
        transitions.delete(message.requestId)
        if (transitions.size === 0) planApprovalTransitions.delete(sessionId)
      }
    })
    return
  }
  try {
    if (Array.isArray(message.attachments) && message.attachments.length > 0) {
      void handlePermissionResponseWithAttachments(ws, message).catch((err) => {
        console.error(`[WS] Failed to process permission response attachments for ${sessionId}:`, err)
        sendApprovalError(ws, {
          type: 'error',
          code: 'ATTACHMENT_PROCESSING_FAILED',
          message: 'Failed to process attached images. The question is still waiting for your answer.',
          requestId: message.requestId, permissionType: 'tool', approvalOutcome: 'rejected',
        })
      })
      return
    }
    finalizePermissionResponse(ws, message)
  } catch (err) {
    console.error(`[WS] Permission response outcome uncertain for ${sessionId}:`, err)
    sendApprovalError(ws, {
      type: 'error', code: 'PERMISSION_RESPONSE_UNCERTAIN',
      message: 'Permission response outcome is uncertain. Synchronize the session before continuing.',
      requestId: message.requestId, permissionType: 'tool', approvalOutcome: 'uncertain',
    })
  }
}

async function handlePermissionResponseWithAttachments(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'permission_response' }>,
): Promise<void> {
  const { sessionId } = ws.data
  conversationService.cancelAutoQuestionAnswer(sessionId, message.requestId)
  const contentBlocks = await conversationService.materializePermissionAttachments(
    sessionId,
    message.attachments,
  )
  finalizePermissionResponse(ws, message, contentBlocks)
}

/**
 * Extract the session-scoped setMode entry a plan approval may carry, so the
 * approved mode is persisted before the runtime restart reads it back via
 * getRuntimeSettings — the CLI's own status broadcast → persist round-trip can
 * lose the race against our interrupt → restart sequence.
 */
function extractSessionModeUpdate(
  permissionUpdates: unknown[] | undefined,
): PermissionMode | undefined {
  if (!Array.isArray(permissionUpdates)) return undefined
  for (const update of permissionUpdates) {
    if (!update || typeof update !== 'object') continue
    const candidate = update as { type?: unknown; destination?: unknown; mode?: unknown }
    if (
      candidate.type === 'setMode' &&
      candidate.destination === 'session' &&
      isPermissionMode(candidate.mode)
    ) {
      return candidate.mode
    }
  }
  return undefined
}

function waitForTurnResultOrTimeout(sessionId: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      conversationService.removeOutputCallback(sessionId, callback)
      resolve()
    }, timeoutMs)
    const callback = (msg: any) => {
      if (msg?.type !== 'result') return
      clearTimeout(timeout)
      conversationService.removeOutputCallback(sessionId, callback)
      resolve()
    }
    conversationService.onOutput(sessionId, callback)
  })
}

function rejectStartedSideChatProviderChange(
  ws: SessionConnection,
  requestedProviderId: string | null,
  requestId?: string,
): boolean {
  const { sessionId } = ws.data
  const side = getSideChat(sessionId)
  if (!side?.started) return false
  const providerId = runtimeOverrides.get(sessionId)?.providerId ?? side.launchInfo.runtimeProviderId ?? null
  if (providerId === requestedProviderId) return false
  sendApprovalError(ws, {
    type: 'error',
    code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE',
    message: 'Open a new side chat to change provider or reasoning effort.',
    ...(requestId ? { requestId, permissionType: 'tool' as const, approvalOutcome: 'rejected' as const } : {}),
  })
  return true
}

async function handlePlanApprovalWithRuntimeOverride(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'permission_response' }>,
  submission: { started: boolean },
): Promise<void> {
  const { sessionId } = ws.data
  if (rejectStartedSideChatProviderChange(ws, message.runtimeOverride!.providerId, message.requestId)) return
  const normalized = await normalizeRuntimeOverrideInput(message.runtimeOverride!)
  if (normalized.ok === false) {
    sendApprovalError(ws, {
      type: 'error',
      message: runtimeConfigError(normalized.reason),
      code: 'RUNTIME_CONFIG_INVALID',
      requestId: message.requestId,
      permissionType: 'tool',
      approvalOutcome: 'rejected',
    })
    return
  }
  let nextOverride = normalized.override

  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
  const prevOverride = runtimeOverrides.get(sessionId)
  // Older ExitPlanMode clients only supply a model. Preserve the existing
  // process-scoped OAuth tier when the approval does not explicitly change it.
  if (isOpenAIOfficialProviderId(nextOverride.providerId) && message.runtimeOverride!.openAIFastMode === undefined) {
    nextOverride = { ...nextOverride, openAIFastMode: prevOverride?.openAIFastMode ?? launchInfo?.openAIFastMode ?? false }
  }
  const currentProviderId = prevOverride ? prevOverride.providerId : launchInfo?.runtimeProviderId ?? null
  if (currentProviderId === null && nextOverride.providerId === null) {
    const previous = prevOverride ?? launchInfo
    if (nextOverride.claudeFastMode === undefined && supportsClaudeFast(nextOverride.modelId)) {
      nextOverride.claudeFastMode = previous?.claudeFastMode
    }
    if (nextOverride.ultracode === undefined && supportsClaudeXHigh(nextOverride.modelId)) {
      nextOverride.ultracode = previous?.ultracode
    }
  }
  const currentModelId = prevOverride?.modelId ?? launchInfo?.runtimeModelId ?? undefined
  const currentEffort = prevOverride?.effort ?? launchInfo?.effortLevel ?? undefined

  if (
    currentProviderId === nextOverride.providerId &&
    currentModelId === nextOverride.modelId &&
    currentEffort === nextOverride.effort &&
    sameRuntimeModes(prevOverride ?? launchInfo, nextOverride)
  ) {
    rejectedRuntimeConfigs.delete(sessionId)
    submission.started = true
    finalizePermissionResponse(ws, message)
    return
  }

  if (isSideChatId(sessionId) && (currentProviderId !== nextOverride.providerId || (nextOverride.effort !== undefined && nextOverride.effort !== currentEffort) || !sameRuntimeModes(prevOverride ?? launchInfo, nextOverride))) {
    sendApprovalError(ws, { type: 'error', code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE', message: 'Open a new side chat to change provider or reasoning effort.', requestId: message.requestId, permissionType: 'tool', approvalOutcome: 'rejected' })
    return
  }

  const canSwitchInProcess =
    conversationService.hasSession(sessionId) &&
    currentProviderId === nextOverride.providerId &&
    (nextOverride.effort === undefined || nextOverride.effort === currentEffort) &&
    sameRuntimeModes(prevOverride ?? launchInfo, nextOverride)

  if (canSwitchInProcess) {
    // Same provider: the CLI is blocked on this very permission request, so a
    // set_model control request is acked before the allow response frees the
    // turn — the first execution request is guaranteed to read the new model.
    // A failed control acknowledgement does not prove the model change was rejected.
    await enqueueRuntimeTransition(sessionId, async () => {
      if (!conversationService.getPendingPermissionToolName(sessionId, message.requestId)) return
      submission.started = true
      if (!await conversationService.setModel(sessionId, nextOverride.modelId)) {
        throw new Error('Execution model owner is no longer available')
      }
      if (!conversationService.getPendingPermissionToolName(sessionId, message.requestId)) return
      const appliedOverride = nextOverride.effort === undefined && currentEffort
        ? { ...nextOverride, effort: currentEffort, requestedConfig: nextOverride.requestedConfig ?? message.runtimeOverride }
        : nextOverride
      rejectedRuntimeConfigs.delete(sessionId)
      runtimeOverrides.set(sessionId, appliedOverride)
      runtimeOverrideVersions.set(
        sessionId,
        (runtimeOverrideVersions.get(sessionId) ?? 0) + 1,
      )
      await persistSessionRuntimeConfig(sessionId, appliedOverride)
      broadcastAppliedRuntimeConfig(sessionId)
    })
    submission.started = true
    finalizePermissionResponse(ws, message)
    return
  }

  // Cross-provider (or effort change): provider env is fixed at process spawn,
  // so this automates the manual "approve → stop → switch model → continue"
  // flow. The interrupted turn may bill one partial request to the planning
  // model — same as the manual flow.
  await enqueueRuntimeTransition(sessionId, async () => {
    if (!conversationService.getPendingPermissionToolName(sessionId, message.requestId)) return
    submission.started = true
    rejectedRuntimeConfigs.delete(sessionId)
    runtimeOverrides.set(sessionId, nextOverride)
    runtimeOverrideVersions.set(
      sessionId,
      (runtimeOverrideVersions.get(sessionId) ?? 0) + 1,
    )
    await persistSessionRuntimeConfig(sessionId, nextOverride)
    const approvedMode = extractSessionModeUpdate(message.permissionUpdates)
    if (approvedMode) {
      await persistSessionPermissionMode(sessionId, approvedMode)
    }
  })

  submission.started = true
  if (!finalizePermissionResponse(ws, message)) return
  handleStopGeneration(ws)
  // Let the CLI write the interrupted result before the restart kills the
  // process. The timeout only bounds a wedged interrupt — the restart's own
  // stopSession is the hard guarantee.
  await waitForTurnResultOrTimeout(sessionId, 10_000)

  let restarted = false
  await enqueueRuntimeTransition(sessionId, async () => {
    restarted = await restartSessionWithRuntimeConfig(ws, sessionId)
  })
  if (!restarted) return

  const clients = activeSessions.get(sessionId)
  const resumeWs = clients && clients.has(ws) ? ws : clients?.values().next().value
  if (!resumeWs) return
  const resumeTurn: ActiveUserTurnState = { messageSent: false }
  void handleUserMessage(
    resumeWs,
    { type: 'user_message', content: PLAN_EXECUTION_CONTINUE_MESSAGE },
    resumeTurn,
  ).catch((err) => {
    console.error(`[WS] Failed to auto-continue plan execution for ${sessionId}:`, err)
  })
}

function handleComputerUsePermissionResponse(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'computer_use_permission_response' }>
) {
  const { sessionId } = ws.data
  const ok = computerUseApprovalService.resolveApproval(
    message.requestId,
    message.response,
  )
  if (!ok) {
    console.warn(
      `[WS] Ignored Computer Use permission response for unknown request ${message.requestId} from ${sessionId}`
    )
    return
  }
  sendToSession(sessionId, {
    type: 'permission_resolved',
    requestId: message.requestId,
    permissionType: 'computer_use',
    allowed: message.response.userConsented !== false,
  })
  emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'control_response', request_id: message.requestId } })
}

async function handleSetPermissionMode(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'set_permission_mode' }>
): Promise<void> {
  const { sessionId } = ws.data
  if (!isPermissionMode(message.mode)) {
    sendMessage(ws, {
      type: 'error',
      message: 'Permission mode is invalid.',
      code: 'PERMISSION_MODE_INVALID',
    })
    return
  }
  // Cold sessions must participate in the same transition queue: a following
  // turn or prewarm must not start with stale metadata while this write waits.
  await enqueueRuntimeTransition(sessionId, async () => {
    if (message.mode === 'plan' && (await sessionService.getSessionLaunchInfo(sessionId))?.agentProfile === 'lean') {
      sendMessage(ws, { type: 'error', message: 'Plan mode is unavailable in lean sessions. Choose another permission mode.', code: 'LEAN_CAPABILITY_UNAVAILABLE' })
      return
    }
    const pendingStartup = sessionStartupPromises.get(sessionId)
    if (pendingStartup) {
      await pendingStartup.catch(() => undefined)
      if (!conversationService.hasSession(sessionId)) return
    }

    const host = ws.data.runtimeHost
    if (host?.hasSession(sessionId)) {
      const owner = host.getSession(sessionId)
      if (!ws.data.localRuntimeControl || !owner.snapshot?.configuration?.permissionModes.some(mode => mode === message.mode)) {
        sendMessage(ws, activeAntigravity(owner, 'failed'))
        return
      }
      await applyAntigravityConfiguration(host, sessionId, owner, { key: 'permissionMode', value: message.mode })
      return
    }
    if (!conversationService.hasSession(sessionId)) {
      if ((await sessionService.getSessionLaunchInfo(sessionId))?.executionBinding?.driverId === 'antigravity-acp') {
        sendMessage(ws, { type: 'antigravity_session', state: 'resume', configStatus: 'failed' })
        return
      }
      if (await persistSessionPermissionMode(sessionId, message.mode)) {
        sendMessage(ws, { type: 'permission_mode_changed', mode: message.mode })
      }
      return
    }

    await applyPermissionModeToActiveSession(ws, sessionId, message.mode)
  })
}

const BYPASS_CAPABILITY_UNAVAILABLE =
  'Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions'

/**
 * Sessions launched by this desktop build can switch into bypass in-process.
 * A session that was already running before an app update may lack that launch
 * capability, so retain the old restart path only for that exact CLI error.
 */
export function shouldFallbackToPermissionRestart(
  mode: PermissionMode,
  error: unknown,
): boolean {
  if (mode !== 'bypassPermissions') return false
  const message = error instanceof Error ? error.message : String(error)
  return message.includes(BYPASS_CAPABILITY_UNAVAILABLE)
}

async function applyPermissionModeToActiveSession(
  ws: SessionConnection,
  sessionId: string,
  mode: PermissionMode,
): Promise<void> {
  // The latest choice wins over a restart still waiting for the turn to end.
  deferredPermissionModes.delete(sessionId)
  const currentMode = conversationService.getSessionPermissionMode(sessionId)
  if (currentMode === mode) {
    sendToSession(sessionId, { type: 'permission_mode_changed', mode })
    return
  }
  // The CLI applies set_permission_mode in-process, mid-turn included: tool
  // calls after the switch are checked under the new mode, while a request the
  // user is already looking at stays pending until they answer it.
  try {
    const ok = await conversationService.setPermissionMode(sessionId, mode)
    if (!ok) {
      console.warn(`[WS] Ignored permission mode update for inactive session ${sessionId}`)
      return
    }
    await commitConfirmedPermissionMode(sessionId, mode)
  } catch (err) {
    if (!isSideChatId(sessionId) && shouldFallbackToPermissionRestart(mode, err)) {
      // Only the legacy restart would end the running turn; let it finish first.
      if (shouldDeferRuntimeRestartForActiveTurn(sessionId)) {
        deferredPermissionModes.set(sessionId, mode)
        return
      }
      await restartSessionWithPermissionMode(ws, sessionId, mode)
      return
    }
    const errMsg = err instanceof Error ? err.message : String(err)
    console.warn(`[WS] Failed to set permission mode for ${sessionId}: ${errMsg}`)
    sendMessage(ws, {
      type: 'error',
      message: `Failed to set permission mode: ${errMsg}`,
      code: 'PERMISSION_MODE_CHANGE_FAILED',
    })
  }
}

function runtimeConfigError(reason: 'model' | 'effort' | 'fast' | 'ultracode'): string {
  switch (reason) {
    case 'model': return 'Runtime model selection is invalid.'
    case 'effort': return 'Runtime effort selection is invalid.'
    case 'fast': return 'Claude Fast requires Opus 4.8 or 4.6 on Claude Official.'
    case 'ultracode': return 'Ultracode requires an xhigh-capable Claude model.'
  }
}

/**
 * Shared normalization for runtime overrides arriving over WS
 * (set_runtime_config and the plan-approval runtimeOverride): trims and
 * validates the model id, applies the Grok catalog model fixup, and validates
 * the requested effort against the provider's reasoning profile.
 */
async function normalizeRuntimeOverrideInput(
  input: RuntimeConfig,
): Promise<
  | { ok: true; override: RuntimeOverride }
  | { ok: false; reason: 'model' | 'effort' | 'fast' | 'ultracode' }
> {
  let modelId = typeof input.modelId === 'string' ? input.modelId.trim() : ''
  if (!modelId) return { ok: false, reason: 'model' }
  if (input.claudeFastMode === true && (input.providerId !== null || !supportsClaudeFast(modelId))) {
    return { ok: false, reason: 'fast' }
  }
  if (input.ultracode === true && (input.providerId !== null || !supportsClaudeXHigh(modelId))) {
    return { ok: false, reason: 'ultracode' }
  }
  const requestedEffort =
    typeof input.effortLevel === 'string' ? input.effortLevel.trim() : undefined
  if (typeof input.providerId === 'string') {
    const { providers } = await providerService.listProviders()
    if (!isKnownRuntimeProviderId(input.providerId, providers)) {
      // Reopened tabs can still hold a provider deleted in Settings. Resolve
      // the complete replacement before validating effort or acknowledging it:
      // an effort attached to the deleted provider cannot apply to the new one.
      if (requestedEffort !== undefined && !isModelReasoningEffort(requestedEffort)) {
        return { ok: false, reason: 'effort' }
      }
      const defaults = await getDefaultRuntimeSettings()
      const defaultModel = await resolveDefaultRuntimeModel(defaults)
      return {
        ok: true,
        override: {
          providerId: defaults.providerId ?? null,
          modelId: defaultModel,
          ...(defaults.effort ? { effort: defaults.effort } : {}),
          requestedConfig: {
            providerId: input.providerId,
            modelId,
            ...(requestedEffort !== undefined ? { effortLevel: requestedEffort } : {}),
            ...(typeof input.openAIFastMode === 'boolean' ? { openAIFastMode: input.openAIFastMode } : {}),
          },
        },
      }
    }
  }
  if (isGrokOfficialProviderId(input.providerId)) {
    modelId = (await getGrokReasoningEfforts(modelId)).modelId
  }
  const effortResolution = requestedEffort === undefined
    ? { valid: true, effort: undefined }
    : await resolveRuntimeEffort(input.providerId, modelId, requestedEffort)
  if (!effortResolution.valid) return { ok: false, reason: 'effort' }
  return {
    ok: true,
    override: {
      providerId: input.providerId ?? null,
      modelId,
      ...(effortResolution.effort ? { effort: effortResolution.effort } : {}),
      ...(input.providerId === null
        ? readRuntimeModes({ claudeFastMode: input.claudeFastMode, ultracode: input.ultracode }) : {}),
      ...(isOpenAIOfficialProviderId(input.providerId) && typeof input.openAIFastMode === 'boolean'
        ? { openAIFastMode: input.openAIFastMode } : {}),
    },
  }
}

type AntigravityChange = Extract<ClientMessage, { type: 'set_antigravity_config' }>
type AntigravityState = Extract<ServerMessage, { type: 'antigravity_session' }>
const deferredAntigravity = new WeakMap<RuntimeSession, Map<AntigravityChange['key'], string>>()

function activeAntigravity(owner: RuntimeSession, configStatus?: AntigravityState['configStatus']): AntigravityState {
  return {
    type: 'antigravity_session', state: 'active', modelId: owner.modelId, configStatus,
    snapshot: owner.snapshot, image: owner.capabilities.prompt.image.state === 'native',
  }
}

function isCurrentRuntime(host: RuntimeHost, sessionId: string, owner: RuntimeSession) {
  return host.hasSession(sessionId) && host.getSession(sessionId) === owner
}

async function applyAntigravityConfiguration(
  host: RuntimeHost, sessionId: string, owner: RuntimeSession,
  change?: { key: RuntimeConfigKey; value: string },
) {
  const current = () => isCurrentRuntime(host, sessionId, owner)
  if (!current()) return
  let confirmed = !change
  try {
    if (change) {
      if (!owner.setConfig) throw new Error('Cannot configure this runtime')
      await owner.setConfig(change.key, change.value)
      confirmed = true
    }
    if (!current()) return
    await persistRuntimeConfiguration(sessionService, sessionId, owner, current)
    if (!current()) return
    const mode = owner.snapshot?.configuration?.permissionMode
    sendToSession(sessionId, activeAntigravity(owner, change ? 'applied' : deferredAntigravity.has(owner) ? 'deferred' : undefined))
    if (mode && (!change || change.key === 'permissionMode')) {
      sendToSession(sessionId, { type: 'permission_mode_changed', mode })
    }
  } catch (error) {
    if (!current()) return
    if (confirmed || error instanceof RuntimeConfigurationUnknownError) {
      // A timed out RPC can still take effect. Discard the live handle so the
      // next explicit resume negotiates the last durable selection again.
      deferredAntigravity.delete(owner)
      await host.closeSession(sessionId, true).catch(() => {})
      if (!host.hasSession(sessionId)) {
        const info = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
        if (!host.hasSession(sessionId)) sendToSession(sessionId, {
          type: 'antigravity_session', state: 'resume', configStatus: 'failed', modelId: info?.executionBinding?.modelId,
        })
      }
      return
    }
    sendToSession(sessionId, activeAntigravity(owner, 'failed'))
    const mode = owner.snapshot?.configuration?.permissionMode
    if (change?.key === 'permissionMode' && mode) sendToSession(sessionId, { type: 'permission_mode_changed', mode })
  }
}

export function observeRuntimeConfiguration(host: RuntimeHost, sessionId: string) {
  if (!host.hasSession(sessionId)) return
  const owner = host.getSession(sessionId)
  if (!owner.snapshot?.configuration) return
  void migrationMaintenance.track(enqueueRuntimeTransition(sessionId,
    () => applyAntigravityConfiguration(host, sessionId, owner)))
}

function handleAntigravityConfig(ws: SessionConnection, change: AntigravityChange) {
  const { sessionId, runtimeHost: host, localRuntimeControl } = ws.data
  return enqueueRuntimeTransition(sessionId, async () => {
    if (!host?.hasSession(sessionId)) {
      await syncCliRuntime(ws)
      return
    }
    const owner = host.getSession(sessionId)
    const config = owner.snapshot?.configuration
    const { key, value } = change
    if (!localRuntimeControl || !owner.setConfig || !config || config.revision !== change.revision ||
        (key !== 'model' && key !== 'effort') || !config[key]?.options.some(item => item.value === value)) {
      sendMessage(ws, activeAntigravity(owner, 'failed'))
      return
    }
    if (activeUserTurns.get(sessionId)?.runtimeHost === host || engineOutputs.get(sessionId)?.owner === owner) {
      const pending = deferredAntigravity.get(owner) ?? new Map<AntigravityChange['key'], string>()
      if (key === 'model') pending.delete('effort')
      pending.set(key, value)
      deferredAntigravity.set(owner, pending)
      sendToSession(sessionId, activeAntigravity(owner, 'deferred'))
      return
    }
    await applyAntigravityConfiguration(host, sessionId, owner, change)
  })
}

function flushAntigravityConfig(host: RuntimeHost, sessionId: string, owner: RuntimeSession) {
  const changes = deferredAntigravity.get(owner)
  if (!changes) return
  deferredAntigravity.delete(owner)
  void migrationMaintenance.track(enqueueRuntimeTransition(sessionId, async () => {
    for (const [key, value] of changes) {
      await applyAntigravityConfiguration(host, sessionId, owner, { key, value })
    }
  }))
}

async function openAntigravitySession(ws: SessionConnection, { modelId, repository }: Extract<ClientMessage, { type: 'open_antigravity' }>) {
  const { sessionId, runtimeHost: host, localRuntimeControl } = ws.data
  const executablePath = antigravityInstallation(host).executablePath
  const failed = () => sendMessage(ws, { type: 'antigravity_session', state: 'failed' })
  if (!localRuntimeControl || !host || !executablePath || !isAbsolute(executablePath) ||
      isSideChatId(sessionId)) return failed()
  await enqueueRuntimeTransition(sessionId, async () => {
    try {
      const info = await sessionService.getSessionLaunchInfo(sessionId)
      const binding = info?.executionBinding
      // Another window may have committed the binding while this selection was queued.
      if (binding?.driverId === 'antigravity-acp' && host.hasSession(sessionId)) {
        const active = host.getSession(sessionId)
        sendMessage(ws, { type: 'antigravity_session', state: 'active', modelId: active.modelId, workDir: binding.cwd, image: active.capabilities.prompt.image.state === 'native', snapshot: active.snapshot })
        return
      }
      if (info?.cliRuntimeId) {
        sendMessage(ws, { type: CLI_RUNTIME_APPLIED_EVENT, cliRuntimeId: info.cliRuntimeId })
        return
      }
      if (activeUserTurns.has(sessionId)) return failed()
      if (!info || (binding && repository !== undefined) || (info.transcriptMessageCount && !binding) ||
          (binding && binding.driverId !== 'antigravity-acp') || (binding && modelId && binding.modelId !== modelId) ||
          (modelId !== undefined && (typeof modelId !== 'string' || !modelId.trim() || modelId.length > 512 || /[\x00-\x1f\x7f]/.test(modelId)))) {
        throw ApiError.conflict('Invalid Antigravity selection')
      }
      let cwd = info.workDir
      const selected = binding?.modelId ?? modelId
      if (!host.hasSession(sessionId)) {
        const startup = sessionStartupPromises.get(sessionId)
        if (startup) await startup.catch(() => {})
        if (conversationService.hasSession(sessionId)) {
          if (!prewarmedSessions.has(sessionId) && !prewarmPendingSessions.has(sessionId)) throw ApiError.conflict('CLI already started')
          await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
          clearPrewarmState(sessionId)
        }
        if (binding) {
          await verifyRuntimeWorkspace(sessionId, info)
        } else if (info.repository || repository !== undefined) {
          const workspace = await prepareRuntimeWorkspace(sessionId, info, repository)
          await sessionService.appendSessionMetadata(sessionId, workspace, info)
          cwd = workspace.workDir
        }
        await startAntigravitySession({ host, browsers: ws.data.browserSessions, tools: ws.data.localTools },
          sessionId, cwd, binding, selected, info.permissionMode, info.additionalDirectories)
      }
      rejectedCliRuntimeConfigs.delete(sessionId)
      rejectedRuntimeConfigs.delete(sessionId)
      const active = host.getSession(sessionId)
      for (const client of activeSessions.get(sessionId) ?? []) {
        sendMessage(client, { ...activeAntigravity(active), ...(client.data.localRuntimeControl && { workDir: cwd }) })
      }
    } catch {
      rejectedCliRuntimeConfigs.set(sessionId, ANTIGRAVITY_OPEN_FAILED)
      sendToSession(sessionId, { type: 'antigravity_session', state: 'failed', repositoryLaunch: true })
    }
  })
}

async function handleSetCliRuntime(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'set_cli_runtime' }>,
): Promise<void> {
  const { sessionId } = ws.data
  if (!ws.data.localRuntimeControl) {
    sendMessage(ws, { type: 'error', code: 'CLI_RUNTIME_INVALID', message: 'Select the runtime on the desktop host.' })
    return
  }
  // Register before validation so a following input cannot use the old process.
  await enqueueRuntimeTransition(sessionId, async () => {
    const cliRuntimeId = message.cliRuntimeId
    try {
      if (cliRuntimeId !== 'bundled' && cliRuntimeId !== 'installed') {
        throw new Error('CLI runtime selection is invalid')
      }
      resolveClaudeCodeRuntimePath(cliRuntimeId)
    } catch {
      cliRuntimeOverrides.delete(sessionId)
      deferredCliRuntimeRestarts.delete(sessionId)
      rejectedCliRuntimeConfigs.set(sessionId, 'The selected CLI runtime is unavailable.')
      sendMessage(ws, { type: 'error', message: 'Unable to select the requested CLI runtime.', code: 'CLI_RUNTIME_INVALID' })
      return
    }
    if (getSideChat(sessionId)?.started) {
      sendMessage(ws, { type: 'error', message: 'Open a new side chat to change CLI runtime.', code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE' })
      return
    }

    const launchInfo = await sessionService.getSessionLaunchInfo(sessionId)
    const binding = launchInfo?.executionBinding
    if (binding && binding.driverId !== 'legacy-echoflow-runtime') {
      sendMessage(ws, {
        type: 'error', code: 'SESSION_ENGINE_UNAVAILABLE',
        message: `This session requires the ${binding.engineId} engine. CLI selection is unavailable.`,
      })
      return
    }

    const pendingSelection = deferredCliRuntimeRestarts.get(sessionId)
    if (pendingSelection?.runtimeId === cliRuntimeId) {
      pendingSelection.requester = ws
      return
    }
    const currentRuntimeId = conversationService.hasSession(sessionId)
      ? conversationService.getSessionCliRuntimeId(sessionId)
      : launchInfo?.cliRuntimeId
    if (currentRuntimeId === cliRuntimeId && !rejectedCliRuntimeConfigs.has(sessionId)) {
      deferredCliRuntimeRestarts.delete(sessionId)
      await commitCliRuntime(sessionId, cliRuntimeId)
      cliRuntimeOverrides.set(sessionId, cliRuntimeId)
      sendToSession(sessionId, { type: CLI_RUNTIME_APPLIED_EVENT, cliRuntimeId })
      return
    }

    rejectedCliRuntimeConfigs.delete(sessionId)
    cliRuntimeOverrides.set(sessionId, cliRuntimeId)
    runtimeOverrideVersions.set(sessionId, (runtimeOverrideVersions.get(sessionId) ?? 0) + 1)
    if (shouldDeferRuntimeRestartForActiveTurn(sessionId)) {
      deferredCliRuntimeRestarts.set(sessionId, { runtimeId: cliRuntimeId, requester: ws })
      return
    }

    const pendingStartup = sessionStartupPromises.get(sessionId)
    const startupIncludesSelection = (sessionStartupRuntimeVersions.get(sessionId) ?? 0) >=
      (runtimeOverrideVersions.get(sessionId) ?? 0)
    if (pendingStartup) await pendingStartup.catch(() => undefined)
    if (conversationService.hasSession(sessionId) && !startupIncludesSelection) {
      await restartSessionWithRuntimeConfig(ws, sessionId)
      return
    }

    await commitCliRuntime(sessionId, cliRuntimeId)
    sendToSession(sessionId, { type: CLI_RUNTIME_APPLIED_EVENT, cliRuntimeId })
  }).catch((error) => {
    if (cliRuntimeOverrides.has(sessionId)) {
      rejectedCliRuntimeConfigs.set(sessionId, 'The CLI runtime selection could not be applied.')
    }
    console.error(`[WS] Failed to select CLI runtime for ${sessionId}:`, error)
    sendMessage(ws, { type: 'error', message: 'Unable to apply the CLI runtime selection.', code: 'CLI_RUNTIME_CHANGE_FAILED' })
  })
}

async function handleSetRuntimeConfig(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'set_runtime_config' }>
) {
  const { sessionId } = ws.data
  // Register the transition before remote model-catalog or provider validation.
  // A user message arriving in that async admission window must wait for the
  // selected runtime instead of entering the previous provider's CLI process.
  await enqueueRuntimeTransition(sessionId, async () => {
    if (ws.data.runtimeHost?.hasSession(sessionId)) {
      sendMessage(ws, { type: 'error', code: 'RUNTIME_CONFIG_INVALID', message: 'This session uses its bound runtime model.' })
      return
    }
    // A missing provider may fall back to the active default for durable chats,
    // but that must not disguise a forbidden provider change on a live side chat.
    if (rejectStartedSideChatProviderChange(ws, message.providerId)) return
    if (strictCollaborationRuntimeSessions.has(sessionId)) {
      try { await validateSessionRuntime(message) }
      catch (error) {
        const detail = error instanceof Error ? error.message : 'Runtime selection is unavailable'
        rejectedRuntimeConfigs.set(sessionId, detail)
        sendMessage(ws, { type: 'error', message: detail, code: 'RUNTIME_CONFIG_INVALID' })
        return
      }
    }
    const normalized = await normalizeRuntimeOverrideInput(message)
    if (normalized.ok === false) {
      const message = runtimeConfigError(normalized.reason)
      rejectedRuntimeConfigs.set(sessionId, message)
      sendMessage(ws, { type: 'error', message, code: 'RUNTIME_CONFIG_INVALID' })
      return
    }

    const nextOverride = normalized.override
    const side = getSideChat(sessionId)
    if (side?.started) {
      const current = runtimeOverrides.get(sessionId)
      const provider = current?.providerId ?? side.launchInfo.runtimeProviderId ?? null
      const effort = current?.effort ?? side.launchInfo.effortLevel
      if (!conversationService.hasSession(sessionId) || provider !== nextOverride.providerId || (nextOverride.effort !== undefined && nextOverride.effort !== effort) || !sameRuntimeModes(current ?? side.launchInfo, nextOverride)) {
        sendMessage(ws, { type: 'error', code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE', message: 'A temporary side chat cannot restart without losing its history. Open a new side chat to change provider or reasoning effort.' })
        return
      }
      await conversationService.setModel(sessionId, nextOverride.modelId)
      rejectedRuntimeConfigs.delete(sessionId)
      runtimeOverrides.set(sessionId, { ...nextOverride, ...(effort ? { effort } : {}) })
      await persistSessionRuntimeConfig(sessionId, runtimeOverrides.get(sessionId)!)
      broadcastAppliedRuntimeConfig(sessionId)
      return
    }
    rejectedRuntimeConfigs.delete(sessionId)
    const prevOverride = runtimeOverrides.get(sessionId)
    if (
      prevOverride &&
      prevOverride.providerId === nextOverride.providerId &&
      prevOverride.modelId === nextOverride.modelId &&
      prevOverride.effort === nextOverride.effort &&
      sameRuntimeModes(prevOverride, nextOverride)
    ) {
      // Replayed selections still need confirmation, including the original
      // stale provider that this request resolved to the existing runtime.
      runtimeOverrides.set(sessionId, nextOverride)
      if (!deferredRuntimeRestarts.has(sessionId)) broadcastAppliedRuntimeConfig(sessionId)
      return
    }

    runtimeOverrides.set(sessionId, nextOverride)
    runtimeOverrideVersions.set(
      sessionId,
      (runtimeOverrideVersions.get(sessionId) ?? 0) + 1,
    )

    if (shouldDeferRuntimeRestartForActiveTurn(sessionId)) {
      deferredRuntimeRestarts.set(sessionId, nextOverride)
      await persistSessionRuntimeConfig(sessionId, nextOverride)
      return
    }

    // A spawned process is already registered before its SDK startup settles.
    // Wait for that startup before restarting, otherwise stopping it rejects
    // the first turn that is still awaiting the same startup promise.
    const pendingStartup = sessionStartupPromises.get(sessionId)
    if (pendingStartup) {
      const startupRuntimeVersion = sessionStartupRuntimeVersions.get(sessionId) ?? 0
      const currentRuntimeVersion = runtimeOverrideVersions.get(sessionId) ?? 0
      if (startupRuntimeVersion >= currentRuntimeVersion) {
        await persistSessionRuntimeConfig(sessionId, nextOverride)
        await pendingStartup
        broadcastAppliedRuntimeConfig(sessionId)
        return
      }

      await persistSessionRuntimeConfig(sessionId, nextOverride)
      await pendingStartup.catch(() => undefined)
      const currentOverride = runtimeOverrides.get(sessionId)
      if (
        currentOverride?.providerId !== nextOverride.providerId ||
        currentOverride.modelId !== nextOverride.modelId ||
        currentOverride.effort !== nextOverride.effort ||
        !sameRuntimeModes(currentOverride, nextOverride) ||
        !conversationService.hasSession(sessionId)
      ) {
        return
      }
      await restartSessionWithRuntimeConfig(ws, sessionId)
      return
    }

    if (conversationService.hasSession(sessionId)) {
      await persistSessionRuntimeConfig(sessionId, nextOverride)
      await restartSessionWithRuntimeConfig(ws, sessionId)
      return
    }

    await persistSessionRuntimeConfig(sessionId, nextOverride)
    broadcastAppliedRuntimeConfig(sessionId)
  })
}

async function restartSessionWithPermissionMode(
  ws: SessionConnection,
  sessionId: string,
  mode: PermissionMode,
): Promise<void> {
  try {
    const workDir = conversationService.getSessionWorkDir(sessionId)
    markActiveAgentsStopping(sessionId)
    runtimeExitStoppedSessions.add(sessionId)
    // Approved team members are independent processes; replacing the lead's
    // process must not end their work.
    conversationService.stopSession(sessionId, { keepTeamWorkers: true })
    endReplacedCliRun(sessionId)
    await emitAuthoritativeStoppedForActiveAgents(sessionId)
    await emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)

    // Launch with the requested mode in-memory. Persist it only after startup
    // succeeds so a failed bypass restart cannot leave dangerous metadata.
    const runtimeSettings = {
      ...await getRuntimeSettings(sessionId),
      permissionMode: mode,
    }
    const sdkUrl = buildSdkWebSocketUrl(ws, sessionId)
    await conversationService.startSession(sessionId, workDir, sdkUrl, runtimeSettings)
    if (!agentStopRequestedSessions.has(sessionId)) {
      runtimeExitStoppedSessions.delete(sessionId)
      runtimeExitFailedSessions.delete(sessionId)
    }

    await commitConfirmedPermissionMode(sessionId, mode, workDir)
    sendToSession(sessionId, { type: 'status', state: 'idle' })
    console.log(`[WS] Restarted CLI for ${sessionId} with permission mode: ${mode}`)
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    void diagnosticsService.recordEvent({
      type: 'permission_restart_failed',
      severity: 'error',
      sessionId,
      summary: errMsg,
      details: { mode, error: err },
    })
    console.error(`[WS] Failed to restart CLI for ${sessionId}: ${errMsg}`)
    sendMessage(ws, {
      type: 'error',
      message: await buildSessionStartupDiagnosticMessage(
        sessionId,
        `Failed to restart session with new permission mode: ${errMsg}`,
      ),
      code: 'CLI_RESTART_FAILED',
    })
    sendMessage(ws, { type: 'status', state: 'idle' })
  } finally {
    // A disconnect watcher was bound to the replaced runtime's output.
    scheduleDisconnectedSessionCleanupIfIdle(sessionId)
  }
}

async function commitConfirmedPermissionMode(
  sessionId: string,
  mode: PermissionMode,
  knownWorkDir?: string | null,
): Promise<void> {
  const persisted = await persistSessionPermissionMode(sessionId, mode, knownWorkDir)
  if (!persisted) {
    throw new Error(`Unable to persist confirmed permission mode: ${mode}`)
  }
  conversationService.recordSessionPermissionMode(sessionId, mode)
  sendToSession(sessionId, { type: 'permission_mode_changed', mode })
}

async function persistSessionPermissionMode(
  sessionId: string,
  mode: string,
  knownWorkDir?: string | null,
): Promise<boolean> {
  const workDir =
    knownWorkDir ||
    conversationService.getSessionWorkDir(sessionId) ||
    await sessionService.getSessionWorkDir(sessionId).catch(() => null)

  if (!workDir) return false

  await sessionService.appendSessionMetadata(sessionId, {
    workDir,
    permissionMode: mode,
  })
  return true
}

async function persistSessionRuntimeConfig(
  sessionId: string,
  runtime: RuntimeOverride,
): Promise<void> {
  const workDir =
    conversationService.getSessionWorkDir(sessionId) ||
    await sessionService.getSessionWorkDir(sessionId).catch(() => null)

  if (!workDir) return

  await sessionService.appendSessionMetadata(sessionId, {
    workDir,
    runtimeProviderId: runtime.providerId,
    runtimeModelId: runtime.modelId,
    ...(runtime.effort ? { effortLevel: runtime.effort } : {}),
    ...(runtime.providerId === null ? readRuntimeModes(runtime) : {}),
    openAIFastMode: isOpenAIOfficialProviderId(runtime.providerId) && runtime.openAIFastMode === true,
  })
}

function broadcastAppliedRuntimeConfig(sessionId: string): void {
  const runtime = runtimeOverrides.get(sessionId)
  if (!runtime) return
  sendToSession(sessionId, appliedRuntimeConfig(sessionId, runtime))
}

function appliedRuntimeConfig(sessionId: string, runtime: RuntimeOverride): ServerMessage {
  return {
    type: RUNTIME_CONFIG_APPLIED_EVENT,
    configVersion: runtimeOverrideVersions.get(sessionId) ?? 0,
    ...(runtime.requestedConfig ? { requestedConfig: runtime.requestedConfig } : {}),
    providerId: runtime.providerId,
    modelId: runtime.modelId,
    ...(runtime.effort ? { effortLevel: runtime.effort } : {}),
    ...(runtime.providerId === null ? readRuntimeModes(runtime) : {}),
    ...(isOpenAIOfficialProviderId(runtime.providerId)
      ? { openAIFastMode: runtime.openAIFastMode === true } : {}),
  }
}

async function resolveRuntimeRestartWorkDir(sessionId: string): Promise<string> {
  const activeWorkDir = conversationService.getSessionWorkDir(sessionId)
  if (activeWorkDir) return activeWorkDir

  const persistedWorkDir = await sessionService.getSessionWorkDir(sessionId).catch(() => null)
  if (persistedWorkDir) return persistedWorkDir

  throw new Error(`Unable to resolve working directory for session: ${sessionId}`)
}

async function commitCliRuntime(
  sessionId: string,
  cliRuntimeId: ClaudeCodeRuntimeId,
  knownWorkDir?: string,
): Promise<void> {
  const workDir = knownWorkDir ?? await resolveRuntimeRestartWorkDir(sessionId)
  resolveClaudeCodeRuntimePath(cliRuntimeId)
  await sessionService.appendSessionMetadata(sessionId, { workDir, cliRuntimeId })
}

async function restartSessionWithRuntimeConfig(
  ws: SessionConnection,
  sessionId: string,
  errorRecipient = ws,
): Promise<boolean> {
  const cliRuntimeId = cliRuntimeOverrides.get(sessionId)
  try {
    const workDir = await resolveRuntimeRestartWorkDir(sessionId)
    const runtimeSettings = await getRuntimeSettings(sessionId)
    // Revalidate deferred selections before stopping or writing anything.
    try {
      resolveClaudeCodeRuntimePath(runtimeSettings.cliRuntimeId)
    } catch {
      rejectedCliRuntimeConfigs.set(sessionId, 'The selected CLI runtime is unavailable.')
      sendMessage(errorRecipient, { type: 'error', message: 'Unable to select the requested CLI runtime.', code: 'CLI_RUNTIME_INVALID' })
      return false
    }
    const startupSettings = {
      ...runtimeSettings,
      ...(cliRuntimeId ? { persistCliRuntimeId: false } : {}),
      ...(hasStoppedTurnBoundary(sessionId) || interruptedSessionChats.has(sessionId)
        ? { resumeInterruptedTurn: false } : {}),
    }
    markActiveAgentsStopping(sessionId)
    runtimeExitStoppedSessions.add(sessionId)
    // Approved team members are independent processes; replacing the lead's
    // process must not end their work.
    conversationService.stopSession(sessionId, { keepTeamWorkers: true })
    endReplacedCliRun(sessionId)
    await emitAuthoritativeStoppedForActiveAgents(sessionId)
    await emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)

    const sdkUrl = buildSdkWebSocketUrl(ws, sessionId)
    await conversationService.startSession(sessionId, workDir, sdkUrl, startupSettings)
    if (cliRuntimeId) await commitCliRuntime(sessionId, cliRuntimeId, workDir)
    bindSessionTurnObserver(sessionId)
    bindAllClientSessionOutputs(sessionId)
    runtimeExitStoppedSessions.delete(sessionId)
    runtimeExitFailedSessions.delete(sessionId)

    if (cliRuntimeId) sendToSession(sessionId, { type: CLI_RUNTIME_APPLIED_EVENT, cliRuntimeId })
    broadcastAppliedRuntimeConfig(sessionId)
    sendMessage(ws, { type: 'status', state: 'idle' })
    console.log(`[WS] Restarted CLI for ${sessionId} with runtime override`)
    return true
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    void diagnosticsService.recordEvent({
      type: 'runtime_config_restart_failed',
      severity: 'error',
      sessionId,
      summary: errMsg,
      details: { runtimeOverride: runtimeOverrides.get(sessionId), error: err },
    })
    console.error(`[WS] Failed to restart CLI for ${sessionId} after runtime override: ${errMsg}`)
    if (cliRuntimeId) rejectedCliRuntimeConfigs.set(sessionId, 'The CLI runtime selection could not be applied.')
    sendMessage(errorRecipient, {
      type: 'error',
      message: await buildSessionStartupDiagnosticMessage(
        sessionId,
        `Failed to switch provider/model: ${errMsg}`,
      ),
      code: 'CLI_RESTART_FAILED',
    })
    sendMessage(ws, { type: 'status', state: 'idle' })
    return false
  } finally {
    // A disconnect watcher was bound to the replaced runtime's output.
    scheduleDisconnectedSessionCleanupIfIdle(sessionId)
  }
}

function handleStopGeneration(
  ws: SessionConnection,
  options: { reapBackgroundTasks?: boolean } = {},
) {
  const { sessionId } = ws.data
  emitSessionTurnEvent({ type: 'stopped', sessionId })
  const stoppedTurn = activeUserTurns.get(sessionId)
  stoppedTurn?.localController?.abort()
  const interruptedInput = executingInputUuids.get(sessionId)
  ws.data.browserSessions?.end(sessionId, undefined, true)
  const queuedOrdinaryTurn = stoppedTurn?.messageSent && !stoppedTurn.collaborationAck &&
    (interruptedInput ? belongsToEarlierInput(sessionId, stoppedTurn) : stoppedTurn.waitingAfterEarlierResult === true)
  const agentTasks = [...(activeAgentTasks.get(sessionId)?.values() ?? [])]
  // A user-issued Stop ends the whole session's work. Background shell tasks
  // (Bash/PowerShell run_in_background) are tracked as non-Agent tasks, which
  // the Agent-stop bookkeeping below never touches — left alone they keep
  // running after the user asked everything to stop, and keep the CLI alive.
  // Programmatic stops (stopSessionTurn, runtime-config restart) stay narrow.
  const backgroundTasks = options.reapBackgroundTasks === true
    ? [...(activeNonAgentTasks.get(sessionId)?.values() ?? [])]
    : []
  const backgroundTaskIds = backgroundTasks.map((task) => task.taskId)
  console.log(`[WS] Stop generation requested for session: ${sessionId}`)

  if (!stoppedTurn?.messageSent) {
    const engine = engineOutputs.get(sessionId)
    if (engine && isCurrentRuntime(engine.host, sessionId, engine.owner)) {
      void engine.host.interrupt(sessionId).catch(() => {})
    }
  }
  if (stoppedTurn) {
    sessionStopRequested.add(sessionId)
    if (stoppedTurn.messageSent && stoppedTurn.runtimeHost?.hasSession(sessionId)) {
      void stoppedTurn.runtimeHost.interrupt(sessionId).catch(() => {})
    }
  }
  if (stoppedTurn || agentTasks.length > 0) {
    const computerUseRequestIds = computerUseApprovalService
      .getPendingRequests(sessionId)
      .map((request) => request.requestId)
    computerUseApprovalService.cancelSession(sessionId)
    for (const requestId of computerUseRequestIds) {
      sendToSession(sessionId, {
        type: 'permission_resolved',
        requestId,
        permissionType: 'computer_use',
        allowed: false,
      })
    }
  }
  agentStopRequestedSessions.add(sessionId)
  legacyQueuedSessionChats.delete(sessionId)
  terminalSessionChatStates.delete(sessionId)
  interruptedSessionChats.add(sessionId)

  // A turn can be registered while title metadata, CLI startup, or the send
  // acknowledgement is still pending. Revoke that admission token so the
  // suspended handler cannot resume after Stop and enqueue work (or clear the
  // Agent stop latch) behind the user's explicit cancellation.
  if (stoppedTurn && !stoppedTurn.messageSent) {
    stoppedTurn.cancelled = true
    stoppedTurn.replacementAfterStop = false
    releaseUserTurnWithoutResult(sessionId, stoppedTurn)
  } else if (stoppedTurn) {
    stoppedTurn.cancelled = !queuedOrdinaryTurn
    stoppedTurn.replacementAfterStop = queuedOrdinaryTurn === true
  }

  void Promise.allSettled(
    agentTasks.map((task) => requestStopTrackedAgentTask(sessionId, task, ws)),
  )

  if (options.reapBackgroundTasks) nonAgentStopRequestedSessions.add(sessionId)
  for (const taskId of backgroundTaskIds) {
    stopTrackedBackgroundTask(sessionId, taskId)
  }

  if (
    stoppedTurn &&
    conversationService.hasSession(sessionId) &&
    (!stoppedTurn.messageSent || !stoppedTurn.interruptBoundaryPending)
  ) {
    // First try graceful interrupt via SDK control message
    if (stoppedTurn.messageSent) addPendingInterruptedTurnResult(sessionId)
    const interruptSent = conversationService.sendInterrupt(sessionId)
    if (stoppedTurn.messageSent) {
      if (interruptSent) {
        stoppedTurn.interruptBoundaryPending = true
      } else {
        removePendingInterruptedTurnResult(sessionId)
      }
    }
  } else if (!stoppedTurn && conversationService.hasSession(sessionId)) {
    // The leader can already be idle while approved process teammates still
    // run or await readiness. Both UI and programmatic Stop revoke those workers.
    conversationService.sendInterrupt(sessionId)
  }

  if (
    (stoppedTurn || agentTasks.length > 0 || backgroundTaskIds.length > 0) &&
    conversationService.hasSession(sessionId)
  ) {
    // Force-kill if still running after 3 seconds
    setTimeout(() => {
      const stoppedForegroundStillCurrent = Boolean(
        stoppedTurn &&
        stoppedTurn.cancelled &&
        (
          activeUserTurns.get(sessionId) === stoppedTurn ||
          (
            stoppedTurn.sendStarted === true &&
            !stoppedTurn.messageSent &&
            !activeUserTurns.has(sessionId)
          )
        ),
      )
      const stoppedAgentsStillActive =
        agentStopRequestedSessions.has(sessionId) &&
        activeUserTurns.get(sessionId)?.replacementAfterStop !== true &&
        [...(activeAgentTasks.get(sessionId)?.values() ?? [])].some(
          (task) => !task.localStopConfirmed,
        )
      const currentTurn = activeUserTurns.get(sessionId)
      const stoppedBackgroundStillActive =
        nonAgentStopRequestedSessions.has(sessionId) &&
        (!currentTurn || currentTurn === stoppedTurn) &&
        backgroundTasks.some((task) =>
          activeNonAgentTasks.get(sessionId)?.get(task.taskId) === task &&
          !task.localStopConfirmed,
        )
      const interruptedInputStillRunning = queuedOrdinaryTurn && interruptedInput && executingInputUuids.get(sessionId) === interruptedInput
      if (
        (stoppedForegroundStillCurrent || interruptedInputStillRunning || stoppedAgentsStillActive || stoppedBackgroundStillActive) &&
        !migrationMaintenance.isActive &&
        conversationService.hasSession(sessionId)
      ) {
        console.log(`[WS] Force-killing CLI subprocess for session: ${sessionId}`)
        forceStopSharedRuntimeForAgentCancellation(sessionId)
        void emitAuthoritativeStoppedForActiveAgents(sessionId)
      }
    }, 3_000)
  }

  // A bound turn drains tool results and commits history before releasing admission.
  // Clients can send their next queued message as soon as they see idle.
  if (!stoppedTurn?.runtimeHost || !stoppedTurn.messageSent) {
    sendToSession(sessionId, { type: 'status', state: 'idle' })
  }
}

async function handleStopBackgroundTask(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'stop_background_task' }>,
): Promise<void> {
  const { sessionId } = ws.data
  const taskId = typeof message.taskId === 'string' ? message.taskId.trim() : ''

  if (!taskId) {
    sendMessage(ws, {
      type: 'background_task_stop_failed',
      taskId,
      message: 'Background task id is required',
    })
    return
  }

  await requestStopBackgroundTask(ws, taskId)
}

async function requestStopBackgroundTask(
  ws: SessionConnection,
  taskId: string,
): Promise<void> {
  const { sessionId } = ws.data
  const trackedAgent = activeAgentTasks.get(sessionId)?.get(taskId)
  if (trackedAgent) {
    await requestStopTrackedAgentTask(sessionId, trackedAgent, ws)
    return
  }

  const tracked = activeNonAgentTasks.get(sessionId)?.get(taskId)
  if (tracked?.localStopConfirmed) {
    await emitAuthoritativeNonAgentStopped(sessionId, tracked)
    return
  }
  // With no CLI process, nothing is running the task any more (it only survives
  // in the history of an exited or external CLI run), so Stop converges it to a
  // terminal record instead of failing with "CLI session is not running".
  if (!conversationService.hasSession(sessionId)) {
    await convergeEvictedBackgroundTaskStop(sessionId, taskId)
    return
  }
  if (tracked) tracked.stopRequested = true
  try {
    const response = await conversationService.requestControl(sessionId, {
      subtype: 'stop_task',
      task_id: taskId,
    })
    if (activeNonAgentTasks.get(sessionId)?.get(taskId) !== tracked) return
    if (response?.reason === 'not_found') {
      await convergeEvictedBackgroundTaskStop(sessionId, taskId)
    } else if (tracked && !tracked.localStopConfirmed &&
      activeNonAgentTasks.get(sessionId)?.get(taskId) === tracked) {
      tracked.localStopConfirmed = true
      tracked.terminalStatus = 'stopped'
      await emitAuthoritativeNonAgentStopped(sessionId, tracked)
    }
  } catch (error) {
    reportBackgroundTaskStopFailure(sessionId, ws, taskId, error)
  }
}

/**
 * Stop a tracked background shell task without an originating socket, for a
 * whole-session Stop. Failures are logged rather than answered to one client,
 * and a late `not_found` is converged to a terminal bookend just like the
 * panel's per-task Stop.
 */
function stopTrackedBackgroundTask(sessionId: string, taskId: string): void {
  const task = activeNonAgentTasks.get(sessionId)?.get(taskId)
  if (!task || task.stopRequested || task.localStopConfirmed) return
  task.stopRequested = true
  void migrationMaintenance.track(conversationService
    .requestControl(sessionId, { subtype: 'stop_task', task_id: taskId })
    .then((response) => {
      if (activeNonAgentTasks.get(sessionId)?.get(taskId) !== task) return
      if (response?.reason === 'not_found') {
        return convergeEvictedBackgroundTaskStop(sessionId, taskId)
      }
      if (!task.localStopConfirmed && activeNonAgentTasks.get(sessionId)?.get(taskId) === task) {
        task.localStopConfirmed = true
        task.terminalStatus = 'stopped'
        return emitAuthoritativeNonAgentStopped(sessionId, task)
      }
    })
    .catch((error) => {
      console.warn(
        `[WS] Failed to stop background task ${taskId} for session ${sessionId}:`,
        error,
      )
    }))
}

function stopLateNonAgentTaskIfRequested(
  sessionId: string,
  lifecycle: CliBackgroundTaskLifecycle | null,
): void {
  if (!lifecycle?.running || isAgentTaskType(lifecycle.taskType) ||
    !nonAgentStopRequestedSessions.has(sessionId) || runtimeExitStoppedSessions.has(sessionId)) return
  const task = activeNonAgentTasks.get(sessionId)?.get(lifecycle.taskId)
  if (!task || task.stopRequested) return
  if (!conversationService.hasSession(sessionId)) {
    runtimeExitStoppedSessions.add(sessionId)
    runtimeExitFailedSessions.add(sessionId)
    void emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId, 'failed')
    return
  }
  const stoppedTurn = activeUserTurns.get(sessionId)
  stopTrackedBackgroundTask(sessionId, lifecycle.taskId)
  // A queued shell start can arrive after the original Stop's task snapshot.
  // Its fallback belongs to that Stop, never to a newly admitted user turn.
  setTimeout(() => {
    const currentTurn = activeUserTurns.get(sessionId)
    if (migrationMaintenance.isActive || !nonAgentStopRequestedSessions.has(sessionId) ||
      (currentTurn && currentTurn !== stoppedTurn) || currentTurn?.replacementAfterStop ||
      activeNonAgentTasks.get(sessionId)?.get(task.taskId) !== task ||
      task.localStopConfirmed || !conversationService.hasSession(sessionId)) return
    forceStopSharedRuntimeForAgentCancellation(sessionId)
    void emitAuthoritativeStoppedForActiveAgents(sessionId)
  }, 3_000)
}

/**
 * The CLI evicts a shell task the turn after it terminates (and a process
 * restart clears the registry outright), so a Stop that lands late is
 * answered with `not_found`. Persist that terminal state before dropping
 * local tracking and sending the terminal notification
 * clients need to converge an entry they still show as running. Reporting
 * `No task found with ID` here only re-arms the stop button for a task that
 * can never be stopped again.
 */
function convergeEvictedBackgroundTaskStop(sessionId: string, taskId: string): Promise<boolean> {
  let tracked = activeNonAgentTasks.get(sessionId)?.get(taskId)
  if (!tracked) {
    tracked = { taskId, toolUseId: taskId }
    let tasks = activeNonAgentTasks.get(sessionId)
    if (!tasks) {
      tasks = new Map()
      activeNonAgentTasks.set(sessionId, tasks)
    }
    tasks.set(taskId, tracked)
  }
  if (!tracked.localStopConfirmed || !tracked.terminalStatus) {
    tracked.terminalStatus = 'stopped'
    tracked.terminalMessage = true
  }
  tracked.localStopConfirmed = true
  return emitAuthoritativeNonAgentStopped(sessionId, tracked)
}

const AGENT_STOP_CONTROL_TIMEOUT_MS = 3_000
const AUTHORITATIVE_STOP_PERSIST_ATTEMPTS = 3
const AUTHORITATIVE_STOP_PERSIST_TIMEOUT_MS = 1_000
const AGENT_STOP_FINALIZATION_RETRY_DELAYS_MS = [250, 500] as const

async function requestStopTrackedAgentTask(
  sessionId: string,
  task: ActiveAgentTaskState,
  ws?: SessionConnection,
): Promise<void> {
  const current = activeAgentTasks.get(sessionId)?.get(task.taskId)
  if (!current) return
  current.stopIntent = true
  if (current.stopRequested) {
    if (!conversationService.hasSession(sessionId)) {
      current.localStopConfirmed = true
      await emitAuthoritativeAgentStopped(sessionId, current, ws)
    }
    return
  }

  clearAgentStopFinalizationRetry(current)
  current.finalizationRetryCount = 0
  current.stopFailureMessage = undefined
  current.stopRequested = true
  if (current.localStopConfirmed) {
    await emitAuthoritativeAgentStopped(sessionId, current, ws)
    return
  }

  // Start strict remote cancellation immediately instead of waiting for the
  // CLI control channel. The CLI stop closes the local poller; the archive
  // result remains the authority for whether a remote Agent is terminal.
  const remoteArchiveAttempt = current.taskType === 'remote_agent'
    ? ensureRemoteAgentArchive(sessionId, current)
    : undefined

  if (!conversationService.hasSession(sessionId)) {
    current.localStopConfirmed = true
    await emitAuthoritativeAgentStopped(sessionId, current, ws)
    return
  }

  let controlError: unknown
  try {
    await conversationService.requestControl(sessionId, {
      subtype: 'stop_task',
      task_id: current.taskId,
    }, AGENT_STOP_CONTROL_TIMEOUT_MS)
  } catch (error) {
    controlError = error
  }

  const latest = activeAgentTasks.get(sessionId)?.get(current.taskId)
  if (latest !== current) return
  if (controlError === undefined || !conversationService.hasSession(sessionId)) {
    current.localStopConfirmed = true
  }

  if (current.taskType === 'remote_agent') {
    // A force-kill or a newer retry may have replaced this archive attempt.
    if (current.remoteArchive !== remoteArchiveAttempt) return
    const finalized = await emitAuthoritativeAgentStopped(sessionId, current, ws)
    if (
      !finalized &&
      !current.localStopConfirmed &&
      shouldForceStopLatchedAgent(sessionId) &&
      activeAgentTasks.get(sessionId)?.get(current.taskId) === current &&
      conversationService.hasSession(sessionId)
    ) {
      forceStopSharedRuntimeForAgentCancellation(sessionId)
      current.localStopConfirmed = true
    }
    return
  }

  if (current.localStopConfirmed) {
    await emitAuthoritativeAgentStopped(sessionId, current, ws)
    return
  }

  if (
    shouldForceStopLatchedAgent(sessionId) &&
    conversationService.hasSession(sessionId)
  ) {
    forceStopSharedRuntimeForAgentCancellation(sessionId)
    current.localStopConfirmed = true
    await emitAuthoritativeAgentStopped(sessionId, current, ws)
    return
  }

  current.stopRequested = false
  reportAgentStopFailure(sessionId, ws, current, controlError)
}

function shouldForceStopLatchedAgent(sessionId: string): boolean {
  return agentStopRequestedSessions.has(sessionId) &&
    activeUserTurns.get(sessionId)?.replacementAfterStop !== true
}

function ensureRemoteAgentArchive(
  sessionId: string,
  task: ActiveAgentTaskState,
): Promise<boolean> {
  if (task.taskType !== 'remote_agent') return Promise.resolve(true)
  if (task.remoteArchive) return task.remoteArchive
  if (!task.remoteSessionId) {
    task.remoteArchiveError = 'Remote session id is missing'
    console.warn(`[WS] Cannot archive remote Agent ${task.taskId} for ${sessionId}: ${task.remoteArchiveError}`)
    task.remoteArchive = Promise.resolve(false)
    return task.remoteArchive
  }

  task.remoteArchiveError = undefined
  task.remoteArchive = archiveRemoteSession(task.remoteSessionId, { timeoutMs: 1_500 })
    .then(() => true)
    .catch((error) => {
      task.remoteArchiveError = error instanceof Error ? error.message : String(error)
      console.warn(
        `[WS] Failed to archive remote Agent ${task.taskId} for ${sessionId}: ${task.remoteArchiveError}`,
      )
      return false
    })
  return task.remoteArchive
}

function reportBackgroundTaskStopFailure(
  sessionId: string,
  ws: SessionConnection | undefined,
  taskId: string,
  error: unknown,
): void {
  const message = error instanceof Error ? error.message : String(error)
  console.warn(
    `[WS] Failed to stop background task ${taskId} for ${sessionId}: ${message}`,
  )
  const payload: ServerMessage = {
    type: 'background_task_stop_failed',
    taskId,
    message,
  }
  if (ws && activeSessions.get(sessionId)?.has(ws)) {
    sendMessage(ws, payload)
    return
  }
  for (const client of activeSessions.get(sessionId) ?? []) {
    sendMessage(client, payload)
  }
}

function reportAgentStopFailure(
  sessionId: string,
  _ws: SessionConnection | undefined,
  task: ActiveAgentTaskState,
  error: unknown,
): void {
  task.stopFailureMessage = error instanceof Error ? error.message : String(error)
  // Every renderer that issued a concurrent Stop has optimistic local state.
  // Broadcast Agent failures session-wide so no secondary view remains stuck
  // in Stopping while the first request owns the shared finalization attempt.
  reportBackgroundTaskStopFailure(sessionId, undefined, task.taskId, error)
}

function replayAgentStopFailures(
  ws: SessionConnection,
  sessionId: string,
): void {
  for (const task of activeAgentTasks.get(sessionId)?.values() ?? []) {
    if (!task.stopFailureMessage) continue
    sendMessage(ws, {
      type: 'background_task_stop_failed',
      taskId: task.taskId,
      message: task.stopFailureMessage,
    })
  }
}


function scheduleAgentStopFinalizationRetry(
  sessionId: string,
  task: ActiveAgentTaskState,
): void {
  if (migrationMaintenance.isActive) return
  if (!task.localStopConfirmed || task.finalizationRetryTimer !== undefined) return
  const delayMs = AGENT_STOP_FINALIZATION_RETRY_DELAYS_MS[task.finalizationRetryCount]
  if (delayMs !== undefined) {
    task.finalizationRetryCount += 1
    task.finalizationRetryTimer = setTimeout(() => {
      task.finalizationRetryTimer = undefined
      const current = activeAgentTasks.get(sessionId)?.get(task.taskId)
      if (
        current !== task ||
        !current.stopIntent ||
        !current.localStopConfirmed ||
        current.bookendPending
      ) {
        return
      }
      current.stopFailureMessage = undefined
      void migrationMaintenance.track(emitAuthoritativeAgentStopped(sessionId, current))
    }, delayMs)
    if (typeof task.finalizationRetryTimer === 'object') {
      task.finalizationRetryTimer.unref?.()
    }
  }
  scheduleDisconnectedSessionCleanupIfIdle(sessionId)
}

function stopLateAgentTaskIfRequested(
  sessionId: string,
  lifecycle: CliBackgroundTaskLifecycle | null,
): void {
  if (
    !lifecycle?.running ||
    !isAgentTaskType(lifecycle.taskType) ||
    !agentStopRequestedSessions.has(sessionId)
  ) {
    return
  }
  const task = activeAgentTasks.get(sessionId)?.get(lifecycle.taskId)
  // The output callback that observes a late task is not necessarily the
  // client that clicked Stop. Omit a socket so failures broadcast to every
  // connected view and each renderer can clear its optimistic Stopping state.
  if (task) void requestStopTrackedAgentTask(sessionId, task)
}

function closeLateNonAgentTaskAfterRuntimeExit(
  sessionId: string,
  lifecycle: CliBackgroundTaskLifecycle | null,
): void {
  if (
    !lifecycle?.running ||
    isAgentTaskType(lifecycle.taskType) ||
    !runtimeExitStoppedSessions.has(sessionId)
  ) {
    return
  }
  void emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)
}

function emitAuthoritativeAgentStopped(
  sessionId: string,
  task: ActiveAgentTaskState,
  ws?: SessionConnection,
): Promise<boolean> {
  const current = activeAgentTasks.get(sessionId)?.get(task.taskId)
  if (!current) return Promise.resolve(false)
  if (sessionClearInProgress.has(sessionId)) return Promise.resolve(false)
  if (current.finalization) return current.finalization
  if (current.bookendPending) return Promise.resolve(false)
  current.bookendPending = true

  const finalization = migrationMaintenance.track((async (): Promise<boolean> => {
    const remoteArchiveAttempt = current.taskType === 'remote_agent'
      ? ensureRemoteAgentArchive(sessionId, current)
      : undefined
    const stopConfirmed = remoteArchiveAttempt
      ? await remoteArchiveAttempt
      : true

    if (activeAgentTasks.get(sessionId)?.get(current.taskId) !== current) return false
    if (
      remoteArchiveAttempt &&
      current.remoteArchive !== remoteArchiveAttempt
    ) {
      current.bookendPending = false
      return false
    }

    if (!stopConfirmed) {
      current.bookendPending = false
      current.stopRequested = false
      current.remoteArchive = undefined
      reportAgentStopFailure(
        sessionId,
        ws,
        current,
        new Error(current.remoteArchiveError ?? 'Remote Agent stop could not be confirmed'),
      )
      scheduleAgentStopFinalizationRetry(sessionId, current)
      return false
    }

    if (current.taskType === 'remote_agent') {
      current.localStopConfirmed = true
    }

    const cliMsg = {
      type: 'system',
      subtype: 'task_notification',
      task_id: current.taskId,
      tool_use_id: current.toolUseId,
      task_type: current.taskType,
      ...(current.description ? { description: current.description } : {}),
      ...(current.ownerAgentId ? { owner_agent_id: current.ownerAgentId } : {}),
      status: 'stopped',
      summary: current.description
        ? `${current.description} stopped`
        : 'Background Agent stopped',
      timestamp: new Date().toISOString(),
    }

    let persisted = false
    for (let attempt = 0; attempt < AUTHORITATIVE_STOP_PERSIST_ATTEMPTS; attempt++) {
      if (
        sessionClearInProgress.has(sessionId) ||
        activeAgentTasks.get(sessionId)?.get(current.taskId) !== current
      ) {
        current.bookendPending = false
        return false
      }
      const persistence = persistCliTaskNotification(sessionId, cliMsg, {
        propagateFailure: true,
        timeoutMs: AUTHORITATIVE_STOP_PERSIST_TIMEOUT_MS,
      })
      if (!persistence) {
        persisted = true
        break
      }
      try {
        await persistence
        persisted = true
        break
      } catch {
        // The persistence cache drops rejected writes, so the next bounded
        // attempt performs a real retry rather than awaiting the same promise.
      }
    }

    if (activeAgentTasks.get(sessionId)?.get(current.taskId) !== current) return false
    if (!persisted) {
      current.bookendPending = false
      current.stopRequested = false
      reportAgentStopFailure(
        sessionId,
        ws,
        current,
        new Error('Agent stopped, but its terminal state could not be saved'),
      )
      scheduleAgentStopFinalizationRetry(sessionId, current)
      return false
    }

    current.stopFailureMessage = undefined
    markTaskAuthoritativelyStopped(sessionId, current.taskId)
    untrackCliBackgroundTask(sessionId, current.taskId)
    forwardCliMessageToSessionClients(sessionId, cliMsg)
    scheduleDisconnectedSessionCleanupIfIdle(sessionId)
    return true
  })()).catch((error): boolean => {
    if (activeAgentTasks.get(sessionId)?.get(current.taskId) !== current) return false
    current.bookendPending = false
    current.stopRequested = false
    reportAgentStopFailure(sessionId, ws, current, error)
    scheduleAgentStopFinalizationRetry(sessionId, current)
    return false
  })

  current.finalization = finalization
  void finalization.then(() => {
    if (current.finalization === finalization) current.finalization = undefined
  })
  return finalization
}

function resumeAgentFinalizationAfterFailedClear(
  sessionId: string,
  tasks: ActiveAgentTaskState[],
): void {
  const pendingFinalizations = tasks.flatMap((task) =>
    task.finalization ? [task.finalization] : [])
  void migrationMaintenance.track(Promise.allSettled(pendingFinalizations).then(() => {
    for (const task of tasks) {
      const current = activeAgentTasks.get(sessionId)?.get(task.taskId)
      if (current !== task) continue
      clearAgentStopFinalizationRetry(current)
      current.stopIntent = true
      current.stopRequested = true
      current.localStopConfirmed = true
      current.bookendPending = false
      current.stopFailureMessage = undefined
      void emitAuthoritativeAgentStopped(sessionId, current)
    }
  }))
}

function emitAuthoritativeStoppedForActiveAgents(sessionId: string): Promise<boolean[]> {
  const tasks = [...(activeAgentTasks.get(sessionId)?.values() ?? [])]
  return Promise.all(tasks.map((task) => {
    task.stopIntent = true
    task.stopRequested = true
    task.localStopConfirmed = true
    return emitAuthoritativeAgentStopped(sessionId, task)
  }))
}

function emitAuthoritativeNonAgentStopped(
  sessionId: string,
  task: ActiveNonAgentTaskState,
): Promise<boolean> {
  if (activeNonAgentTasks.get(sessionId)?.get(task.taskId) !== task ||
    sessionClearInProgress.has(sessionId)) return Promise.resolve(false)
  if (task.finalization) return task.finalization
  clearAgentStopFinalizationRetry(task)
  task.localStopConfirmed = true
  task.terminalStatus ??= 'stopped'
  const status = task.terminalStatus
  const cliMsg = {
    type: 'system',
    subtype: 'task_notification',
    task_id: task.taskId,
    tool_use_id: task.toolUseId,
    ...(task.taskType ? { task_type: task.taskType } : {}),
    ...(task.description ? { description: task.description } : {}),
    ...(task.ownerAgentId ? { owner_agent_id: task.ownerAgentId } : {}),
    status,
    ...(task.terminalMessage
      ? { message: task.terminalSummary ?? `${task.description ?? 'Background task'} ${status}` }
      : {}),
    summary: task.terminalSummary ?? `${task.description ?? 'Background task'} ${status}`,
    timestamp: new Date().toISOString(),
  }
  const finalization = migrationMaintenance.track((async () => {
    for (let attempt = 0; attempt < AUTHORITATIVE_STOP_PERSIST_ATTEMPTS; attempt++) {
      if (activeNonAgentTasks.get(sessionId)?.get(task.taskId) !== task ||
        sessionClearInProgress.has(sessionId)) return false
      try {
        await (persistCliTaskNotification(sessionId, cliMsg, {
          propagateFailure: true,
          timeoutMs: AUTHORITATIVE_STOP_PERSIST_TIMEOUT_MS,
        }) ?? Promise.resolve())
        if (activeNonAgentTasks.get(sessionId)?.get(task.taskId) !== task ||
          sessionClearInProgress.has(sessionId)) return false
        task.stopFailureMessage = undefined
        markTaskAuthoritativelyStopped(sessionId, task.taskId)
        untrackCliBackgroundTask(sessionId, task.taskId)
        forwardCliMessageToSessionClients(sessionId, cliMsg)
        scheduleDisconnectedSessionCleanupIfIdle(sessionId)
        return true
      } catch {
        // A rejected write is evicted from the cache so each attempt retries it.
      }
    }
    if (activeNonAgentTasks.get(sessionId)?.get(task.taskId) !== task ||
      sessionClearInProgress.has(sessionId)) return false
    task.stopFailureMessage = 'Background task ended, but its terminal state could not be saved'
    sendToSession(sessionId, {
      type: 'background_task_stop_failed',
      taskId: task.taskId,
      message: task.stopFailureMessage,
    })
    const retryCount = task.finalizationRetryCount ?? 0
    const delay = AGENT_STOP_FINALIZATION_RETRY_DELAYS_MS[retryCount]
    if (delay !== undefined && !migrationMaintenance.isActive) {
      task.finalizationRetryCount = retryCount + 1
      task.finalizationRetryTimer = setTimeout(() => {
        task.finalizationRetryTimer = undefined
        if (!migrationMaintenance.isActive) void emitAuthoritativeNonAgentStopped(sessionId, task)
      }, delay)
      if (typeof task.finalizationRetryTimer === 'object') task.finalizationRetryTimer.unref?.()
    }
    scheduleDisconnectedSessionCleanupIfIdle(sessionId)
    return false
  })())
  task.finalization = finalization
  void finalization.then(() => {
    if (task.finalization === finalization) task.finalization = undefined
  })
  return finalization
}

function emitStoppedForNonAgentTasksAfterRuntimeExit(
  sessionId: string,
  status: 'stopped' | 'failed' = 'failed',
): Promise<void[]> {
  if (status === 'failed') runtimeExitFailedSessions.add(sessionId)
  const tasks = [...(activeNonAgentTasks.get(sessionId)?.values() ?? [])]
  return Promise.all(tasks.map(async (task) => {
    if (!task.localStopConfirmed || !task.terminalStatus) {
      task.terminalStatus = status
      task.terminalSummary = status === 'failed'
        ? `${task.description ?? task.taskId}: runtime connection lost; task completion could not be confirmed`
        : `${task.description ?? task.taskId} stopped because the runtime exited`
    }
    task.localStopConfirmed = true
    await emitAuthoritativeNonAgentStopped(sessionId, task)
  }))
}

async function stopAgentsForSessionClear(
  sessionId: string,
  tasks: ActiveAgentTaskState[],
): Promise<boolean[]> {
  return Promise.all(tasks.map(async (task) => {
    if (task.taskType === 'local_agent') return true
    if (!task.remoteSessionId) {
      console.warn(
        `[WS] Cannot archive remote Agent ${task.taskId} for ${sessionId}: Remote session id is missing`,
      )
      return false
    }

    for (let attempt = 0; attempt <= AGENT_STOP_FINALIZATION_RETRY_DELAYS_MS.length; attempt++) {
      const archived = await ensureRemoteAgentArchive(sessionId, task)
      if (archived) return true

      task.remoteArchive = undefined
      const retryDelayMs = AGENT_STOP_FINALIZATION_RETRY_DELAYS_MS[attempt]
      if (retryDelayMs === undefined) break
      await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs))
    }
    return false
  }))
}


function closeStoppedAgentsAfterRuntimeExit(sessionId: string, cliMsg: any): void {
  if (
    cliMsg?.type === 'result' &&
    cliMsg.is_error &&
    !conversationService.hasSession(sessionId)
  ) {
    // A vanished runtime cannot deliver further task results. Record failed
    // shell outcomes instead of claiming their process termination was confirmed;
    // even without a user Stop, reconnects must not rehydrate ghost Running tasks.
    runtimeExitStoppedSessions.add(sessionId)
    runtimeExitFailedSessions.add(sessionId)
    void emitAuthoritativeStoppedForActiveAgents(sessionId)
    void emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId, 'failed')
  }
}

// ============================================================================
// Title generation
// ============================================================================

type TitleGenerationPhase = 'user-message' | 'turn-complete'

const TITLE_STATE_HISTORY_RETRY_DELAYS_MS = [10, 40]

/**
 * Title bookkeeping only needs to know whether the session already has a custom
 * title or transcript messages. Startup's placeholder replacement and /clear
 * rewrite the transcript, so a strict metadata read running concurrently can
 * report HISTORY_CHANGED; that optional lookup must not fail the user's turn.
 * Retry briefly, then continue as a fresh session: saveAiTitle re-checks for a
 * custom title before it writes, so this never replaces one. Any other error
 * still fails the turn.
 */
async function readTitleStateMetadata(
  sessionId: string,
): Promise<{ hasCustomTitle: boolean; hasExistingTranscript: boolean }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const hasCustomTitle = !!(await sessionService.getCustomTitle(sessionId))
      const launchInfo = hasCustomTitle
        ? null
        : await sessionService.getSessionLaunchInfo(sessionId)
      return {
        hasCustomTitle,
        hasExistingTranscript: (launchInfo?.transcriptMessageCount ?? 0) > 0,
      }
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'HISTORY_CHANGED')) throw error
      const delayMs = TITLE_STATE_HISTORY_RETRY_DELAYS_MS[attempt]
      if (delayMs === undefined) {
        console.info(`[Title] ${sessionId} transcript kept changing; continuing without title metadata`)
        return { hasCustomTitle: false, hasExistingTranscript: false }
      }
      await new Promise(resolve => setTimeout(resolve, delayMs))
    }
  }
}

function triggerTitleGeneration(
  ws: SessionConnection,
  sessionId: string,
  phase: TitleGenerationPhase,
  completedTurnCount?: number,
): void | Promise<void> {
  const state = sessionTitleState.get(sessionId)
  if (!state || state.hasCustomTitle || state.hasExistingTranscript) return
  if (migrationMaintenance.isActive) return
  // Titles summarize cumulative input. Once it includes a private turn, later
  // refreshes must remain in memory even if retention is enabled again.
  state.persistTitleSource &&= sessionService.shouldPersistSession()
  const persist = state.persistTitleSource

  const count = phase === 'turn-complete'
    ? completedTurnCount ?? state.userMessageCount
    : state.userMessageCount

  if (phase === 'user-message') {
    if (count !== 1) return
    const key = 'placeholder:1'
    if (state.startedGenerationKeys.has(key)) return
    state.startedGenerationKeys.add(key)

    return migrationMaintenance.track((async () => {
      try {
        const text = state.firstUserMessage
        const placeholder = deriveTitle(text)
        if (placeholder) {
          const saved = await saveAiTitle(sessionId, placeholder, persist)
          if (!saved) {
            state.hasCustomTitle = true
            return
          }
          sendSessionTitleUpdated(ws, sessionId, placeholder)
        }
      } catch (err) {
        console.error(`[Title] Failed to derive title for ${sessionId}:`, err)
      }
    })())
  }

  // Generate polished titles after assistant output completes on turn 1 and 3.
  if (count !== 1 && count !== 3) return
  const key = `complete:${count}`
  if (state.startedGenerationKeys.has(key)) return
  state.startedGenerationKeys.add(key)

  const text = buildConversationTitleInput(state.completedTurns)
  const runtimeProviderId = runtimeOverrides.get(sessionId)?.providerId
  const generationSeq = ++state.generationSeq

  void migrationMaintenance.track((async () => {
    try {
      const responseLanguage = await getResponseLanguageSetting()
      const titleLanguagePreference = resolveTitleLanguagePreference(
        state.firstUserMessage,
        responseLanguage,
      )
      const aiTitle = await generateTitle(
        text,
        runtimeProviderId,
        titleLanguagePreference,
        sessionId,
      )
      if (generationSeq !== state.generationSeq) return
      if (aiTitle) {
        const saved = await saveAiTitle(sessionId, aiTitle, persist && state.persistTitleSource)
        if (!saved) {
          state.hasCustomTitle = true
          return
        }
        sendSessionTitleUpdated(ws, sessionId, aiTitle)
      }
    } catch (err) {
      console.error(`[Title] Failed to generate title for ${sessionId}:`, err)
    }
  })())
}

async function getResponseLanguageSetting(): Promise<string | undefined> {
  const userSettings = await settingsService.getUserSettings().catch(() => undefined)
  return typeof userSettings?.language === 'string'
    ? userSettings.language
    : undefined
}

function sendSessionTitleUpdated(
  fallbackWs: SessionConnection,
  sessionId: string,
  title: string,
): void {
  const payload: ServerMessage = { type: 'session_title_updated', sessionId, title }
  const clients = activeSessions.get(sessionId)
  if (!clients?.size) {
    sendMessage(fallbackWs, payload)
    return
  }
  for (const client of clients) {
    sendMessage(client, payload)
  }
}

function bindTitleSessionOutput(
  ws: SessionConnection,
  sessionId: string,
  activeTurn: ActiveUserTurnState,
  shouldProcess: () => boolean,
): () => void {
  const callback = (cliMsg: any) => {
    const runtimeExit = isRuntimeExitResult(sessionId, cliMsg)
    const interruptedResult = !runtimeExit && consumeInterruptedTurnResult(sessionId, cliMsg)
    acknowledgeActiveTurnReplay(sessionId, cliMsg)
    if (belongsToEarlierInput(sessionId, activeTurn, cliMsg) &&
      !(interruptedResult && activeTurn.cancelled && activeTurn.collaborationAck)) return
    if (
      activeUserTurns.get(sessionId) !== activeTurn ||
      activeTurn.cancelled
    ) {
      if (cliMsg?.type === 'result') {
        const stillOwnsTurn = activeUserTurns.get(sessionId) === activeTurn
        if (
          !stillOwnsTurn ||
          !interruptedResult ||
          !pendingInterruptedTurnResults.has(sessionId)
        ) {
          conversationService.removeOutputCallback(sessionId, callback)
        }
      }
      return
    }
    if (!runtimeExit && (activeTurn.replacementAfterStop || interruptedResult)) return
    if (!shouldProcess() && !(cliMsg?.type === 'result' && cliMsg?.is_error)) {
      return
    }

    appendAssistantTextForTitle(sessionId, cliMsg)

    if (cliMsg?.type === 'result') {
      conversationService.removeOutputCallback(sessionId, callback)
      const completedTurnCount = completeActiveTitleTurn(sessionId)
      if (!cliMsg.is_error) {
        triggerTitleGeneration(ws, sessionId, 'turn-complete', completedTurnCount ?? undefined)
      }
    }
  }

  conversationService.onOutput(sessionId, callback)
  return () => conversationService.removeOutputCallback(sessionId, callback)
}

function appendAssistantTextForTitle(sessionId: string, cliMsg: any): void {
  const state = sessionTitleState.get(sessionId)
  const activeTurn = state?.activeTurn
  if (!state || !activeTurn) return
  state.persistTitleSource &&= sessionService.shouldPersistSession()

  const streamText = extractAssistantStreamTextForTitle(cliMsg)
  if (streamText) {
    activeTurn.assistantText = `${activeTurn.assistantText ?? ''}${streamText}`
    return
  }

  const assistantText = extractAssistantMessageTextForTitle(cliMsg)
  if (assistantText) {
    activeTurn.assistantText = activeTurn.assistantText
      ? `${activeTurn.assistantText}\n${assistantText}`
      : assistantText
    return
  }

  if (
    cliMsg?.type === 'result' &&
    !cliMsg.is_error &&
    !activeTurn.assistantText &&
    typeof cliMsg.result === 'string'
  ) {
    activeTurn.assistantText = cliMsg.result
  }
}



function completeActiveTitleTurn(sessionId: string): number | null {
  const state = sessionTitleState.get(sessionId)
  const activeTurn = state?.activeTurn
  if (!state || !activeTurn) return null

  state.completedTurns.push({
    userText: activeTurn.userText,
    assistantText: activeTurn.assistantText?.trim(),
  })
  state.activeTurn = undefined
  return activeTurn.count
}

function discardActiveTitleTurn(sessionId: string, count: number | null): void {
  if (count === null) return
  const state = sessionTitleState.get(sessionId)
  if (state?.activeTurn?.count === count) {
    state.activeTurn = undefined
  }
}

// ============================================================================
// CLI message translation
// ============================================================================


/** Per-session state for correlating raw stream events with buffered messages. */

const sessionStreamStates = new Map<string, SessionStreamState>()

function getStreamState(sessionId: string): SessionStreamState {
  let state = sessionStreamStates.get(sessionId)
  if (!state) {
    state = {
      streamedAssistantMessageIds: new Set(),
      unidentifiedStreamScopes: new Set(),
      activeMessageIdsByScope: new Map(),
      activeBlockScopesByIndex: new Map(),
      activeBlockTypes: new Map(),
      activeToolBlocks: new Map(),
      pendingLocalCommand: undefined,
      pendingToolBlocks: new Map(),
      toolParentUseIds: new Map(),
      lastApiError: undefined,
    }
    sessionStreamStates.set(sessionId, state)
  }
  return state
}

function isAgentRunStreamMessage(
  message: ServerMessage,
): message is AgentRunStreamMessage {
  return message.type === 'content_start' ||
    message.type === 'content_delta' ||
    message.type === 'tool_use_complete' ||
    message.type === 'tool_result' ||
    message.type === 'thinking' ||
    message.type === 'status' ||
    message.type === 'api_retry' ||
    message.type === 'streaming_fallback' ||
    message.type === 'error'
}

function translateAgentRunMessage(
  cliMsg: any,
  sessionId: string,
): ServerMessage[] {
  const runAgentId = typeof cliMsg.run_agent_id === 'string'
    ? cliMsg.run_agent_id.trim()
    : ''
  const streamId = typeof cliMsg.stream_id === 'string'
    ? cliMsg.stream_id.trim()
    : ''
  const targetAgentId = typeof cliMsg.target_agent_id === 'string'
    ? cliMsg.target_agent_id.trim()
    : ''
  const targetAgentScopeId = typeof cliMsg.target_agent_scope_id === 'string'
    ? cliMsg.target_agent_scope_id.trim()
    : ''
  if (!runAgentId || !streamId || !targetAgentId) return []

  const route = {
    runAgentId,
    streamId,
    targetAgentId,
    ...(targetAgentScopeId ? { targetAgentScopeId } : {}),
  }
  const streamSessionId = `${sessionId}\u0000agent-run:${streamId}`

  if (cliMsg.event_kind === 'complete') {
    sessionStreamStates.delete(streamSessionId)
    return [{
      type: 'agent_run_event',
      ...route,
      event: { type: 'status', state: 'idle' },
    }]
  }
  if (cliMsg.event_kind === 'cancelled') {
    sessionStreamStates.delete(streamSessionId)
    return [
      {
        type: 'agent_run_event',
        ...route,
        event: { type: 'streaming_fallback', cause: 'stream_retry' },
      },
      {
        type: 'agent_run_event',
        ...route,
        event: { type: 'status', state: 'idle' },
      },
    ]
  }
  if (cliMsg.event_kind === 'error') {
    sessionStreamStates.delete(streamSessionId)
    return [{
      type: 'agent_run_event',
      ...route,
      event: {
        type: 'error',
        message: typeof cliMsg.error === 'string' ? cliMsg.error : 'Agent run failed',
        code: 'AGENT_RUN_ERROR',
      },
    }]
  }
  if (cliMsg.event_kind !== 'message' || !cliMsg.message) return []

  return translateCliMessage(cliMsg.message, streamSessionId)
    .filter(isAgentRunStreamMessage)
    .map(event => ({ type: 'agent_run_event', ...route, event }))
}

/** Clean up stream state when session disconnects */
function cleanupStreamState(sessionId: string) {
  sessionStreamStates.delete(sessionId)
  const agentPrefix = `${sessionId}\u0000agent-run:`
  for (const key of sessionStreamStates.keys()) {
    if (key.startsWith(agentPrefix)) sessionStreamStates.delete(key)
  }
}

function cleanupSessionRuntimeState(
  sessionId: string,
  options?: { preserveRetryableAgentStops?: boolean },
) {
  mobileActivityClock.delete(sessionId)
  cancelSessionDisconnectWatcher(sessionId)
  startupDeferredDisconnectCleanups.delete(sessionId)
  clearBackgroundTaskDisconnectCeiling(sessionId)
  clearSessionTurnObserver(sessionId)
  clearAgentRuntimeState(sessionId, {
    preserveRetryableStops: options?.preserveRetryableAgentStops,
  })
  cleanupStreamState(sessionId)
  sessionSlashCommands.delete(sessionId)
  sessionTitleState.delete(sessionId)
  runtimeOverrides.delete(sessionId)
  cliRuntimeOverrides.delete(sessionId)
  deferredCliRuntimeRestarts.delete(sessionId)
  rejectedCliRuntimeConfigs.delete(sessionId)
  strictCollaborationRuntimeSessions.delete(sessionId)
  rejectedRuntimeConfigs.delete(sessionId)
  activeUserTurns.get(sessionId)?.localController?.abort()
  activeUserTurns.delete(sessionId)
  forgetRuntimeInput(sessionId)
  activeCliRuns.delete(sessionId)
  cliRunsAwaitingBackgroundTasks.delete(sessionId)
  sessionStopRequested.delete(sessionId)
  pendingInterruptedTurnResults.delete(sessionId)
  terminalSessionChatStates.delete(sessionId)
  legacyQueuedSessionChats.delete(sessionId)
  interruptedSessionChats.delete(sessionId)
  deferredRuntimeRestarts.delete(sessionId)
  deferredPermissionModes.delete(sessionId)
  runtimeTransitionPromises.delete(sessionId)
  planApprovalTransitions.delete(sessionId)
  sessionStartupPromises.delete(sessionId)
  lastResolvedStartupWorkDirs.delete(sessionId)
  taskNotificationPersistence.delete(sessionId)
  clearPrewarmState(sessionId)
}

function getPrewarmIdleTimeoutMs(): number {
  const raw = process.env.CC_HAHA_PREWARM_IDLE_TIMEOUT_MS
  if (!raw) return DEFAULT_PREWARM_IDLE_TIMEOUT_MS
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : DEFAULT_PREWARM_IDLE_TIMEOUT_MS
}

function clearPrewarmState(sessionId: string) {
  prewarmPendingSessions.delete(sessionId)
  prewarmedSessions.delete(sessionId)
  const timer = prewarmIdleTimers.get(sessionId)
  if (timer) {
    clearTimeout(timer)
    prewarmIdleTimers.delete(sessionId)
  }
}

function markPrewarmed(sessionId: string) {
  if (migrationMaintenance.isActive) return
  prewarmedSessions.add(sessionId)
  const timeoutMs = getPrewarmIdleTimeoutMs()
  if (timeoutMs === 0) return

  const existingTimer = prewarmIdleTimers.get(sessionId)
  if (existingTimer) clearTimeout(existingTimer)

  const timer = setTimeout(() => {
    prewarmIdleTimers.delete(sessionId)
    if (!prewarmedSessions.has(sessionId)) return
    const turnActive = hasPendingOrActiveUserTurn(sessionId)
    const hasClients = hasActiveClients(sessionId)
    // Safety guard: never kill a session that has a registered user turn or
    // connected clients. The turn-registered check (not messageSent) covers the
    // CLI-startup window, so a turn racing through startup is protected even if
    // the client has briefly disconnected. The prewarm idle timer is only meant
    // to reclaim truly idle prewarmed sessions — not to interrupt a conversation.
    if (turnActive || hasClients) {
      prewarmedSessions.delete(sessionId)
      return
    }
    console.log(`[WS] Prewarmed session ${sessionId} idle for ${timeoutMs}ms, stopping CLI subprocess`)
    conversationService.stopSession(sessionId)
    prewarmedSessions.delete(sessionId)
  }, timeoutMs)
  prewarmIdleTimers.set(sessionId, timer)
}

function cacheSessionInitMetadata(sessionId: string, cliMsg: any) {
  if (cliMsg?.type !== 'system' || cliMsg.subtype !== 'init') return
  if (typeof cliMsg.cwd === 'string' && cliMsg.cwd.trim()) {
    conversationService.updateSessionWorkDir(sessionId, cliMsg.cwd)
    void migrationMaintenance.track((async () => {
      await sessionService.appendSessionMetadata(sessionId, {
        workDir: cliMsg.cwd,
      })
      await sessionService.deletePlaceholderSessionFiles(sessionId, cliMsg.cwd)
    })())
  }
  if (cliMsg.slash_commands && Array.isArray(cliMsg.slash_commands)) {
    updateSessionSlashCommands(sessionId, cliMsg.slash_commands, { notifyClient: false })
  }
}




function isDuplicateOfLastApiError(
  lastApiError: SessionStreamState['lastApiError'],
  resultMessage: string,
): boolean {
  if (!lastApiError?.message) return false
  if (resultMessage === lastApiError.message) return true
  return (
    resultMessage.includes(lastApiError.message) &&
    /CLI (?:process exited unexpectedly|exited during startup)/i.test(resultMessage)
  )
}


function bindPrewarmMetadataCapture(sessionId: string) {
  for (const msg of conversationService.getRecentSdkMessages(sessionId)) {
    cacheSessionInitMetadata(sessionId, msg)
  }
  if (!conversationService.hasSession(sessionId)) return

  conversationService.clearOutputCallbacks(sessionId)
  conversationService.onOutput(sessionId, (cliMsg) => {
    cacheSessionInitMetadata(sessionId, cliMsg)
  })
}

async function resolveSessionWorkDir(sessionId: string, fallback = os.homedir()): Promise<string> {
  let workDir = fallback
  try {
    const resolved = await sessionService.getSessionWorkDir(sessionId)
    if (resolved) workDir = resolved
    console.log(
      `[WS] resolveSessionWorkDir: sessionId=${sessionId}, resolved workDir=${JSON.stringify(
        resolved,
      )}, will spawn CLI with workDir=${workDir}`,
    )
  } catch (resolveErr) {
    console.warn(
      `[WS] resolveSessionWorkDir: failed to resolve workDir for ${sessionId}, using fallback=${workDir}: ${
        resolveErr instanceof Error ? resolveErr.message : String(resolveErr)
      }`,
    )
  }
  return workDir
}

async function ensureCliSessionStarted(
  ws: SessionConnection,
  sessionId: string,
  reason: 'user_message' | 'prewarm_session',
): Promise<void> {
  // Wait before registering startup; a transition may itself await an existing
  // startup. Registering a startup that waits on that transition would deadlock.
  while (runtimeTransitionPromises.has(sessionId)) {
    await runtimeTransitionPromises.get(sessionId)
  }

  const pendingStartup = sessionStartupPromises.get(sessionId)
  if (pendingStartup) {
    await pendingStartup
    return
  }

  if (conversationService.hasSession(sessionId)) return

  const startupRuntimeVersion = runtimeOverrideVersions.get(sessionId) ?? 0
  sessionStartupRuntimeVersions.set(sessionId, startupRuntimeVersion)

  const startup = (async () => {
    const workDir = await resolveSessionWorkDir(sessionId)
    lastResolvedStartupWorkDirs.set(sessionId, workDir)
    const runtimeSettings = await getRuntimeSettings(sessionId)
    const startupSettings = reason === 'prewarm_session' || hasStoppedTurnBoundary(sessionId) || interruptedSessionChats.has(sessionId)
      ? { ...runtimeSettings, resumeInterruptedTurn: false }
      : runtimeSettings
    const sdkUrl = buildSdkWebSocketUrl(ws, sessionId)
    await sendRepositoryStartupStatus(ws, sessionId, reason)
    console.log(`[WS] Starting CLI for ${sessionId} due to ${reason}`)
    await conversationService.startSession(sessionId, workDir, sdkUrl, startupSettings)
    bindSessionTurnObserver(sessionId)
    runtimeExitStoppedSessions.delete(sessionId)
    runtimeExitFailedSessions.delete(sessionId)
  })()

  sessionStartupPromises.set(sessionId, startup)
  try {
    await startup
  } finally {
    if (sessionStartupPromises.get(sessionId) === startup) {
      sessionStartupPromises.delete(sessionId)
      sessionStartupRuntimeVersions.delete(sessionId)
    }
  }
}

export async function ensureCliSessionStartedForControl(
  sessionId: string,
  requestUrl: URL,
): Promise<void> {
  while (runtimeTransitionPromises.has(sessionId)) {
    await runtimeTransitionPromises.get(sessionId)
  }

  const pendingStartup = sessionStartupPromises.get(sessionId)
  if (pendingStartup) {
    await pendingStartup
    return
  }

  if (conversationService.hasSession(sessionId)) return

  const startupRuntimeVersion = runtimeOverrideVersions.get(sessionId) ?? 0
  sessionStartupRuntimeVersions.set(sessionId, startupRuntimeVersion)

  const startup = (async () => {
    const workDir = await resolveSessionWorkDir(sessionId)
    lastResolvedStartupWorkDirs.set(sessionId, workDir)
    const runtimeSettings = await getRuntimeSettings(sessionId)
    // A control request can arrive through the paired-phone listener, whose
    // host the CLI cannot connect back to (/sdk needs a local, unpaired
    // socket). A client watching this session already knows the local endpoint.
    const watcher = activeSessions.get(sessionId)?.values().next().value as SessionConnection | undefined
    let sdkUrl: URL
    if (watcher) {
      sdkUrl = new URL(buildSdkWebSocketUrl(watcher, sessionId))
    } else {
      const protocol = requestUrl.protocol === 'https:' ? 'wss:' : 'ws:'
      const authority = requestUrl.hostname === '0.0.0.0'
        ? `127.0.0.1${requestUrl.port ? `:${requestUrl.port}` : ''}`
        : requestUrl.host
      sdkUrl = new URL(
        `${protocol}//${authority}/sdk/${encodeURIComponent(sessionId)}`,
      )
      sdkUrl.searchParams.set('token', crypto.randomUUID())
    }

    console.log(`[WS] Starting CLI for ${sessionId} due to agent_message`)
    await conversationService.startSession(
      sessionId,
      workDir,
      sdkUrl.toString(),
      { ...runtimeSettings, resumeInterruptedTurn: false },
    )
    bindSessionTurnObserver(sessionId)
    runtimeExitStoppedSessions.delete(sessionId)
    runtimeExitFailedSessions.delete(sessionId)
  })()

  sessionStartupPromises.set(sessionId, startup)
  try {
    await startup
  } finally {
    if (sessionStartupPromises.get(sessionId) === startup) {
      sessionStartupPromises.delete(sessionId)
      sessionStartupRuntimeVersions.delete(sessionId)
    }
  }
}

export function translateCliMessage(cliMsg: any, sessionId: string): ServerMessage[] {
  if (isAgentRunMessageFrame(cliMsg)) {
    return translateAgentRunMessage(cliMsg, sessionId)
  }
  const streamState = getStreamState(sessionId)
  switch (cliMsg.type) {
    case 'assistant': {
      if (cliMsg.error || cliMsg.isApiErrorMessage) {
        // If the user requested stop, suppress API errors caused by the
        // stream being interrupted (e.g. "Stream ended without receiving
        // any events"). The result message handler also checks this flag,
        // but the assistant error arrives first and would leak to the UI.
        if (sessionStopRequested.has(sessionId)) {
          return []
        }
        const message = extractAssistantText(cliMsg) || cliMsg.error || 'Unknown API error'
        const fallbackCode = typeof cliMsg.error === 'string' ? cliMsg.error : 'API_ERROR'
        const code = classifyRuntimeErrorCode(message, fallbackCode)
        streamState.lastApiError = { message, code }
        return [{
          type: 'error',
          message,
          code,
          ...(typeof cliMsg.businessErrorCode === 'string'
            ? { businessErrorCode: cliMsg.businessErrorCode }
            : {}),
        }]
      }

      // Raw stream events and the buffered assistant carry the same message ID.
      // Deduplicate that exact API message rather than the whole session or
      // parent Agent lifetime, where unrelated subagent progress can interleave.
      if (cliMsg.message?.content && Array.isArray(cliMsg.message.content)) {
        const messages: ServerMessage[] = []
        const parentToolUseId = cliParentToolUseId(cliMsg)
        const streamScope = cliStreamScope(cliMsg)
        const messageId = typeof cliMsg.message.id === 'string'
          ? cliMsg.message.id
          : undefined
        const receivedMatchingStream = messageId
          ? streamState.streamedAssistantMessageIds.has(messageId)
          : streamState.unidentifiedStreamScopes.delete(streamScope)
        if (messageId) streamState.unidentifiedStreamScopes.delete(streamScope)
        if (
          messageId &&
          streamState.activeMessageIdsByScope.get(streamScope) === messageId
        ) {
          streamState.activeMessageIdsByScope.delete(streamScope)
        }

        for (const block of cliMsg.message.content) {
          if (receivedMatchingStream) {
            // Stream events handled most blocks — but any tool_use whose
            // input JSON failed to parse in content_block_stop was deferred.
            // Emit those now with the complete input from the assistant message.
            const pendingKey = block.type === 'tool_use'
              ? pendingToolBlockKey(parentToolUseId, block.id)
              : undefined
            if (pendingKey && streamState.pendingToolBlocks.has(pendingKey)) {
              const pending = streamState.pendingToolBlocks.get(pendingKey)!
              streamState.pendingToolBlocks.delete(pendingKey)
              rememberToolParentUseId(streamState, block.id, pending.parentToolUseId)
              messages.push({
                type: 'tool_use_complete',
                toolName: pending.toolName || block.name,
                toolUseId: scopedToolUseId(pending.parentToolUseId, block.id),
                ...(pending.parentToolUseId ? { originalToolUseId: block.id } : {}),
                input: block.input,
                parentToolUseId: pending.parentToolUseId,
              })
            }
          } else if (block.type === 'tool_use') {
            rememberToolParentUseId(streamState, block.id, parentToolUseId)
            messages.push({
              type: 'tool_use_complete',
              toolName: block.name,
              toolUseId: scopedToolUseId(parentToolUseId, block.id),
              ...(parentToolUseId ? { originalToolUseId: block.id } : {}),
              input: block.input,
              parentToolUseId,
            })
          } else if (!parentToolUseId && block.type === 'thinking' && block.thinking) {
            messages.push({ type: 'thinking', text: block.thinking, complete: true })
          } else if (!parentToolUseId && block.type === 'text' && block.text) {
            messages.push({ type: 'content_start', blockType: 'text' })
            messages.push({ type: 'content_delta', text: block.text })
          }
        }

        return messages
      }
      return []
    }

    case 'user': {
      // Bug #1: 处理 tool_result 消息
      // CLI 发送 type:'user' 消息，其中 content 包含 tool_result 块
      const messages: ServerMessage[] = []

      if (isCompactSummaryMessageContent(cliMsg.message?.content)) {
        messages.push({
          type: 'system_notification',
          subtype: 'compact_summary',
          message: cliMsg.message.content,
          data: {
            isSynthetic: cliMsg.isSynthetic,
          },
        })
      }

      const localCommandOutput = extractLocalCommandOutput(
        cliMsg.message?.content,
      )
      if (localCommandOutput) {
        const pendingLocalCommand = streamState.pendingLocalCommand
        streamState.pendingLocalCommand = undefined
        if (!isCompactLocalCommandOutput(localCommandOutput)) {
          const goalEvent = extractGoalEvent(
            localCommandOutput,
            pendingLocalCommand,
          )
          if (goalEvent) {
            messages.push({
              type: 'system_notification',
              subtype: 'goal_event',
              message: goalEvent.message,
              data: goalEvent,
            })
          } else {
            messages.push({ type: 'content_start', blockType: 'text' })
            messages.push({ type: 'content_delta', text: localCommandOutput })
          }
        }
      }

      if (cliMsg.message?.content && Array.isArray(cliMsg.message.content)) {
        for (const block of cliMsg.message.content) {
          if (block.type === 'tool_result') {
            const directParentToolUseId = cliParentToolUseId(cliMsg)
            const parentToolUseId = directParentToolUseId ??
              consumeToolParentUseId(streamState, block.tool_use_id)
            forgetToolParentUseId(
              streamState,
              block.tool_use_id,
              directParentToolUseId,
            )
            messages.push({
              type: 'tool_result',
              toolUseId: scopedToolUseId(parentToolUseId, block.tool_use_id),
              ...(parentToolUseId ? { originalToolUseId: block.tool_use_id } : {}),
              content: normalizeAskUserQuestionToolResult(block.content, cliMsg.toolUseResult),
              isError: !!block.is_error,
              parentToolUseId,
            })
          }
        }
      }

      const replay = projectUserReplay(cliMsg)
      if (replay) messages.push(replay)

      return messages
    }

    case 'stream_event': {
      const event = cliMsg.event
      if (!event) return []

      switch (event.type) {
        case 'message_start': {
          const scope = cliStreamScope(cliMsg)
          if (!cliParentToolUseId(cliMsg)) {
            const usage = event.message?.usage
            streamState.serviceTier = reportedServiceTier(usage?.speed) ?? reportedServiceTier(usage?.service_tier)
          }
          const messageId = typeof event.message?.id === 'string'
            ? event.message.id
            : undefined
          if (messageId) {
            streamState.streamedAssistantMessageIds.add(messageId)
            streamState.activeMessageIdsByScope.set(scope, messageId)
            streamState.unidentifiedStreamScopes.delete(scope)
          } else {
            streamState.unidentifiedStreamScopes.add(scope)
          }
          return [{ type: 'status', state: 'thinking', attemptStart: true }]
        }

        case 'content_block_start': {
          const contentBlock = event.content_block
          if (!contentBlock) return []

          const scope = cliStreamScope(cliMsg)
          if (!streamState.activeMessageIdsByScope.has(scope)) {
            streamState.unidentifiedStreamScopes.add(scope)
          }
          const index = event.index ?? 0
          const blockKey = streamBlockKey(scope, index)
          rememberActiveBlockScope(streamState, index, scope)

          if (contentBlock.type === 'tool_use') {
            const parentToolUseId = cliParentToolUseId(cliMsg) ?? (
              scope === ROOT_STREAM_SCOPE ? undefined : scope
            )
            streamState.activeBlockTypes.set(blockKey, 'tool_use')
            // Track tool info so content_block_stop can emit complete data
            streamState.activeToolBlocks.set(blockKey, {
              toolName: contentBlock.name || '',
              toolUseId: contentBlock.id || '',
              inputJson: '',
              parentToolUseId,
            })
            return [{
              type: 'content_start',
              blockType: 'tool_use',
              toolName: contentBlock.name,
              toolUseId: scopedToolUseId(parentToolUseId, contentBlock.id || ''),
              ...(parentToolUseId ? { originalToolUseId: contentBlock.id } : {}),
              parentToolUseId,
            }]
          }

          if (contentBlock.type === 'thinking' || contentBlock.type === 'redacted_thinking') {
            streamState.activeBlockTypes.set(blockKey, 'thinking')
            return [{ type: 'status', state: 'thinking', verb: 'Thinking' }]
          }

          streamState.activeBlockTypes.set(blockKey, 'text')
          return [{ type: 'content_start', blockType: 'text' }]
        }

        case 'content_block_delta': {
          const delta = event.delta
          if (!delta) return []

          if (delta.type === 'text_delta' && delta.text) {
            return [{ type: 'content_delta', text: delta.text }]
          }
          if (delta.type === 'input_json_delta' && delta.partial_json) {
            // Accumulate tool input JSON
            const index = event.index ?? 0
            const activeBlock = resolveActiveBlockKey(streamState, cliMsg, index)
            const toolBlock = activeBlock
              ? streamState.activeToolBlocks.get(activeBlock.key)
              : undefined
            if (!toolBlock) return []
            toolBlock.inputJson += delta.partial_json
            return [{ type: 'content_delta', toolInput: delta.partial_json }]
          }
          if (delta.type === 'thinking_delta' && delta.thinking) {
            return [{ type: 'thinking', text: delta.thinking }]
          }
          return []
        }

        case 'content_block_stop': {
          const index = event.index ?? 0
          const activeBlock = resolveActiveBlockKey(streamState, cliMsg, index)
          if (!activeBlock) return []
          const blockType = streamState.activeBlockTypes.get(activeBlock.key)
          streamState.activeBlockTypes.delete(activeBlock.key)
          forgetActiveBlockScope(streamState, index, activeBlock.scope)

          if (blockType === 'tool_use') {
            const toolBlock = streamState.activeToolBlocks.get(activeBlock.key)
            streamState.activeToolBlocks.delete(activeBlock.key)
            if (toolBlock) {
              const parentToolUseId =
                cliParentToolUseId(cliMsg) ?? toolBlock.parentToolUseId
              let parsedInput = null
              try { parsedInput = JSON.parse(toolBlock.inputJson) } catch {}

              if (parsedInput !== null) {
                rememberToolParentUseId(streamState, toolBlock.toolUseId, parentToolUseId)
                return [{
                  type: 'tool_use_complete',
                  toolName: toolBlock.toolName,
                  toolUseId: scopedToolUseId(parentToolUseId, toolBlock.toolUseId),
                  ...(parentToolUseId ? { originalToolUseId: toolBlock.toolUseId } : {}),
                  input: parsedInput,
                  parentToolUseId,
                }]
              }

              // JSON parse failed — defer to the assistant message which
              // carries the complete, already-parsed tool input. This is the
              // normal streaming partial-input case, not a fault: keep it at
              // debug so it doesn't surface as a diagnostics warning.
              console.debug(
                `[WS] Tool input JSON parse failed for ${toolBlock.toolName} (${toolBlock.toolUseId}), deferring to assistant message`,
              )
              streamState.pendingToolBlocks.set(
                pendingToolBlockKey(parentToolUseId, toolBlock.toolUseId),
                {
                  toolName: toolBlock.toolName,
                  toolUseId: toolBlock.toolUseId,
                  parentToolUseId,
                },
              )
            }
          }
          return []
        }

        case 'message_stop': {
          // message_stop is handled by the 'result' message
          return []
        }

        case 'message_delta': {
          if (!cliParentToolUseId(cliMsg)) {
            const usage = event.usage
            streamState.serviceTier = reportedServiceTier(usage?.speed) ??
              reportedServiceTier(usage?.service_tier) ?? streamState.serviceTier
          }
          return []
        }

        default:
          return []
      }
    }

    case 'control_request': {
      // 权限请求 — CLI 需要用户授权才能执行工具
      if (cliMsg.request?.subtype === 'can_use_tool') {
        return [{
          type: 'permission_request',
          requestId: cliMsg.request_id,
          toolName: cliMsg.request.tool_name || 'Unknown',
          toolUseId:
            typeof cliMsg.request.tool_use_id === 'string'
              ? cliMsg.request.tool_use_id
              : undefined,
          input: cliMsg.request.input || {},
          description: cliMsg.request.description,
          ...(cliMsg.request.auto_answer_deadline === null || (typeof cliMsg.request.auto_answer_deadline === 'number' && Number.isFinite(cliMsg.request.auto_answer_deadline))
            ? { autoAnswerDeadline: cliMsg.request.auto_answer_deadline } : {}),
          ...(typeof cliMsg.request.display_name === 'string' &&
          cliMsg.request.display_name.trim()
            ? { displayName: cliMsg.request.display_name.trim() }
            : {}),
        }]
      }
      return []
    }

    case 'control_cancel_request':
      return typeof cliMsg.request_id === 'string'
        ? [{
            type: 'permission_resolved',
            requestId: cliMsg.request_id,
            permissionType: 'tool',
          }]
        : []

    case 'control_response': {
      const requestId = typeof cliMsg.response?.request_id === 'string'
        ? cliMsg.response.request_id
        : typeof cliMsg.request_id === 'string'
          ? cliMsg.request_id
          : null
      if (!requestId) return []
      const behavior = cliMsg.response?.response?.behavior
      return [{
        type: 'permission_resolved',
        requestId,
        permissionType: 'tool',
        ...(behavior === 'allow' || behavior === 'deny'
          ? { allowed: behavior === 'allow' }
          : {}),
      }]
    }

    case 'result': {
      // 对话结果（成功或错误）
      const usage = translateCliUsage(cliMsg.usage)
      const timing = translateCliTiming(cliMsg)
      // Renderer reconnects and consumed human guides cannot recover the root
      // trigger from the last user message. Keep host-owned provenance on the
      // terminal frame, including when admission cleanup runs before forwarding.
      const activeTurn = activeUserTurns.get(sessionId)
      const remembered = scheduledTurnResults.get(cliMsg)
      const scheduledTask = remembered?.sessionId === sessionId
        ? remembered.metadata
        : activeTurn && !belongsToEarlierInput(sessionId, activeTurn, cliMsg) ? activeTurn.scheduledTask : undefined
      // Aggregate SDK usage fills missing speed with "standard". Only the
      // provider's raw attempt can confirm which tier actually served it.
      let fastModeStatus: FastModeStatus | undefined = streamState.serviceTier
      if (cliMsg.fast_mode_state === 'cooldown') fastModeStatus = 'cooldown'
      else if (!fastModeStatus && cliMsg.fast_mode_state === 'on') fastModeStatus = 'unconfirmed'
      else if (!fastModeStatus && cliMsg.fast_mode_state === 'off' && conversationService.getSessionRuntimeSelection(sessionId)?.claudeFastMode) {
        fastModeStatus = 'unavailable'
      }
      const completion: ServerMessage = {
        type: 'message_complete', usage,
        ...(fastModeStatus ? { fastModeStatus } : {}),
        ...(timing ? { timing } : {}),
        ...(scheduledTask ? { scheduledTask } : {}),
      }
      // Buffered assistant blocks can arrive as a batch after all raw events
      // for one provider message. Keep deduplication active across the entire
      // batch, then clear it only at the terminal result boundary.
      resetCurrentStreamAttempt(streamState)

      if (cliMsg.is_error) {
        // If the user requested stop, this "error" is just the interrupt
        // result — don't show it as an error in the chat UI.
        // Timing survives an interrupt: the tokens really were generated and paid for,
        // and a cancelled turn is exactly when a client wants to know what it cost.
        if (
          interruptedTurnResultMessages.get(cliMsg) === sessionId ||
          sessionStopRequested.has(sessionId)
        ) {
          return [completion]
        }

        const resultMessage =
          (typeof cliMsg.result === 'string' && cliMsg.result) ||
          (Array.isArray(cliMsg.errors) && cliMsg.errors.length > 0
            ? cliMsg.errors.join('\n')
            : 'Unknown error')
        if (isDuplicateOfLastApiError(streamState.lastApiError, resultMessage)) {
          streamState.lastApiError = undefined
          return [completion]
        }
        // 错误和完成消息都发送
        return [
          {
            type: 'error',
            message: resultMessage,
            code: classifyRuntimeErrorCode(resultMessage, 'CLI_ERROR'),
          },
          completion,
        ]
      }

      streamState.lastApiError = undefined
      return [completion]
    }

    case 'system': {
      const messageUuids = inputTurnUuids(cliMsg)
      if (messageUuids) return [{ type: 'input_turn_start', messageUuids }]
      // 区分不同的 system 子类型
      const subtype = cliMsg.subtype
      if (subtype === 'api_retry') {
        const apiRetryMessage = toApiRetryServerMessage(cliMsg)
        return apiRetryMessage ? [apiRetryMessage] : []
      }
      if (subtype === 'streaming_fallback') {
        // The next attempt is a new stream or a full non-streaming response;
        // neither should inherit raw-event dedup/tool JSON from the failed one.
        resetCurrentStreamAttempt(streamState)
        return [toStreamingFallbackServerMessage(cliMsg)]
      }
      if (subtype === 'init') {
        // CLI 初始化完成 — 缓存 slash commands 并发送模型信息
        // NOTE: Do NOT send status:idle here — the CLI init fires while
        // processing the first user message, and sending idle would reset
        // the frontend's streaming state prematurely.
        cacheSessionInitMetadata(sessionId, cliMsg)
        const messages: ServerMessage[] = [
          // Send model info as a system notification, not a status change
          { type: 'system_notification', subtype: 'init', message: `Model: ${cliMsg.model || 'unknown'}`, data: { model: cliMsg.model } },
        ]
        // Send slash commands to frontend
        const cmds = sessionSlashCommands.get(sessionId)
        if (cmds && cmds.length > 0) {
          messages.push({
            type: 'system_notification',
            subtype: 'slash_commands',
            data: cmds,
          })
        }
        return messages
      }
      if (subtype === 'memory_saved') {
        return [{
          type: 'system_notification',
          subtype: 'memory_saved',
          message: cliMsg.message,
          data: {
            writtenPaths: Array.isArray(cliMsg.writtenPaths) ? cliMsg.writtenPaths : [],
            teamCount: typeof cliMsg.teamCount === 'number' ? cliMsg.teamCount : undefined,
            verb: typeof cliMsg.verb === 'string' ? cliMsg.verb : undefined,
          },
        }]
      }
      if (subtype === 'status') {
        if (cliMsg.status === 'compacting') {
          const outputChars = cliMsg.compact_progress?.output_chars
          return [{
            type: 'status',
            state: 'compacting',
            verb: 'Compacting conversation',
            ...(typeof outputChars === 'number' && Number.isFinite(outputChars)
              ? { compactProgress: { outputChars } }
              : {}),
          }]
        }
        // CLI 在权限模式变化时也会 enqueue 一条 status 事件（status:null +
        // permissionMode），用于把恢复后的真实权限（如 ExitPlanMode 退出 plan、
        // Shift+Tab）广播给前端。它带 status:null 但**不是** thinking 信号，
        // 必须在下面的 null→thinking 兜底之前拦截，否则字段会被丢弃，桌面端
        // 选择器就会一直卡在"计划模式"。
        if (isPermissionMode(cliMsg.permissionMode)) {
          return [{ type: 'permission_mode_changed', mode: cliMsg.permissionMode }]
        }
        if (cliMsg.status == null) {
          return [{ type: 'status', state: 'thinking', verb: 'Thinking' }]
        }
        return []
      }
      if (subtype === 'hook_started' || subtype === 'hook_response') {
        // Hook 执行中 — 不转发给前端
        return []
      }
      if (subtype === 'local_command' || subtype === 'local_command_output') {
        const localCommand = extractLocalCommand(cliMsg.content ?? cliMsg.message)
        if (localCommand) {
          streamState.pendingLocalCommand = localCommand
          return []
        }

        const localCommandOutput = extractLocalCommandOutput(
          cliMsg.content ?? cliMsg.message,
          { allowUntagged: subtype === 'local_command_output' },
        )
        if (!localCommandOutput) return []
        const goalEvent = extractGoalEvent(
          localCommandOutput,
          streamState.pendingLocalCommand,
        )
        streamState.pendingLocalCommand = undefined
        if (goalEvent) {
          return [{
            type: 'system_notification',
            subtype: 'goal_event',
            message: goalEvent.message,
            data: goalEvent,
          }]
        }
        return [
          { type: 'content_start', blockType: 'text' },
          { type: 'content_delta', text: localCommandOutput },
        ]
      }
      // Bug #7: 处理 task/team system 消息
      if (subtype === 'task_notification') {
        return [{
          type: 'system_notification',
          subtype: 'task_notification',
          message: cliMsg.message || cliMsg.title,
          data: cliMsg,
        }]
      }
      if (subtype === 'task_started') {
        const notification: ServerMessage = {
          type: 'system_notification',
          subtype: 'task_started',
          message: cliMsg.message || cliMsg.description || 'Task started',
          data: cliMsg,
        }
        // AutoDream is detached maintenance work. Keep it visible in Activity,
        // but do not revive the already-completed foreground turn. A late Agent
        // spawned after Stop is also visible until its stop bookend arrives.
        // The same applies to independent non-Agent task lifecycle after Stop:
        // Activity still needs the event, but chat must remain idle.
        if (
          cliMsg.owner_agent_id ||
          cliMsg.task_type === 'dream' ||
          sessionStopRequested.has(sessionId) ||
          agentStopRequestedSessions.has(sessionId) ||
          !hasLiveUserTurnForClient(sessionId)
        ) {
          return [notification]
        }
        return [
          notification,
          {
            type: 'status',
            state: 'tool_executing',
            verb: cliMsg.message || cliMsg.description || 'Task started',
          },
        ]
      }
      if (subtype === 'task_progress') {
        const notification: ServerMessage = {
          type: 'system_notification',
          subtype: 'task_progress',
          message: cliMsg.message || cliMsg.summary || cliMsg.description || 'Task in progress',
          data: cliMsg,
        }
        if (cliMsg.owner_agent_id || !hasLiveUserTurnForClient(sessionId)) return [notification]
        return [
          notification,
          {
            type: 'status',
            state: 'tool_executing',
            verb: cliMsg.message || cliMsg.summary || cliMsg.description || 'Task in progress',
          },
        ]
      }
      if (subtype === 'agent_tool_activity') {
        // Nested Agents belong to their immediate owning run. Their tool
        // cards must not be flattened into the root session transcript.
        if (typeof cliMsg.owner_agent_id === 'string' && cliMsg.owner_agent_id.trim()) {
          return []
        }
        // Tool activity streamed from a background (async) agent. Re-emit as a
        // normal tool_use_complete / tool_result carrying the parent Agent
        // tool_use_id, so the desktop groups it under the agent card exactly
        // like a synchronous subagent (childToolCallsByParent).
        const activity = cliMsg.activity
        const parentToolUseId =
          typeof cliMsg.tool_use_id === 'string' ? cliMsg.tool_use_id : undefined
        if (activity?.kind === 'tool_use') {
          return [{
            type: 'tool_use_complete',
            toolName: activity.tool_name,
            toolUseId: scopedToolUseId(parentToolUseId, activity.tool_use_id),
            originalToolUseId: activity.tool_use_id,
            input: activity.input,
            parentToolUseId,
          }]
        }
        if (activity?.kind === 'tool_result') {
          return [{
            type: 'tool_result',
            toolUseId: scopedToolUseId(parentToolUseId, activity.tool_use_id),
            originalToolUseId: activity.tool_use_id,
            content: activity.content,
            isError: activity.is_error === true,
            parentToolUseId,
          }]
        }
        return []
      }
      if (subtype === 'session_state_changed') {
        return [{
          type: 'system_notification',
          subtype: 'session_state_changed',
          message: cliMsg.message,
          data: cliMsg,
        }]
      }
      if (subtype === 'compact_boundary') {
        return [{
          type: 'system_notification',
          subtype: 'compact_boundary',
          message: getCompactBoundaryMessage(cliMsg),
          data: cliMsg.compact_metadata ?? cliMsg,
        }]
      }
      // 其他 system 消息
      return []
    }

    case 'prompt_suggestion': {
      const suggestion = typeof cliMsg.suggestion === 'string' ? cliMsg.suggestion.trim() : ''
      return suggestion ? [{ type: 'prompt_suggestion', suggestion }] : []
    }

    default:
      // 未知类型 — 调试输出但不转发
      console.log(`[WS] Unknown CLI message type: ${cliMsg.type}`, JSON.stringify(cliMsg).substring(0, 200))
      return []
  }
}

// ============================================================================
// Helpers
// ============================================================================








function sendMessage(ws: SessionConnection, message: ServerMessage) {
  let outgoing = ws.data.clientKind === 'pet'
    ? toPetServerMessage(message)
    : message
  if (outgoing?.type === 'antigravity_session' && outgoing.snapshot?.configuration) {
    outgoing = { ...outgoing, canConfigure: Boolean(ws.data.localRuntimeControl) }
  }
  if (outgoing?.type === 'tool_result' && ws.data.mediaRefs) {
    outgoing = projectLiveToolResult(outgoing, ws.data.sessionId)
  }
  if (outgoing) ws.send(JSON.stringify(outgoing))
}

function sendError(ws: SessionConnection, message: string, code: string) {
  sendMessage(ws, { type: 'error', message, code })
}

/**
 * Idle disconnect cleanup delay. A session waiting on a pending permission
 * keeps the long 30-minute window so a transient renderer disconnect does not
 * abort a prompt the user is about to answer. Otherwise we honor the
 * user-configured grace period (issue #764).
 */
function getDisconnectCleanupDelayMs(sessionId: string): number {
  return conversationService.getPendingPermissionRequests(sessionId).length > 0
    ? PENDING_PERMISSION_DISCONNECT_CLEANUP_MS
    : getDisconnectGraceMs()
}

/**
 * Whether a user turn has been registered for this session and not yet settled,
 * INCLUDING the CLI-startup window before messageSent flips true. handleUserMessage
 * registers the turn in its synchronous prefix (activeUserTurns.set), well before
 * the message is actually sent. Checking the registration is not blind to that
 * window, so the prewarm idle timer can neither arm on nor fire against a
 * session a user turn has already claimed — even when a concurrent
 * prewarm_session/user_message flush inverts their ordering.
 */
function hasPendingOrActiveUserTurn(sessionId: string): boolean {
  return activeUserTurns.has(sessionId)
}

function hasLiveUserTurnForClient(sessionId: string): boolean {
  const activeTurn = activeUserTurns.get(sessionId)
  return Boolean(activeTurn && (!activeTurn.cancelled || (activeTurn.runtimeHost && activeTurn.messageSent)))
}

export function scheduleDisconnectedRuntimeApprovalCleanup(sessionId: string, host: RuntimeHost): void {
  // Keep the first unanswered approval's deadline even if more tools ask later.
  if (hasActiveClients(sessionId) || sessionCleanupTimers.has(sessionId)) return
  if (host.pendingApprovals(sessionId).length) scheduleDisconnectCleanup(sessionId, host)
}

/**
 * Start the idle grace timer for a disconnected, idle session. If no client
 * reconnects before it fires, the CLI subprocess is stopped.
 */
function scheduleDisconnectCleanup(sessionId: string, host?: RuntimeHost): void {
  if (migrationMaintenance.isActive) return
  computerUseApprovalService.cancelSession(sessionId)
  // A newer schedule owns the decision a startup-deferred one was waiting on.
  startupDeferredDisconnectCleanups.delete(sessionId)

  const existing = sessionCleanupTimers.get(sessionId)
  if (existing) clearTimeout(existing)

  const cleanupDelayMs = host?.pendingApprovals(sessionId).length ? PENDING_PERMISSION_DISCONNECT_CLEANUP_MS : getDisconnectCleanupDelayMs(sessionId)
  const cleanupTimer = setTimeout(() => {
    if (sessionCleanupTimers.get(sessionId) !== cleanupTimer) return
    sessionCleanupTimers.delete(sessionId)
    finishDisconnectCleanup(sessionId, cleanupDelayMs, host)
  }, cleanupDelayMs)
  sessionCleanupTimers.set(sessionId, cleanupTimer)
}

/**
 * Decide an expired idle grace. A CLI that is still starting — first start or
 * a runtime restart — is not registered with ConversationService yet:
 * stopSession would be a no-op, and runtime cleanup would drop the startup's
 * own bookkeeping, leaving the runtime it is about to spawn with no timer at
 * all (issue #1485). Wait for that startup, then apply the same rules.
 */
function finishDisconnectCleanup(
  sessionId: string,
  cleanupDelayMs: number,
  host?: RuntimeHost,
  settledStartup?: Promise<void>,
): void {
  if (migrationMaintenance.isActive || hasActiveClients(sessionId)) return

  const pendingStartup = sessionStartupPromises.get(sessionId) ?? runtimeTransitionPromises.get(sessionId)
  if (pendingStartup && pendingStartup !== settledStartup) {
    const decision = {}
    startupDeferredDisconnectCleanups.set(sessionId, decision)
    console.log(`[WS] Session ${sessionId} idle grace expired while its CLI was starting; deciding once startup settles`)
    const decideAfterStartup = () => {
      if (startupDeferredDisconnectCleanups.get(sessionId) !== decision) return
      startupDeferredDisconnectCleanups.delete(sessionId)
      finishDisconnectCleanup(sessionId, cleanupDelayMs, host, pendingStartup)
    }
    void pendingStartup.then(decideAfterStartup, decideAfterStartup)
    return
  }

  if (host?.hasSession(sessionId) && (!hasActiveSessionWork(sessionId) || host.pendingApprovals(sessionId).length)) {
    void host.closeSession(sessionId, true).catch(error => console.error('[WS] Runtime cleanup failed', error))
    cleanupSessionRuntimeState(sessionId, { preserveRetryableAgentStops: true })
    return
  }
  const permissionBoundExpired = conversationService
    .getPendingPermissionRequests(sessionId).length > 0
  if (
    !permissionBoundExpired &&
    hasActiveSessionWork(sessionId)
  ) {
    console.log(`[WS] Session ${sessionId} became active during its idle grace period; keeping CLI alive`)
    watchTurnCompletionForCleanup(sessionId)
    return
  }

  console.log(`[WS] Session ${sessionId} not reconnected after ${cleanupDelayMs}ms, stopping CLI subprocess`)
  if (permissionBoundExpired) {
    const turn = activeUserTurns.get(sessionId)
    if (turn) {
      turn.cancelled = true
      turn.localController?.abort()
      turn.replacementAfterStop = false
    }
    forceStopSharedRuntimeForAgentCancellation(sessionId)
    void emitAuthoritativeStoppedForActiveAgents(sessionId)
    return
  }
  conversationService.stopSession(sessionId)
  cleanupSessionRuntimeState(sessionId, { preserveRetryableAgentStops: true })
}

function scheduleDisconnectedSessionCleanupIfIdle(sessionId: string, host?: RuntimeHost): void {
  refreshBackgroundTaskDisconnectCeiling(sessionId)
  if (
    hasActiveClients(sessionId) ||
    hasActiveSessionWork(sessionId)
  ) {
    return
  }

  cancelSessionDisconnectWatcher(sessionId)
  scheduleDisconnectCleanup(sessionId, host)
  watchTurnCompletionForCleanup(sessionId)
}

/**
 * Keep a session with active foreground/background work alive after the last
 * client leaves, and start the idle grace timer only once all work completes
 * (issue #764). If a client reconnects first, the watcher is torn down.
 */
function watchTurnCompletionForCleanup(sessionId: string): void {
  if (migrationMaintenance.isActive) return
  cancelSessionDisconnectWatcher(sessionId)

  const onComplete = (cliMsg: any) => {
    const cliRunState = trackCliRunState(sessionId, cliMsg)
    const taskLifecycle = trackCliBackgroundTaskLifecycle(sessionId, cliMsg)
    stopLateAgentTaskIfRequested(sessionId, taskLifecycle)
    stopLateNonAgentTaskIfRequested(sessionId, taskLifecycle)
    closeLateNonAgentTaskAfterRuntimeExit(sessionId, taskLifecycle)
    closeStoppedAgentsAfterRuntimeExit(sessionId, cliMsg)
    refreshBackgroundTaskDisconnectCeiling(sessionId)
    if (
      (cliRunState === 'running' || taskLifecycle?.running) &&
      !hasActiveClients(sessionId)
    ) {
      // A pending permission uses a hard 30-minute disconnect bound. A late
      // background task may outlive (or never emit) its terminal notification,
      // so it must not turn that bound into an unbounded watcher. Ordinary idle
      // grace timers are still cancelled while observed work is running.
      if (conversationService.getPendingPermissionRequests(sessionId).length === 0) {
        const cleanupTimer = sessionCleanupTimers.get(sessionId)
        if (cleanupTimer) clearTimeout(cleanupTimer)
        sessionCleanupTimers.delete(sessionId)
        // Arm the hard ceiling for a non-Agent background task that never
        // reports back. Running Agent tasks keep their existing handling: only
        // they can prove their own stop through the Agent finalization path.
        refreshBackgroundTaskDisconnectCeiling(sessionId)
      }
      return
    }
    if (
      cliMsg?.type === 'control_request' &&
      cliMsg.request?.subtype === 'can_use_tool' &&
      !hasActiveClients(sessionId)
    ) {
      // The permission request may arrive after the renderer disconnected.
      // ConversationService records it before notifying this callback, so the
      // cleanup delay resolves to the bounded pending-permission window.
      scheduleDisconnectCleanup(sessionId)
      return
    }

    const foregroundTurnCompleted = cliMsg?.type === 'result'
    const cliRunCompleted = cliRunState === 'idle'
    const backgroundTaskCompleted = taskLifecycle?.running === false
    if (!foregroundTurnCompleted && !cliRunCompleted && !backgroundTaskCompleted) return
    if (hasActiveCliRun(sessionId)) return
    if (hasActiveBackgroundTasks(sessionId) || hasActiveTeamWorkForParent(sessionId)) return
    if (
      !foregroundTurnCompleted &&
      !cliRunCompleted &&
      hasPendingOrActiveUserTurn(sessionId)
    ) return

    cancelSessionDisconnectWatcher(sessionId)
    clearBackgroundTaskDisconnectCeiling(sessionId)
    // All observed work finished while still disconnected — fall back to the
    // bounded idle timer rather than stopping the CLI immediately.
    if (!hasActiveClients(sessionId)) {
      scheduleDisconnectCleanup(sessionId)
    }
  }

  refreshBackgroundTaskDisconnectCeiling(sessionId)
  conversationService.onOutput(sessionId, onComplete)
  sessionDisconnectWatchers.set(sessionId, () => {
    conversationService.removeOutputCallback(sessionId, onComplete)
  })
}

/**
 * Re-arm the disconnect watcher once CLI startup has completed. A client can
 * leave during the startup window, when the user turn is registered but the
 * ConversationService session (and therefore its output callback list) does
 * not exist yet.
 */
function refreshDisconnectedTurnCleanupWatcher(sessionId: string): void {
  if (
    hasActiveClients(sessionId) ||
    !hasActiveSessionWork(sessionId)
  ) return

  const pendingTimer = sessionCleanupTimers.get(sessionId)
  if (pendingTimer) {
    clearTimeout(pendingTimer)
    sessionCleanupTimers.delete(sessionId)
  }
  watchTurnCompletionForCleanup(sessionId)
}

/** Remove any pending active-work completion watcher for a session. */
function cancelSessionDisconnectWatcher(sessionId: string): void {
  const remove = sessionDisconnectWatchers.get(sessionId)
  if (remove) {
    remove()
    sessionDisconnectWatchers.delete(sessionId)
  }
}

/**
 * Arm the hard ceiling for a disconnected session kept alive only by background
 * shell tasks. Idempotent: an already-armed ceiling is left in place so the
 * clock measures from the first observation, not from the latest event.
 */
function isDisconnectedBackgroundOnlySession(sessionId: string): boolean {
  return !migrationMaintenance.isActive &&
    !hasActiveClients(sessionId) &&
    hasTrackedNonAgentTasks(sessionId) &&
    !hasPendingOrActiveUserTurn(sessionId) &&
    // print.ts reports the run as running until its background tasks end; once
    // the root result is in, that run is waiting on them alone.
    (!hasActiveCliRun(sessionId) || cliRunsAwaitingBackgroundTasks.has(sessionId)) &&
    (activeAgentTasks.get(sessionId)?.size ?? 0) === 0 &&
    !hasActiveTeamWorkForParent(sessionId) &&
    conversationService.getPendingPermissionRequests(sessionId).length === 0 &&
    computerUseApprovalService.getPendingRequests(sessionId).length === 0
}

function refreshBackgroundTaskDisconnectCeiling(sessionId: string): void {
  if (isDisconnectedBackgroundOnlySession(sessionId)) {
    armBackgroundTaskDisconnectCeiling(sessionId)
  } else {
    clearBackgroundTaskDisconnectCeiling(sessionId)
  }
}

function armBackgroundTaskDisconnectCeiling(sessionId: string): void {
  if (backgroundTaskCleanupTimers.has(sessionId)) return
  const timer = setTimeout(() => {
    if (backgroundTaskCleanupTimers.get(sessionId) !== timer) return
    backgroundTaskCleanupTimers.delete(sessionId)
    if (!isDisconnectedBackgroundOnlySession(sessionId)) return
    console.log(
      `[WS] Session ${sessionId} kept alive by background tasks for ${BACKGROUND_TASK_DISCONNECT_MAX_MS}ms without a client; stopping CLI subprocess`,
    )
    forceStopSharedRuntimeForAgentCancellation(sessionId)
    void emitAuthoritativeStoppedForActiveAgents(sessionId)
  }, BACKGROUND_TASK_DISCONNECT_MAX_MS)
  backgroundTaskCleanupTimers.set(sessionId, timer)
}

function clearBackgroundTaskDisconnectCeiling(sessionId: string): void {
  const timer = backgroundTaskCleanupTimers.get(sessionId)
  if (timer) {
    clearTimeout(timer)
    backgroundTaskCleanupTimers.delete(sessionId)
  }
}

/**
 * Any tracked task record, Agent or not. Used to decide whether a dead runtime
 * left behind ghost "Running" entries that need a terminal bookend.
 */
function hasTrackedTaskRecords(sessionId: string): boolean {
  return (activeNonAgentTasks.get(sessionId)?.size ?? 0) > 0 ||
    (activeAgentTasks.get(sessionId)?.size ?? 0) > 0
}

/**
 * Non-Agent background shell tasks only (Bash/Dream/workflow). Unlike
 * {@link hasActiveBackgroundTasks}, this never counts an Agent task, whose
 * lifecycle is owned by the Agent finalization path.
 */
function hasTrackedNonAgentTasks(sessionId: string): boolean {
  return [...(activeNonAgentTasks.get(sessionId)?.values() ?? [])]
    .some((task) => !task.localStopConfirmed)
}

function replayPendingPermissionRequests(
  ws: SessionConnection,
  sessionId: string,
): string[] {
  const requests = conversationService.getPendingPermissionRequests(sessionId)
  for (const request of requests) {
    sendMessage(ws, {
      type: 'permission_request',
      requestId: request.requestId,
      toolName: request.toolName,
      ...(request.toolUseId ? { toolUseId: request.toolUseId } : {}),
      input: request.input,
      ...(request.description ? { description: request.description } : {}),
      ...(request.displayName ? { displayName: request.displayName } : {}),
      ...(request.autoAnswerDeadline !== undefined ? { autoAnswerDeadline: request.autoAnswerDeadline } : {}),
    })
  }
  return requests.map((request) => request.requestId)
}

function replayPendingComputerUsePermissionRequests(
  ws: SessionConnection,
  sessionId: string,
): string[] {
  const requests = computerUseApprovalService.getPendingRequests(sessionId)
  for (const request of requests) {
    sendMessage(ws, {
      type: 'computer_use_permission_request',
      requestId: request.requestId,
      request,
    })
  }
  return requests.map((request) => request.requestId)
}

function getDesktopSlashCommand(content: string): ReturnType<typeof parseSlashCommand> {
  const parsed = parseSlashCommand(content.trim())
  if (!parsed || parsed.isMcp) return null
  return parsed
}

function getTitleInputForUserMessage(
  content: string,
  command: ReturnType<typeof parseSlashCommand>,
): string | null {
  if (command?.commandName === 'compact') return null
  if (command?.commandName !== 'goal') return content

  const args = command.args.trim()
  if (!args || args === 'clear') return null
  return args
}

export function createCurrentTurnLocalCommandForwarder(
  command: ReturnType<typeof parseSlashCommand>,
): (cliMsg: any) => boolean {
  let awaitingCurrentTurnLocalCommandOutput = false

  return (cliMsg: any) => {
    if (command && isMatchingCurrentTurnLocalCommand(cliMsg, command)) {
      awaitingCurrentTurnLocalCommandOutput = true
      return true
    }
    if (command?.commandName === 'goal' && isLocalCommandOutputMessage(cliMsg)) {
      const output = extractLocalCommandOutput(
        cliMsg.content ?? cliMsg.message,
        { allowUntagged: cliMsg.subtype === 'local_command_output' },
      )
      if (output && looksLikeGoalCommandOutput(output)) {
        awaitingCurrentTurnLocalCommandOutput = false
        return true
      }
    }
    if (
      awaitingCurrentTurnLocalCommandOutput &&
      isLocalCommandOutputMessage(cliMsg)
    ) {
      awaitingCurrentTurnLocalCommandOutput = false
      return true
    }
    return false
  }
}

function isMatchingCurrentTurnLocalCommand(
  cliMsg: any,
  command: NonNullable<ReturnType<typeof parseSlashCommand>>,
): boolean {
  if (cliMsg?.type !== 'system' || cliMsg?.subtype !== 'local_command') {
    return false
  }
  const localCommand = extractLocalCommand(cliMsg.content ?? cliMsg.message)
  if (!localCommand) return false
  return (
    localCommand.name === command.commandName &&
    localCommand.args.trim() === command.args.trim()
  )
}

function isLocalCommandOutputMessage(cliMsg: any): boolean {
  if (
    cliMsg?.type !== 'system' ||
    (cliMsg?.subtype !== 'local_command' &&
      cliMsg?.subtype !== 'local_command_output')
  ) {
    return false
  }
  return extractLocalCommandOutput(
    cliMsg.content ?? cliMsg.message,
    { allowUntagged: cliMsg.subtype === 'local_command_output' },
  ) !== null
}












function addActiveClient(
  sessionId: string,
  ws: SessionConnection,
): void {
  let clients = activeSessions.get(sessionId)
  if (!clients) {
    clients = new Set()
    activeSessions.set(sessionId, clients)
  }
  clients.add(ws)
  syncPromptSuggestionClient(sessionId)
}

function removeActiveClient(
  sessionId: string,
  ws: SessionConnection,
): boolean {
  const clients = activeSessions.get(sessionId)
  if (!clients?.has(ws)) return false
  clients.delete(ws)
  if (clients.size === 0) {
    activeSessions.delete(sessionId)
  }
  syncPromptSuggestionClient(sessionId, ws.data.runtimeHost)
  return true
}

async function suggestAfterRuntimeTurn(host: RuntimeHost, sessionId: string, owner: RuntimeSession) {
  const clients = () => [...(activeSessions.get(sessionId) ?? [])]
    .filter(client => client.data.runtimeHost === host && client.data.promptSuggestions)
  const enabled = settingsService.promptSuggestionSignal
  const ready = () => !enabled.aborted && isCurrentRuntime(host, sessionId, owner) && !activeUserTurns.has(sessionId) &&
    !engineOutputs.has(sessionId) && owner.snapshot?.configuration?.permissionMode !== 'plan' && clients().length > 0
  if (!ready() || !await settingsService.getNextPromptSuggestionsEnabled() || !ready()) return
  const suggestion = await suggestRuntimePrompt(host, sessionId, enabled)
  if (!suggestion || !await settingsService.getNextPromptSuggestionsEnabled() || !ready()) return
  for (const client of clients()) sendMessage(client, { type: 'prompt_suggestion', suggestion })
}

function syncPromptSuggestionClient(sessionId: string, departed?: RuntimeHost): void {
  const clients = activeSessions.get(sessionId)
  const present = clients ? [...clients].some((client) => client.data.promptSuggestions === true) : false
  conversationService.setPromptSuggestionClientPresent(sessionId, present)
  if (departed && ![...(clients ?? [])].some(client => client.data.runtimeHost === departed && client.data.promptSuggestions)) {
    cancelRuntimeSuggestion(departed, sessionId)
  }
}

function hasActiveClients(sessionId: string): boolean {
  return (activeSessions.get(sessionId)?.size ?? 0) > 0
}

function removeClientOutputCallback(ws: SessionConnection): void {
  const entry = clientOutputCallbacks.get(ws)
  if (!entry) return
  conversationService.removeOutputCallback(entry.sessionId, entry.callback)
  clientOutputCallbacks.delete(ws)
}


function boundTaskNotificationPersistence(
  persistence: Promise<void>,
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out saving task notification after ${timeoutMs}ms`))
    }, timeoutMs)
    if (typeof timer === 'object') timer.unref?.()

    persistence.then(
      () => {
        clearTimeout(timer)
        resolve()
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

function persistCliTaskNotification(
  sessionId: string,
  cliMsg: any,
  options?: { propagateFailure?: boolean; timeoutMs?: number },
): Promise<void> | null {
  const notification = normalizeCliTaskNotification(cliMsg)
  if (!notification) return null

  let sessionWrites = taskNotificationPersistence.get(sessionId)
  if (!sessionWrites) {
    sessionWrites = new Map()
    taskNotificationPersistence.set(sessionId, sessionWrites)
  }
  const eventKey = typeof cliMsg.uuid === 'string' && cliMsg.uuid
    ? cliMsg.uuid
    : JSON.stringify(notification)
  const existing = sessionWrites.get(eventKey)
  if (existing) return existing

  const persistence = sessionService.appendSessionTaskNotification(sessionId, notification)
  const boundedPersistence = options?.timeoutMs === undefined
    ? persistence
    : boundTaskNotificationPersistence(persistence, options.timeoutMs)
  const write = boundedPersistence
    .catch((error) => {
      sessionWrites?.delete(eventKey)
      console.warn(
        `[WS] Failed to persist task notification for ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      if (options?.propagateFailure) throw error
    })
  sessionWrites.set(eventKey, write)
  return write
}

export const __persistCliTaskNotificationForTests = persistCliTaskNotification

function persistThenForwardCliMessage(
  sessionId: string,
  cliMsg: any,
  forward: () => void,
): void {
  const persistence = persistCliTaskNotification(sessionId, cliMsg)
  if (!persistence) {
    forward()
    return
  }

  void persistence
    .then(forward)
    .catch((error) => {
      console.warn(
        `[WS] Failed to forward persisted task notification for ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    })
}

function forwardCliMessageToClient(
  sessionId: string,
  ws: SessionConnection,
  cliMsg: any,
): void {
  handleCliPermissionModeBroadcast(sessionId, cliMsg)
  const serverMsgs = translateCliMessage(cliMsg, sessionId)
  for (const msg of serverMsgs) sendMessage(ws, msg)
  // Completing the leader turn clears renderer prompts; independent workers
  // may still be awaiting an answer, so restore them after that boundary.
  if (serverMsgs.some(msg => msg.type === 'message_complete')) replayPendingPermissionRequests(ws, sessionId)
}

function forwardCliMessageToSessionClients(sessionId: string, cliMsg: any): void {
  const clients = activeSessions.get(sessionId)
  if (!clients || clients.size === 0) return
  handleCliPermissionModeBroadcast(sessionId, cliMsg)
  const serverMsgs = translateCliMessage(cliMsg, sessionId)
  for (const ws of clients) {
    for (const msg of serverMsgs) sendMessage(ws, msg)
    if (serverMsgs.some(msg => msg.type === 'message_complete')) replayPendingPermissionRequests(ws, sessionId)
  }
}

function bindAllClientSessionOutputs(
  sessionId: string,
  options?: {
    shouldForward?: (cliMsg: any) => boolean
  },
): void {
  const clients = activeSessions.get(sessionId)
  if (!clients) return
  for (const ws of clients) {
    bindClientSessionOutput(sessionId, ws, options)
  }
}

function bindClientSessionOutput(
  sessionId: string,
  ws: SessionConnection,
  options?: {
    shouldForward?: (cliMsg: any) => boolean
  },
) {
  if (!conversationService.hasSession(sessionId)) return

  removeClientOutputCallback(ws)

  const callback = (cliMsg: any) => {
    const interruptedResult = !isRuntimeExitResult(sessionId, cliMsg) && consumeInterruptedTurnResult(sessionId, cliMsg)
    acknowledgeActiveTurnReplay(sessionId, cliMsg)
    const transcriptEpoch = sessionTranscriptEpochs.get(sessionId) ?? 0
    trackCliRunState(sessionId, cliMsg)
    const taskLifecycle = trackCliBackgroundTaskLifecycle(sessionId, cliMsg)
    stopLateAgentTaskIfRequested(sessionId, taskLifecycle)
    stopLateNonAgentTaskIfRequested(sessionId, taskLifecycle)
    closeLateNonAgentTaskAfterRuntimeExit(sessionId, taskLifecycle)
    closeStoppedAgentsAfterRuntimeExit(sessionId, cliMsg)
    if (taskLifecycle?.suppressForward) return
    const activeTurn = activeUserTurns.get(sessionId)
    const replacementAwaitingBoundary = activeTurn?.replacementAfterStop === true
    const interruptedEarlierInput = interruptedResult && activeTurn?.messageSent &&
      belongsToEarlierInput(sessionId, activeTurn, cliMsg)
    const stoppedTurnTerminalResult =
      cliMsg?.type === 'result' &&
      sessionStopRequested.has(sessionId) &&
      !replacementAwaitingBoundary &&
      !pendingInterruptedTurnResults.has(sessionId)
    if (
      shouldSuppressCliOutputDuringStop(sessionId, cliMsg, taskLifecycle) &&
      !stoppedTurnTerminalResult && !interruptedEarlierInput && !isRuntimeExitResult(sessionId, cliMsg)
    ) {
      // Until the interrupted result and the replacement's own replay establish
      // an ordering boundary, unscoped output may still belong to the old
      // generation. Once that boundary settles, only its terminal result may
      // pass to every renderer. Task lifecycle must pass so Stop can close
      // Agents, and permission resolutions must pass so open prompts can close.
      return
    }
    if (options?.shouldForward && !options.shouldForward(cliMsg)) {
      return
    }

    const cliPermissionMode = getCliPermissionModeBroadcast(cliMsg)
    if (
      cliPermissionMode &&
      conversationService.isPermissionModeChangePending(sessionId, cliPermissionMode)
    ) {
      return
    }

    const forward = () => {
      if ((sessionTranscriptEpochs.get(sessionId) ?? 0) !== transcriptEpoch) return
      if (!activeSessions.get(sessionId)?.has(ws)) return
      forwardCliMessageToClient(sessionId, ws, cliMsg)
    }

    persistThenForwardCliMessage(sessionId, cliMsg, forward)
  }

  clientOutputCallbacks.set(ws, { sessionId, callback })
  conversationService.onOutput(sessionId, callback)
}

function hasStoppedTurnBoundary(sessionId: string): boolean {
  return sessionStopRequested.has(sessionId) ||
    activeUserTurns.get(sessionId)?.replacementAfterStop === true
}

function isAgentRunMessageFrame(cliMsg: any): boolean {
  return cliMsg?.type === 'system' && cliMsg.subtype === 'agent_run_message'
}

function isAgentScopedPermissionRequest(cliMsg: any): boolean {
  return cliMsg?.type === 'control_request' &&
    cliMsg.request?.subtype === 'can_use_tool' &&
    typeof cliMsg.request.agent_id === 'string' &&
    cliMsg.request.agent_id.trim().length > 0
}

function canAcceptPermissionRequestDuringStop(sessionId: string, cliMsg: any): boolean {
  if (hasStoppedTurnBoundary(sessionId)) return false
  if (!agentStopRequestedSessions.has(sessionId)) return true
  return !isAgentScopedPermissionRequest(cliMsg)
}

function shouldSuppressCliOutputDuringStop(
  sessionId: string,
  cliMsg: any,
  taskLifecycle: CliBackgroundTaskLifecycle | null,
): boolean {
  if (taskLifecycle !== null) return false
  if (isAgentRunMessageFrame(cliMsg)) {
    return agentStopRequestedSessions.has(sessionId) && cliMsg.event_kind === 'message'
  }
  if (cliMsg?.type === 'control_cancel_request' || cliMsg?.type === 'control_response') {
    return false
  }
  if (hasStoppedTurnBoundary(sessionId)) return true
  if (!agentStopRequestedSessions.has(sessionId)) return false
  if (cliMsg?.type === 'control_request') {
    return isAgentScopedPermissionRequest(cliMsg)
  }
  if (cliMsg?.type === 'system' && cliMsg.subtype === 'task_progress') {
    const taskId = typeof cliMsg.task_id === 'string' ? cliMsg.task_id.trim() : ''
    return isAgentTaskType(cliMsg.task_type) ||
      Boolean(taskId && activeAgentTasks.get(sessionId)?.has(taskId))
  }
  return true
}

function getCliPermissionModeBroadcast(cliMsg: any): PermissionMode | null {
  if (
    cliMsg?.type === 'system' &&
    cliMsg.subtype === 'status' &&
    isPermissionMode(cliMsg.permissionMode)
  ) {
    return cliMsg.permissionMode
  }
  return null
}

function handleCliPermissionModeBroadcast(sessionId: string, cliMsg: any): void {
  const mode = getCliPermissionModeBroadcast(cliMsg)
  if (!mode) return

  const currentMode = conversationService.getSessionPermissionMode(sessionId)
  if (currentMode === mode) return

  if (!conversationService.recordSessionPermissionMode(sessionId, mode)) return
  void migrationMaintenance.track(persistSessionPermissionMode(sessionId, mode)).catch((err) => {
    console.warn(`[WS] Failed to persist CLI permission mode broadcast for ${sessionId}:`, err)
  })
}

type RuntimeSettings = RuntimeModes & {
  cliRuntimeId?: ClaudeCodeRuntimeId
  permissionMode?: string
  model?: string
  effort?: string
  thinking?: 'disabled'
  providerId?: string | null
}

async function getDefaultOpenAIReasoningEffort(modelId: string): Promise<string> {
  const catalog = await getDesktopOpenAICodexModelCatalog()
  return getOpenAIModelCatalogEntry(modelId, catalog)?.defaultReasoningEffort ?? 'medium'
}

async function getGrokReasoningEfforts(modelId: string): Promise<{
  modelId: string
  defaultEffort?: string
  supportedEfforts: string[]
}> {
  const catalog = await getDesktopGrokModelCatalog()
  const resolvedModelId = resolveGrokModel(modelId)
  const model = catalog.find((entry) => entry.value === resolvedModelId)
  return {
    // A refreshed selection can outlive the in-memory catalog. Only known
    // compatibility aliases may change its ID; another model's metadata must
    // never turn a concrete saved model into the bundled default.
    modelId: resolvedModelId,
    ...(model?.reasoningEffort ? { defaultEffort: model.reasoningEffort } : {}),
    supportedEfforts: model?.supportsReasoningEffort === false
      ? []
      : model?.reasoningEfforts ?? [...MODEL_REASONING_EFFORTS],
  }
}

async function resolveRuntimeEffort(
  providerId: string | null | undefined,
  modelId: string,
  effort: string,
): Promise<{ valid: boolean; effort?: string }> {
  if (isGrokOfficialProviderId(providerId)) {
    const { supportedEfforts } = await getGrokReasoningEfforts(modelId)
    return supportedEfforts.includes(effort)
      ? { valid: true, effort }
      : { valid: false }
  }
  if (providerId === null || providerId === undefined) {
    return VALID_CLAUDE_EFFORT_LEVELS.has(effort)
      ? { valid: true, effort }
      : { valid: false }
  }
  if (isOpenAIOfficialProviderId(providerId)) {
    if (!isOpenAIReasoningEffort(effort)) {
      return { valid: false }
    }

    const catalog = await getDesktopOpenAICodexModelCatalog()
    const model = getOpenAIModelCatalogEntry(modelId, catalog)
    return !model || model.supportedReasoningEfforts.includes(effort)
      ? { valid: true, effort }
      : { valid: false }
  }

  if (!isModelReasoningEffort(effort)) return { valid: false }
  const provider = await providerService.getProvider(providerId).catch(() => null)
  if (!provider) return { valid: false }
  const providerKind = getPresetReasoningProviderKind(provider.presetId)
  const normalizedEffort = normalizeModelReasoningEffort(
    modelId,
    effort,
    resolveEchoFlowSiHubFormat(provider.credentialSource, modelId) ?? provider.apiFormat ?? 'anthropic',
    getModelReasoningCapabilityOverride(
      modelId,
      provider.models,
      getPresetDefaultEnv(provider.presetId),
    ),
    providerKind,
  )
  if (providerKind === 'zhipu_standard_api' && !normalizedEffort) {
    return { valid: false }
  }
  return {
    valid: true,
    ...(normalizedEffort ? { effort: normalizedEffort } : {}),
  }
}

async function normalizeSavedProviderRuntimeEffort(
  providerId: string,
  modelId: string,
  effort: string | undefined,
): Promise<string | undefined> {
  const provider = await providerService.getProvider(providerId).catch(() => null)
  if (!provider) return effort

  const apiFormat = resolveEchoFlowSiHubFormat(provider.credentialSource, modelId) ?? provider.apiFormat ?? 'anthropic'
  const capabilitiesOverride = getModelReasoningCapabilityOverride(
    modelId,
    provider.models,
    getPresetDefaultEnv(provider.presetId),
  )
  const providerKind = getPresetReasoningProviderKind(provider.presetId)
  const profile = resolveModelReasoningProfile(
    modelId,
    apiFormat,
    capabilitiesOverride,
    providerKind,
  )
  const normalizedEffort = effort && isModelReasoningEffort(effort)
    ? normalizeModelReasoningEffort(
      modelId,
      effort,
      apiFormat,
      capabilitiesOverride,
      providerKind,
    )
    : undefined
  return normalizedEffort ?? profile?.defaultReasoningEffort ?? effort
}

function isKnownRuntimeProviderId(
  providerId: string,
  providers: Array<{ id: string }>,
): boolean {
  return (
    isOpenAIOfficialProviderId(providerId) ||
    isGrokOfficialProviderId(providerId) ||
    isDeepSeekAccountProviderId(providerId) ||
    providers.some((provider) => provider.id === providerId)
  )
}

export async function getRuntimeSettings(sessionId?: string): Promise<RuntimeSettings> {
  const launchInfo = sessionId
    ? await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
    : null
  const cliRuntimeId = resolveClaudeCodeRuntimeId(
    (sessionId ? cliRuntimeOverrides.get(sessionId) : undefined) ?? launchInfo?.cliRuntimeId,
  )
  const sessionPermissionMode = sessionId
    ? launchInfo?.permissionMode ?? await getSessionPermissionMode(sessionId)
    : undefined
  const persistedRuntimeOverride =
    launchInfo?.runtimeModelId
      ? {
          providerId: launchInfo.runtimeProviderId ?? null,
          modelId: launchInfo.runtimeModelId,
          ...(launchInfo.effortLevel ? { effort: launchInfo.effortLevel } : {}),
          ...readRuntimeModes(launchInfo),
        }
      : undefined
  const runtimeOverride = sessionId
    ? runtimeOverrides.get(sessionId) ?? persistedRuntimeOverride
    : undefined
  if (runtimeOverride) {
    if (sessionId && strictCollaborationRuntimeSessions.has(sessionId)) {
      await resolveSessionRuntime({}, { providerId: runtimeOverride.providerId, modelId: runtimeOverride.modelId,
        ...(runtimeOverride.effort ? { effortLevel: runtimeOverride.effort } : {}),
        ...(runtimeOverride.openAIFastMode !== undefined ? { openAIFastMode: runtimeOverride.openAIFastMode } : {}),
      })
    }
    if (typeof runtimeOverride.providerId === 'string') {
      const { providers } = await providerService.listProviders()
      const providerExists = isKnownRuntimeProviderId(runtimeOverride.providerId, providers)
      if (!providerExists) {
        if (sessionId && strictCollaborationRuntimeSessions.has(sessionId)) throw ApiError.conflict('The selected collaboration provider is unavailable; choose another model')
        console.warn(
          `[WS] Ignoring stale runtime provider id for ${sessionId}: ${runtimeOverride.providerId}`,
        )
        runtimeOverrides.delete(sessionId!)
        const defaults = await getDefaultRuntimeSettings()
        return {
          ...defaults,
          cliRuntimeId,
          model: await resolveDefaultRuntimeModel(defaults),
          permissionMode: sessionPermissionMode ?? defaults.permissionMode,
        }
      }
    }

    const userSettings = await settingsService.getUserSettings()
    const thinking = resolveDesktopThinkingMode(
      userSettings,
      runtimeOverride.providerId,
    )
    let effort = runtimeOverride.effort
    if (isOpenAIOfficialProviderId(runtimeOverride.providerId)) {
      const catalog = await getDesktopOpenAICodexModelCatalog()
      const model = getOpenAIModelCatalogEntry(runtimeOverride.modelId, catalog)
      // Saved selections may outlive a model's supported effort catalog. The
      // explicit WS selection path stays strict; restoration uses its default.
      effort = effort && isOpenAIReasoningEffort(effort) &&
        (!model || model.supportedReasoningEfforts.includes(effort))
        ? effort
        : model?.defaultReasoningEffort ?? 'medium'
    } else if (isGrokOfficialProviderId(runtimeOverride.providerId)) {
      const grokEffort = await getGrokReasoningEfforts(runtimeOverride.modelId)
      if (sessionId && strictCollaborationRuntimeSessions.has(sessionId) && grokEffort.modelId !== runtimeOverride.modelId) throw ApiError.conflict('The selected collaboration model is unavailable; choose another model')
      runtimeOverride.modelId = grokEffort.modelId
      effort = effort && grokEffort.supportedEfforts.includes(effort)
        ? effort
        : grokEffort.defaultEffort
    } else if (typeof runtimeOverride.providerId === 'string') {
      effort = await normalizeSavedProviderRuntimeEffort(
        runtimeOverride.providerId,
        runtimeOverride.modelId,
        effort,
      )
    } else if (runtimeOverride.providerId === null) {
      runtimeOverride.modelId = await resolveClaudeOfficialRuntimeModel(
        runtimeOverride.modelId,
      ) ?? runtimeOverride.modelId
    }

    return {
      cliRuntimeId,
      permissionMode: sessionPermissionMode ?? await settingsService.getPermissionMode().catch(() => undefined),
      model: runtimeOverride.modelId,
      effort,
      thinking,
      providerId: runtimeOverride.providerId,
      ...(runtimeOverride.providerId === null ? readRuntimeModes(runtimeOverride) : {}),
      openAIFastMode: isOpenAIOfficialProviderId(runtimeOverride.providerId) && runtimeOverride.openAIFastMode === true,
    }
  }

  if (sessionId && strictCollaborationRuntimeSessions.has(sessionId)) {
    const { activeId } = await providerService.listProviders()
    await resolveSessionRuntime({ providerId: activeId }, { providerId: activeId, modelId: 'default' })
  }
  const defaults = await getDefaultRuntimeSettings()
  return {
    ...defaults,
    cliRuntimeId,
    permissionMode: sessionPermissionMode ?? defaults.permissionMode,
    effort: launchInfo?.effortLevel ?? defaults.effort,
  }
}

async function getSessionPermissionMode(sessionId: string): Promise<string | undefined> {
  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
  return launchInfo?.permissionMode
}

async function resolveDefaultRuntimeModel(runtime: RuntimeSettings): Promise<string> {
  if (runtime.model) return runtime.model
  if (runtime.providerId) {
    return (await providerService.getProviderRuntimeEnv(runtime.providerId)).ANTHROPIC_MODEL
  }
  return (await providerService.getOfficialProviderModels('claude-official')).main
}

async function getDefaultRuntimeSettings(): Promise<RuntimeSettings> {
  // Check if a custom provider is active
  const { providers, activeId } = await providerService.listProviders()
  let resolvedActiveId = activeId
  if (activeId && !isKnownRuntimeProviderId(activeId, providers)) {
    console.warn(`[WS] Active provider id is stale, falling back to official provider: ${activeId}`)
    resolvedActiveId = null
    await providerService.activateOfficial()
  }

  const userSettings = await settingsService.getUserSettings()
  const providerSettings = resolvedActiveId
    ? await providerService.getManagedSettings()
    : undefined
  const modelSettings = providerSettings ?? userSettings
  const modelContext =
    typeof modelSettings.modelContext === 'string' && modelSettings.modelContext.trim()
      ? modelSettings.modelContext
      : undefined
  let effort =
    typeof userSettings.effort === 'string' && userSettings.effort.trim()
      ? userSettings.effort
      : undefined
  const thinking = resolveDesktopThinkingMode(userSettings, resolvedActiveId)

  let model: string | undefined
  if (resolvedActiveId) {
    // Provider is active — only consult provider-managed cc-haha settings.
    // Global ~/.claude/settings.json model values must not bleed into provider mode.
    const baseModel =
      typeof modelSettings.model === 'string' && modelSettings.model.trim()
        ? modelSettings.model
        : ''
    if (baseModel) {
      model = baseModel
      if (modelContext) model += `:${modelContext}`
    }
    if (isOpenAIOfficialProviderId(resolvedActiveId)) {
      model = model || OPENAI_DEFAULT_MAIN_MODEL
      effort = await getDefaultOpenAIReasoningEffort(model)
    } else if (isGrokOfficialProviderId(resolvedActiveId)) {
      model = model || GROK_DEFAULT_MAIN_MODEL
      effort = (await getGrokReasoningEfforts(model)).defaultEffort
    } else if (isDeepSeekAccountProviderId(resolvedActiveId)) {
      // Built-in, so absent from the saved list; its models are the preset's.
      model = model || DEEPSEEK_ACCOUNT_PROVIDER.models.main
      effort = await normalizeSavedProviderRuntimeEffort(resolvedActiveId, model, effort)
    } else {
      const activeProvider = providers.find((provider) => provider.id === resolvedActiveId)
      effort = await normalizeSavedProviderRuntimeEffort(
        resolvedActiveId,
        model ?? activeProvider?.models.main ?? '',
        effort,
      )
    }
  } else {
    // Claude Official is represented by a null provider id. Only a valid
    // desktop-managed Claude OAuth token activates the subscription-aware
    // resolver; API-key/PAYG and original third-party settings keep the old path.
    const baseModel =
      typeof userSettings.model === 'string' && userSettings.model.trim()
        ? userSettings.model
        : undefined
    const claudeOfficialModel = await resolveClaudeOfficialRuntimeModel(baseModel)
    model = claudeOfficialModel
      ?? (baseModel ? (modelContext ? `${baseModel}:${modelContext}` : baseModel) : undefined)
  }

  return {
    permissionMode: await settingsService.getPermissionMode().catch(() => undefined),
    model,
    effort,
    thinking,
    providerId: resolvedActiveId,
  }
}

function resolveDesktopThinkingMode(
  settings: Record<string, unknown>,
  providerId?: string | null,
): 'disabled' | undefined {
  if (isOpenAIOfficialProviderId(providerId)) return undefined
  return settings.alwaysThinkingEnabled === false ? 'disabled' : undefined
}

async function buildSessionStartupDiagnosticMessage(
  sessionId: string,
  cause: string,
): Promise<string> {
  const lines = [
    cause,
    '',
    'Desktop service diagnostics:',
    `- sessionId: ${sessionId}`,
  ]

  try {
    const recentWorkDir = lastResolvedStartupWorkDirs.get(sessionId)
    const workDir =
      recentWorkDir ||
      conversationService.getSessionWorkDir(sessionId) ||
      await sessionService.getSessionWorkDir(sessionId)
    lines.push(`- workDir: ${workDir ?? '(unknown)'}`)
  } catch (err) {
    lines.push(`- workDir: failed to resolve (${err instanceof Error ? err.message : String(err)})`)
  }

  const runtimeOverride = runtimeOverrides.get(sessionId)
  if (runtimeOverride) {
    lines.push(`- runtimeOverride.providerId: ${runtimeOverride.providerId ?? '(official)'}`)
    lines.push(`- runtimeOverride.modelId: ${runtimeOverride.modelId}`)
    lines.push(`- runtimeOverride.effort: ${runtimeOverride.effort ?? '(auto)'}`)
  } else {
    lines.push('- runtimeOverride: (none)')
  }

  try {
    const { providers, activeId } = await providerService.listProviders()
    lines.push(`- activeProviderId: ${activeId ?? '(official)'}`)
    lines.push(`- configuredProviders: ${providers.length}`)
    if (providers.length > 0) {
      lines.push(
        `- providerIndex: ${providers
          .map((provider) => `${provider.name} (${provider.id})`)
          .join(', ')}`,
      )
    }
  } catch (err) {
    lines.push(`- providers: failed to read (${err instanceof Error ? err.message : String(err)})`)
  }

  return lines.join('\n')
}

function enqueueRuntimeTransition(
  sessionId: string,
  transition: () => Promise<void>,
): Promise<void> {
  const previous = runtimeTransitionPromises.get(sessionId) ?? Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(transition)
    .finally(() => {
      if (runtimeTransitionPromises.get(sessionId) === next) {
        runtimeTransitionPromises.delete(sessionId)
      }
    })
  runtimeTransitionPromises.set(sessionId, next)
  return next
}

async function waitForRuntimeTransitionBeforeUserTurn(
  ws: SessionConnection,
  sessionId: string,
  replyAnchor?: string | null,
): Promise<{ ok: boolean; waited: boolean }> {
  // Stop may replace the admission token before the old result callback runs,
  // or force-kill the CLI without a result. Settle its selections before input.
  applyDeferredRuntimeRestartAfterActiveTurn(ws, sessionId)
  let waited = false
  let pendingRuntimeTransition = runtimeTransitionPromises.get(sessionId)
  while (pendingRuntimeTransition) {
    waited = true
    try {
      await pendingRuntimeTransition
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      void diagnosticsService.recordEvent({
        type: 'runtime_transition_failed',
        severity: 'error',
        sessionId,
        summary: errMsg,
        details: err,
      })
      console.error(`[WS] Runtime transition failed before handling user message for ${sessionId}: ${errMsg}`)
      sendMessage(ws, {
        type: 'error', replyAnchor,
        message: `Failed to switch provider/model: ${errMsg}`,
        code: 'CLI_RESTART_FAILED',
      })
      sendMessage(ws, { type: 'status', state: 'idle' })
      failSessionChatActivity(sessionId)
      return { ok: false, waited }
    }

    const nextTransition = runtimeTransitionPromises.get(sessionId)
    pendingRuntimeTransition =
      nextTransition && nextTransition !== pendingRuntimeTransition
        ? nextTransition
        : undefined
  }

  const rejectedCliRuntime = rejectedCliRuntimeConfigs.get(sessionId)
  const rejectedConfig = rejectedRuntimeConfigs.get(sessionId)
  if (rejectedCliRuntime || rejectedConfig) {
    const message = rejectedCliRuntime
      ? `The message was not sent. ${rejectedCliRuntime} Select a valid CLI runtime, then retry.`
      : `The message was not sent. ${rejectedConfig} Select a valid model and reasoning effort, then retry.`
    sendMessage(ws, { type: 'error', replyAnchor, message, code: 'USER_TURN_FAILED', retryable: true })
    sendMessage(ws, { type: 'status', state: 'idle' })
    failSessionChatActivity(sessionId)
    emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'result', is_error: true, result: message } })
    return { ok: false, waited }
  }

  return { ok: true, waited }
}

/**
 * Send a message to a specific session's WebSocket (for use by services)
 */
export function sendThemePreview(
  source: AntigravityLocalTools, sessionId: string, draft: Extract<ServerMessage, { type: 'theme_preview' }>['draft'],
) {
  let delivered = false
  for (const client of activeSessions.get(sessionId) ?? []) {
    if (client.data.localTools !== source || !client.data.localRuntimeControl) continue
    sendMessage(client, { type: 'theme_preview', draft })
    delivered = true
  }
  return delivered
}

export function sendBrowserActivities(source: BrowserSessions, sessionId: string, activities: BrowserSummary[]) {
  for (const client of activeSessions.get(sessionId) ?? []) {
    if (client.data.browserSessions === source) sendMessage(client, { type: 'browser_activity', sessionId, activities })
  }
}

export function sendToSession(sessionId: string, message: ServerMessage): boolean {
  const clients = activeSessions.get(sessionId)
  if (!clients || clients.size === 0) return false
  for (const ws of clients) {
    sendMessage(ws, message)
  }
  return true
}

export function updateSessionSlashCommands(
  sessionId: string,
  commands: unknown[],
  options: { notifyClient?: boolean } = {},
): SessionSlashCommand[] {
  const normalized = commands
    .map(normalizeSessionSlashCommand)
    .filter((command): command is SessionSlashCommand => command !== null)

  sessionSlashCommands.set(sessionId, normalized)

  if (options.notifyClient !== false) {
    sendToSession(sessionId, {
      type: 'system_notification',
      subtype: 'slash_commands',
      data: normalized,
    })
  }

  return normalized
}

function normalizeSessionSlashCommand(command: unknown): SessionSlashCommand | null {
  if (typeof command === 'string') {
    return command.trim() ? { name: command, description: '' } : null
  }
  if (!command || typeof command !== 'object') return null

  const record = command as {
    name?: unknown
    command?: unknown
    description?: unknown
    argumentHint?: unknown
  }
  const name =
    typeof record.name === 'string'
      ? record.name
      : typeof record.command === 'string'
        ? record.command
        : ''
  if (!name.trim()) return null

  return {
    name,
    description: typeof record.description === 'string' ? record.description : '',
    ...(typeof record.argumentHint === 'string' ? { argumentHint: record.argumentHint } : {}),
  }
}

export function closeSessionConnection(sessionId: string, reason = 'session closed'): boolean {
  const cleanupTimer = sessionCleanupTimers.get(sessionId)
  if (cleanupTimer) {
    clearTimeout(cleanupTimer)
    sessionCleanupTimers.delete(sessionId)
  }
  computerUseApprovalService.cancelSession(sessionId)
  conversationService.clearOutputCallbacks(sessionId)
  cleanupSessionRuntimeState(sessionId)

  const clients = activeSessions.get(sessionId)
  if (!clients || clients.size === 0) return false

  activeSessions.delete(sessionId)
  syncPromptSuggestionClient(sessionId)
  for (const ws of clients) {
    if (ws.data.runtimeHost) cancelRuntimeSuggestion(ws.data.runtimeHost, sessionId)
    if (activePetClient === ws) activePetClient = null
    clientOutputCallbacks.delete(ws)
    ws.close(1000, reason)
  }
  return true
}

export function getActiveSessionIds(): string[] {
  return Array.from(activeSessions.keys())
}

export function __resetWebSocketHandlerStateForTests(): void {
  mobileActivityClock.clear()
  strictCollaborationRuntimeSessions.clear()
  for (const timer of sessionCleanupTimers.values()) clearTimeout(timer)
  for (const timer of backgroundTaskCleanupTimers.values()) clearTimeout(timer)
  for (const timer of prewarmIdleTimers.values()) clearTimeout(timer)
  for (const remove of sessionDisconnectWatchers.values()) remove()
  for (const tasks of activeAgentTasks.values()) {
    for (const task of tasks.values()) clearAgentStopFinalizationRetry(task)
  }
  activeSessions.clear()
  activePetClient = null
  clientOutputCallbacks.clear()
  taskNotificationPersistence.clear()
  sessionTranscriptEpochs.clear()
  sessionCleanupTimers.clear()
  startupDeferredDisconnectCleanups.clear()
  backgroundTaskCleanupTimers.clear()
  sessionDisconnectWatchers.clear()
  prewarmPendingSessions.clear()
  prewarmedSessions.clear()
  prewarmIdleTimers.clear()
  activeUserTurns.clear()
  executingInputUuids.clear()
  imReplyReceipts.clear()
  activeCliRuns.clear()
  cliRunsAwaitingBackgroundTasks.clear()
  activeBackgroundTaskIds.clear()
  activeAgentTasks.clear()
  activeNonAgentTasks.clear()
  authoritativeStoppedTaskIds.clear()
  agentStopRequestedSessions.clear()
  nonAgentStopRequestedSessions.clear()
  runtimeExitStoppedSessions.clear()
  runtimeExitFailedSessions.clear()
  pendingInterruptedTurnResults.clear()
  sessionClearInProgress.clear()
  sessionStopRequested.clear()
  terminalSessionChatStates.clear()
  legacyQueuedSessionChats.clear()
  interruptedSessionChats.clear()
  runtimeTransitionPromises.clear()
  planApprovalTransitions.clear()
  sessionStartupPromises.clear()
  for (const [sessionId, callback] of sessionTurnObservers) {
    conversationService.removeOutputCallback(sessionId, callback)
  }
  sessionTurnObservers.clear()
  runtimeOverrides.clear()
  cliRuntimeOverrides.clear()
  deferredCliRuntimeRestarts.clear()
  rejectedCliRuntimeConfigs.clear()
  rejectedRuntimeConfigs.clear()
  runtimeOverrideVersions.clear()
  deferredRuntimeRestarts.clear()
  deferredPermissionModes.clear()
}

export function __markPrewarmPendingForTests(sessionId: string): void {
  prewarmPendingSessions.add(sessionId)
}

/** Test hook: mark a session as mid-turn so disconnect keeps the CLI alive. */
export function __markActiveTurnForTests(sessionId: string): void {
  beginSessionChatActivity(sessionId)
  activeUserTurns.set(sessionId, { messageSent: true })
}

/**
 * Test hook: register a user turn still in the pre-send (messageSent:false)
 * window — i.e. the CLI-startup window before messageSent becomes true.
 */
export function __registerPendingUserTurnForTests(sessionId: string): void {
  beginSessionChatActivity(sessionId)
  activeUserTurns.set(sessionId, { messageSent: false })
}

/** Test hook: hold user admission in the shared CLI-startup seam. */
export function __registerPendingSessionStartupForTests(
  sessionId: string,
  startup: Promise<void>,
): void {
  sessionStartupPromises.set(sessionId, startup)
  const clearStartup = () => {
    if (sessionStartupPromises.get(sessionId) === startup) {
      sessionStartupPromises.delete(sessionId)
    }
  }
  void startup.then(clearStartup, clearStartup)
}

/** Test hook: put a deterministic barrier ahead of user/clear admission. */
export function __enqueueRuntimeTransitionForTests(
  sessionId: string,
  transition: Promise<void>,
): Promise<void> {
  return enqueueRuntimeTransition(sessionId, () => transition)
}

export function __resolveRuntimeRestartWorkDirForTests(sessionId: string): Promise<string> {
  return resolveRuntimeRestartWorkDir(sessionId)
}

/** Test hook: settle a registered turn through the same CLI-result seam. */
export function __settleActiveTurnForTests(sessionId: string, cliMsg: any): void {
  settleSessionChatActivity(sessionId, cliMsg)
  activeUserTurns.delete(sessionId)
}

/** Test hook: simulate CLI startup completing after the last client left. */
export function __refreshDisconnectedTurnCleanupWatcherForTests(sessionId: string): void {
  refreshDisconnectedTurnCleanupWatcher(sessionId)
}

/** Test hook: arm the prewarm idle timer for a session, as markPrewarmed does. */
export function __markPrewarmedForTests(sessionId: string): void {
  markPrewarmed(sessionId)
}
