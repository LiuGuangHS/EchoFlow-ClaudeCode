import { z } from 'zod/v4'
import { PROMPT_OPTIMIZE_MAX_CHARS } from '../../utils/promptOptimize.js'
import { ApiError } from '../middleware/errorHandler.js'
import type { ApiRequestContext } from '../remoteBrowserPolicy.js'
import { sessionService } from '../services/sessionService.js'

const MAX_BODY_BYTES = 1024 * 1024

export async function readSessionPromptBody(req: Request, label = 'Side question'): Promise<unknown> {
  const reader = req.body?.getReader()
  if (!reader) throw ApiError.badRequest('JSON body is required')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY_BYTES) {
        await reader.cancel()
        throw new ApiError(413, label + ' body is too large', 'BODY_TOO_LARGE')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  try { return JSON.parse(new TextDecoder().decode(bytes)) } catch { throw ApiError.badRequest('Invalid JSON body') }
}

const text = z.string().max(PROMPT_OPTIMIZE_MAX_CHARS).trim().min(1)
const identifier = z.string().trim().min(1).max(512).regex(/^[^\u0000-\u001f\u007f]+$/)
const draft = z.strictObject({ text })
const newDraft = z.strictObject({
  text, providerId: identifier.nullable().optional(), modelId: identifier.optional(),
})

export async function handleOptimizeDraft(req: Request, sessionId: string | undefined, context: ApiRequestContext) {
  if (req.method !== 'POST') return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 })
  const access = context.promptAssist
  if (!access) throw new ApiError(403, 'Prompt assistance requires a connected client', 'FORBIDDEN')
  const signal = AbortSignal.any([req.signal, access.signal])
  signal.throwIfAborted()
  const value = await readSessionPromptBody(req, 'Draft')
  const parsed = (sessionId ? draft : newDraft).safeParse(value)
  if (!parsed.success) throw ApiError.badRequest('Invalid prompt optimization request')
  const { text, ...selection } = parsed.data as z.infer<typeof newDraft>
  const launch = sessionId ? await sessionService.getSessionLaunchInfo(sessionId) : undefined
  if (sessionId && !launch) throw ApiError.notFound('Session not found')
  signal.throwIfAborted()
  let result: string
  if (launch?.executionBinding?.driverId === 'antigravity-acp' || selection.providerId === 'antigravity-acp') {
    const { optimizeRuntimeDraft } = await import('../services/runtimePromptAssist.js')
    result = await optimizeRuntimeDraft(access.host, sessionId, text, signal, selection.modelId)
  } else {
    const { optimizeSessionDraft, optimizeNewDraft } = await import('../services/promptOptimizeService.js')
    result = sessionId ? await optimizeSessionDraft(sessionId, text, signal) : await optimizeNewDraft(text, signal, selection)
  }
  signal.throwIfAborted()
  return Response.json({ text: result }, { headers: { 'Cache-Control': 'no-store' } })
}
