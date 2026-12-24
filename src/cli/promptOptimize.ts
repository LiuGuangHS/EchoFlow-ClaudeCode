import {
  SDKControlCancelOptimizePromptRequestSchema,
  SDKControlOptimizePromptRequestSchema,
} from '../entrypoints/sdk/controlSchemas.js'
import type { CacheSafeParams } from '../utils/forkedAgent.js'
import { PROMPT_OPTIMIZE_TIMEOUT_MS, runPromptOptimize } from '../utils/promptOptimize.js'

/** Owned by one CLI input stream. Replayed control frames must never trigger another query. */
export function createPromptOptimizeControl(
  snapshot: () => Promise<CacheSafeParams>,
  timeoutMs = PROMPT_OPTIMIZE_TIMEOUT_MS,
) {
  let active: { id: string; controller: AbortController } | undefined
  const recent = new Set<string>()
  function remember(id: string) {
    recent.add(id)
    if (recent.size > 1000) recent.delete(recent.values().next().value!)
  }

  async function handle(request: unknown) {
    const cancel = SDKControlCancelOptimizePromptRequestSchema().safeParse(request)
    if (cancel.success) {
      const id = cancel.data.request_id
      remember(id)
      if (active?.id !== id) return { cancelled: false }
      active.controller.abort(new Error('Draft optimization cancelled'))
      return { cancelled: true }
    }
    const parsed = SDKControlOptimizePromptRequestSchema().safeParse(request)
    if (!parsed.success) throw new Error('Invalid draft optimization request')
    const { request_id: id, prompt } = parsed.data
    if (recent.has(id)) throw new Error('Draft optimization request already handled')
    remember(id)
    if (active) throw new Error('Draft optimization is already running')
    const controller = new AbortController()
    active = { id, controller }
    const { signal } = controller
    const timeout = setTimeout(() => controller.abort(new Error('Draft optimization timed out')), timeoutMs)
    const stopped = Promise.withResolvers<never>()
    const abort = () => stopped.reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    try {
      const cacheSafeParams = await Promise.race([snapshot(), stopped.promise])
      signal.throwIfAborted()
      const optimized = await Promise.race([runPromptOptimize({ prompt, cacheSafeParams, signal }), stopped.promise])
      signal.throwIfAborted()
      return optimized
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      active = undefined
    }
  }

  return { handle, close: () => active?.controller.abort(new Error('CLI input closed')) }
}
