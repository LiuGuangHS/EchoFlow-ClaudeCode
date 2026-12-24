import type {
  AsyncHookJSONOutput,
  HookEvent,
  SyncHookJSONOutput,
} from 'src/entrypoints/agentSdkTypes.js'
import { logForDebugging } from '../debug.js'
import type { ShellCommand } from '../ShellCommand.js'
import { invalidateSessionEnvCache } from '../sessionEnvironment.js'
import { jsonParse } from '../slowOperations.js'
import { emitHookResponse, startHookProgressInterval } from './hookEvents.js'

export type PendingAsyncHook = {
  processId: string
  hookId: string
  hookName: string
  hookEvent: HookEvent | 'StatusLine' | 'FileSuggestion'
  toolName?: string
  pluginId?: string
  startTime: number
  timeout: number
  command: string
  responseAttachmentSent: boolean
  shellCommand?: ShellCommand
  stopProgressInterval: () => void
}

type HookResponse = Pick<PendingAsyncHook, 'processId' | 'hookName' | 'hookEvent' | 'toolName' | 'pluginId'> & {
  response: SyncHookJSONOutput
  stdout: string
  stderr: string
  exitCode: number
}

type RegisteredHook = PendingAsyncHook & {
  shellCommand: ShellCommand
  timer: ReturnType<typeof setTimeout>
  completion?: Promise<HookResponse | undefined>
}

const pendingHooks = new Map<string, RegisteredHook>()

export function registerPendingAsyncHook({
  processId,
  hookId,
  asyncResponse,
  hookName,
  hookEvent,
  command,
  shellCommand,
  toolName,
  pluginId,
}: {
  processId: string
  hookId: string
  asyncResponse: AsyncHookJSONOutput
  hookName: string
  hookEvent: HookEvent | 'StatusLine' | 'FileSuggestion'
  command: string
  shellCommand: ShellCommand
  toolName?: string
  pluginId?: string
}): void {
  const previous = pendingHooks.get(processId)
  if (previous) void finalizeHook(previous)
  const timeout = asyncResponse.asyncTimeout || 15000 // Default 15s
  logForDebugging(
    `Hooks: Registering async hook ${processId} (${hookName}) with timeout ${timeout}ms`,
  )
  const stopProgressInterval = startHookProgressInterval({
    hookId,
    hookName,
    hookEvent,
    getOutput: async () => {
      const taskOutput = shellCommand.taskOutput
      if (!taskOutput) {
        return { stdout: '', stderr: '', output: '' }
      }
      const stdout = await taskOutput.getStdout()
      const stderr = taskOutput.getStderr()
      return { stdout, stderr, output: stdout + stderr }
    },
  })
  const hook: RegisteredHook = {
    timer: setTimeout(() => { void finalizeHook(hook) }, timeout),
    processId,
    hookId,
    hookName,
    hookEvent,
    toolName,
    pluginId,
    command,
    startTime: Date.now(),
    timeout,
    responseAttachmentSent: false,
    shellCommand,
    stopProgressInterval,
  }
  hook.timer.unref?.()
  pendingHooks.set(processId, hook)
  // Reap the child immediately, including when there is no next user turn.
  // Only its response remains available to the attachment consumer.
  void shellCommand.result.then(
    () => finalizeHook(hook),
    () => finalizeHook(hook),
  )
}

export function getPendingAsyncHooks(): PendingAsyncHook[] {
  return Array.from(pendingHooks.values()).filter(
    hook => !hook.responseAttachmentSent,
  )
}

function finalizeHook(hook: RegisteredHook): Promise<HookResponse | undefined> {
  // The timer, process exit, polling and session shutdown can all race. Claim
  // ownership synchronously before reading output or calling kill().
  if (!hook.completion) {
    clearTimeout(hook.timer)
    hook.stopProgressInterval()
    hook.completion = Promise.resolve().then(() => collectOutput(hook)).catch(error => {
      logForDebugging(`Hooks: failed to finalize ${hook.hookName}: ${error}`, { level: 'error' })
      return undefined
    }).then(response => {
      if (!response && pendingHooks.get(hook.processId) === hook) pendingHooks.delete(hook.processId)
      return response
    })
  }
  return hook.completion
}

async function collectOutput(hook: RegisteredHook): Promise<HookResponse | undefined> {
  const { shellCommand, hookId, hookName, hookEvent, processId, toolName, pluginId } = hook
  const cancelled = shellCommand.status !== 'completed'
  let stdout = ''
  let stderr = ''
  let exitCode = 1
  try {
    if (cancelled) {
      if (shellCommand.status !== 'killed') shellCommand.kill()
    } else {
      const result = await shellCommand.result
      exitCode = result.code
      stdout = await shellCommand.taskOutput.getStdout()
      stderr = shellCommand.taskOutput.getStderr()
    }
  } catch (error) {
    exitCode = 1
    stderr = String(error)
    return undefined
  } finally {
    shellCommand.cleanup()
    emitHookResponse({
      hookId, hookName, hookEvent, stdout, stderr, output: stdout + stderr, exitCode,
      outcome: cancelled ? 'cancelled' : exitCode === 0 ? 'success' : 'error',
    })
  }
  if (cancelled || !stdout.trim()) return undefined

  let response: SyncHookJSONOutput = {}
  for (const line of stdout.split('\n')) {
    if (!line.trim().startsWith('{')) continue
    try {
      const parsed = jsonParse(line.trim())
      if (!('async' in parsed)) {
        response = parsed
        break
      }
    } catch {
      // Mixed text and JSON output is supported.
    }
  }
  return { processId, response, hookName, hookEvent, toolName, pluginId, stdout, stderr, exitCode }
}

export async function checkForAsyncHookResponses(): Promise<HookResponse[]> {
  const hooks = [...pendingHooks.values()].filter(hook =>
    hook.completion || hook.shellCommand.status === 'completed' || hook.shellCommand.status === 'killed')
  const results = await Promise.all(hooks.map(finalizeHook))
  const responses: HookResponse[] = []
  for (const [index, hook] of hooks.entries()) {
    const response = results[index]
    if (!response || pendingHooks.get(hook.processId) !== hook) continue
    hook.responseAttachmentSent = true
    pendingHooks.delete(hook.processId)
    responses.push(response)
  }
  if (responses.some(response => response.hookEvent === 'SessionStart')) invalidateSessionEnvCache()
  return responses
}

export function removeDeliveredAsyncHooks(processIds: string[]): void {
  for (const processId of processIds) {
    const hook = pendingHooks.get(processId)
    if (hook && hook.responseAttachmentSent) {
      logForDebugging(`Hooks: Removing delivered hook ${processId}`)
      hook.stopProgressInterval()
      pendingHooks.delete(processId)
    }
  }
}

export async function finalizePendingAsyncHooks(): Promise<void> {
  const hooks = [...pendingHooks.values()]
  pendingHooks.clear()
  await Promise.all(hooks.map(finalizeHook))
}

// Test utility function to clear all hooks
export function clearAllAsyncHooks(): void {
  void finalizePendingAsyncHooks()
}
