import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { assertDirectTransportAllowed } from '../../services/localRedactionGuard.js'
import { createPrivateStorageTempDirectory } from '../../utils/cachePaths.js'
import {
  buildPromptOptimizeUserMessage,
  cleanOptimizedPrompt,
  DRAFT_OPTIMIZE_INSTRUCTIONS,
  PROMPT_OPTIMIZE_MAX_CHARS,
  PROMPT_OPTIMIZE_TIMEOUT_MS,
} from '../../utils/promptOptimize.js'
import { ApiError } from '../middleware/errorHandler.js'
import { CLAUDE_OFFICIAL_PROVIDER_ID } from '../types/provider.js'
import type { ClaudeCodeRuntimeId } from './claudeCodeRuntimeService.js'
import { normalizeExplicitClaudeOfficialModelId } from './claudeOfficialRuntime.js'
import { conversationService } from './conversationService.js'
import { ProviderService } from './providerService.js'
import { providerTextCompletion } from './providerTextCompletion.js'
import { sessionService, type MessageEntry } from './sessionService.js'

const providers = new ProviderService()
const identifier = z.string().trim().min(1).max(512).regex(/^[^\u0000-\u001f\u007f]+$/)
const selectionSchema = z.strictObject({ providerId: identifier.nullable().optional(), modelId: identifier.optional() })
type Selection = z.infer<typeof selectionSchema>
const active = new Set<string | null>()

function cancelled(timedOut: boolean): ApiError {
  return timedOut
    ? new ApiError(504, 'Draft optimization timed out', 'PROMPT_OPTIMIZE_TIMEOUT')
    : new ApiError(499, 'Draft optimization cancelled', 'PROMPT_OPTIMIZE_CANCELLED')
}

export async function optimizeDraftRequest(
  sessionId: string | null,
  text: string,
  caller: AbortSignal,
  run: (prompt: string, signal: AbortSignal) => Promise<string>,
): Promise<string> {
  const prompt = typeof text === 'string' ? text.trim() : ''
  if (!prompt || prompt.length > PROMPT_OPTIMIZE_MAX_CHARS) throw ApiError.badRequest('Invalid draft length')
  if (caller.aborted) throw cancelled(caller.reason?.name === 'TimeoutError')
  if (active.has(sessionId)) throw ApiError.conflict('Draft optimization is already in progress')
  active.add(sessionId)
  const controller = new AbortController()
  const { signal } = controller
  const stopped = Promise.withResolvers<never>()
  const abort = () => controller.abort(cancelled(caller.reason?.name === 'TimeoutError'))
  const reject = () => stopped.reject(signal.reason)
  caller.addEventListener('abort', abort, { once: true })
  signal.addEventListener('abort', reject, { once: true })
  const timer = setTimeout(() => controller.abort(cancelled(true)), PROMPT_OPTIMIZE_TIMEOUT_MS)
  try {
    const raw = await Promise.race([run(prompt, signal), stopped.promise])
    signal.throwIfAborted()
    const result = cleanOptimizedPrompt(raw)
    if (!result) throw new ApiError(502, 'Draft optimization returned no text', 'PROMPT_OPTIMIZE_EMPTY')
    return result
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ApiError) throw error
    if (error instanceof Error) {
      if (error.name === 'TimeoutError' || /timed out/i.test(error.message)) throw cancelled(true)
      if (error.name === 'AbortError') throw cancelled(false)
      if (error.message === 'Draft optimization is already running' || error.message === 'Draft optimization request already handled') {
        throw ApiError.conflict(error.message)
      }
      if (/Unsupported control request subtype|CLI session is not running/i.test(error.message)) {
        throw new ApiError(409, 'CLI draft optimization is unavailable', 'PROMPT_OPTIMIZE_NOT_READY')
      }
    }
    // Provider and CLI errors can contain request text or endpoint details.
    throw new ApiError(502, 'Draft optimization failed', 'PROMPT_OPTIMIZE_FAILED')
  } finally {
    clearTimeout(timer)
    caller.removeEventListener('abort', abort)
    signal.removeEventListener('abort', reject)
    active.delete(sessionId)
  }
}

export function recentConversation(messages: MessageEntry[]): string {
  const parts: string[] = []
  for (const message of messages) {
    if (message.isSidechain || message.parentToolUseId || (message.type !== 'user' && message.type !== 'assistant')) continue
    const content = message.content
    const text = typeof content === 'string' ? content : Array.isArray(content)
      ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
      : ''
    if (text.trim()) parts.push(message.type + ': ' + text.trim())
  }
  return parts.join('\n').slice(-16_000).replace(/^[\uDC00-\uDFFF]/, '')
}

export function buildDraftPromptOptimizeSystemPrompt(workDir?: string): string {
  const name = workDir?.split(/[\\/]/).filter(Boolean).at(-1)?.replace(/[\r\n]/g, ' ').slice(0, 256)
  return name ? DRAFT_OPTIMIZE_INSTRUCTIONS + '\nCurrent project workspace name: ' + name : DRAFT_OPTIMIZE_INSTRUCTIONS
}

type DraftTarget = Selection & {
  sessionId?: string
  workDir?: string
  cliRuntimeId?: ClaudeCodeRuntimeId
  context?: string
}

function checkInactiveSession(sessionId?: string) {
  if (sessionId && conversationService.hasSession(sessionId)) {
    throw ApiError.conflict('Session started during draft preparation')
  }
}

async function runOfficial(
  system: string, user: string, signal: AbortSignal, { sessionId, modelId, cliRuntimeId }: DraftTarget,
): Promise<string> {
  const model = modelId && modelId !== 'default' && modelId !== 'main'
    ? normalizeExplicitClaudeOfficialModelId(modelId) : undefined
  if (model === null) throw ApiError.badRequest('Invalid Claude model')
  await assertDirectTransportAllowed()
  signal.throwIfAborted()
  const { command, env } = await conversationService.preparePromptOptimizeCli(cliRuntimeId)
  signal.throwIfAborted()
  const directory = await createPrivateStorageTempDirectory('draft-')
  try {
    signal.throwIfAborted()
    checkInactiveSession(sessionId)
    // A fresh, single-use CLI is the only recipient of managed Claude auth.
    // Keep the prompt off argv, and inherit neither project tools nor provider overrides.
    const child = Bun.spawn([
      ...command, '--print', '--output-format', 'json', '--no-session-persistence',
      '--max-turns', '1', '--tools', '', '--disable-slash-commands', '--strict-mcp-config',
      '--no-chrome', '--no-computer-use', '--setting-sources', '', '--settings', '{"disableAllHooks":true}',
      '--system-prompt', system,
      ...(model ? ['--model', model] : []),
    ], {
      cwd: directory,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LANG: process.env.LANG,
        HOME: directory, USERPROFILE: directory, CLAUDE_CONFIG_DIR: join(directory, 'config'),
        TMPDIR: directory, TEMP: directory, TMP: directory,
        ECHOFLOW_SKIP_DOTENV: '1', CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1', CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0',
        ECHOFLOW_DISABLE_TERMINAL_SHELL_ENV: '1', CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        CLAUDE_CODE_MAX_RETRIES: '0', CLAUDE_STREAM_TRANSIENT_RETRY_MAX: '0',
        CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
        ...env,
      },
      stdin: Buffer.from(user), stdout: 'pipe', stderr: 'ignore', windowsHide: true,
    })
    let force: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      if (child.exitCode !== null || force) return
      child.kill()
      force = setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL') }, 1000)
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      const output: Uint8Array[] = []
      let bytes = 0
      for await (const chunk of child.stdout) {
        bytes += chunk.byteLength
        if (bytes > 1024 * 1024) throw new Error('CLI reply exceeded its budget')
        output.push(chunk)
      }
      const code = await child.exited
      signal.throwIfAborted()
      if (code !== 0) throw new Error('CLI could not optimize the draft')
      const response = JSON.parse(Buffer.concat(output).toString('utf8'))
      if (response?.type !== 'result' || response.subtype !== 'success' || response.is_error ||
        typeof response.result !== 'string') throw new Error('Invalid CLI result')
      if (response.stop_reason && !['end_turn', 'stop_sequence'].includes(response.stop_reason)) {
        throw new Error('Incomplete CLI result')
      }
      return response.result
    } finally {
      signal.removeEventListener('abort', stop)
      stop()
      await child.exited
      clearTimeout(force)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function completeDraft(prompt: string, signal: AbortSignal, target: DraftTarget): Promise<string> {
  const { sessionId, modelId, workDir, context } = target
  const providerId = target.providerId === undefined ? (await providers.listProviders()).activeId : target.providerId
  signal.throwIfAborted()
  if (providerId === 'antigravity-acp') throw ApiError.conflict('This draft requires its bound runtime')
  const user = buildPromptOptimizeUserMessage(prompt, context)
  const system = buildDraftPromptOptimizeSystemPrompt(workDir)
  if (providerId === null || providerId === CLAUDE_OFFICIAL_PROVIDER_ID) {
    return runOfficial(system, user, signal, target)
  }
  const provider = await providers.getProvider(providerId)
  signal.throwIfAborted()
  checkInactiveSession(sessionId)
  const model = !modelId || modelId === 'default' || modelId === 'main' ? provider.models.main : modelId
  if (!model?.trim()) throw ApiError.conflict('No model configured for this provider')
  const result = await providerTextCompletion({
    provider, modelId: model, sessionId, system, user, signal, maxTokens: 4096,
    timeoutMs: PROMPT_OPTIMIZE_TIMEOUT_MS, attemptTimeoutMs: PROMPT_OPTIMIZE_TIMEOUT_MS,
    reasoningEffort: 'low',
  })
  if (result.ok === true) return result.text
  if (result.reason === 'aborted' || result.reason === 'timeout') throw cancelled(result.reason === 'timeout')
  if (result.reason === 'auth') throw new ApiError(401, 'Provider authentication failed', 'PROMPT_OPTIMIZE_AUTH')
  if (result.reason === 'rate-limit') throw new ApiError(429, 'Provider rate limit exceeded', 'PROMPT_OPTIMIZE_RATE_LIMIT')
  throw new ApiError(502, 'Provider could not optimize the draft', 'PROMPT_OPTIMIZE_FAILED')
}

export async function optimizeSessionDraft(sessionId: string, text: string, signal: AbortSignal): Promise<string> {
  if (!sessionId?.trim()) throw ApiError.badRequest('Missing session id')
  return optimizeDraftRequest(sessionId, text, signal, async (prompt, request) => {
    if (conversationService.hasSession(sessionId)) {
      // A control frame may have reached the model even if its response was lost.
      return conversationService.requestPromptOptimization(sessionId, prompt, request)
    }
    const launch = await sessionService.getSessionLaunchInfo(sessionId)
    request.throwIfAborted()
    if (!launch) throw ApiError.notFound('Session not found')
    if (launch.executionBinding && launch.executionBinding.driverId !== 'legacy-echoflow-runtime') {
      throw ApiError.conflict('This session requires its bound runtime')
    }
    if (launch.runtimeProviderId === undefined) throw ApiError.conflict('Session has no recorded provider')
    const { messages } = await sessionService.getSessionHistoryPage(sessionId, {
      signal: request, limit: 40, projectContext: false, mediaRefs: true,
    })
    request.throwIfAborted()
    checkInactiveSession(sessionId)
    return completeDraft(prompt, request, {
      sessionId, workDir: launch.workDir, cliRuntimeId: launch.cliRuntimeId, context: recentConversation(messages),
      providerId: launch.runtimeProviderId, modelId: launch.runtimeModelId,
    })
  })
}

export async function optimizeNewDraft(text: string, signal: AbortSignal, selection: Selection = {}): Promise<string> {
  const parsed = selectionSchema.safeParse(selection)
  if (!parsed.success) throw ApiError.badRequest('Invalid provider or model')
  return optimizeDraftRequest(null, text, signal, (prompt, request) => completeDraft(prompt, request, parsed.data))
}
