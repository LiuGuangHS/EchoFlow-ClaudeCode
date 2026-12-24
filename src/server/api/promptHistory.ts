import * as path from 'node:path'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import type { ApiRequestContext } from '../remoteBrowserPolicy.js'
import {
  appendPromptHistory, listPromptHistory, MAX_PROMPTS, projectIdentity,
  type PromptHistoryScope,
} from '../services/promptHistoryService.js'
import { sessionService } from '../services/sessionService.js'
import { readSessionPromptBody } from './sessionPrompts.js'
import { isSideChatId } from '../services/sideChatRegistry.js'

const forbidden = () => new ApiError(403, 'Prompt history is outside the requested session', 'FORBIDDEN')
const headers = { 'Cache-Control': 'no-store' }

function directory(value: unknown) {
  if (value === undefined) return
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0') || value.length > 8192) {
    throw ApiError.badRequest('Invalid prompt project')
  }
  return value
}

async function scopeFor(input: Record<string, unknown>, context: ApiRequestContext, write: boolean): Promise<PromptHistoryScope | null> {
  const project = directory(input.project)
  const projectRoot = directory(input.projectRoot)
  const sessionId = input.sessionId
  if (sessionId === undefined) {
    if (context.remoteBrowser || write) throw forbidden()
    if (projectRoot && project && projectIdentity(projectRoot) !== projectIdentity(project)) throw forbidden()
    const selected = project ?? projectRoot
    return selected ? { project: selected } : null
  }
  if (typeof sessionId !== 'string' || !/^[\w-]{1,128}$/.test(sessionId)) throw ApiError.badRequest('Invalid session ID')
  if (isSideChatId(sessionId)) throw forbidden()
  // A newly created session can still be memory-only. It already has a work
  // directory even before a transcript exists for the session list.
  const workDir = await sessionService.getSessionWorkDir(sessionId)
  if (!workDir || !path.isAbsolute(workDir)) throw ApiError.notFound('Prompt history session not found')
  if (project && projectIdentity(project) !== projectIdentity(workDir)) throw forbidden()
  if (projectRoot && projectIdentity(projectRoot) !== projectIdentity(workDir)) {
    const summary = await sessionService.getSessionSummary(sessionId)
    if (!summary?.projectRoot || projectIdentity(summary.projectRoot) !== projectIdentity(projectRoot)) throw forbidden()
  }
  return {
    project: workDir, sessionId, projectRoot: context.remoteBrowser ? undefined : projectRoot,
    sessionOnly: context.remoteBrowser || input.sessionOnly === 'true' || input.sessionOnly === '1',
  }
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const body = await readSessionPromptBody(req, 'Prompt history')
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
    Object.keys(body).some(key => !['display', 'sessionId', 'project'].includes(key))) {
    throw ApiError.badRequest('Invalid prompt history body')
  }
  return body as Record<string, unknown>
}

export async function handlePromptHistory(req: Request, url: URL, context: ApiRequestContext): Promise<Response> {
  const signals = [req.signal]
  if (context.deviceSignal) signals.push(context.deviceSignal)
  if (context.promptAssist) signals.push(context.promptAssist.signal)
  const signal = AbortSignal.any(signals)
  try {
    signal.throwIfAborted()
    if (url.pathname !== '/api/sessions/prompt-history') throw ApiError.notFound('Unknown prompt history route')
    if (req.method === 'GET') {
      const params = url.searchParams
      for (const key of params.keys()) {
        if (!['project', 'projectRoot', 'sessionId', 'sessionOnly', 'limit'].includes(key) || params.getAll(key).length !== 1) {
          throw ApiError.badRequest('Invalid prompt history query')
        }
      }
      const limit = params.get('limit') ?? String(MAX_PROMPTS)
      if (!/^[1-9]\d*$/.test(limit) || Number(limit) > MAX_PROMPTS) throw ApiError.badRequest('Invalid prompt history limit')
      if (params.has('sessionOnly') && !['1', '0', 'true', 'false'].includes(params.get('sessionOnly')!)) {
        throw ApiError.badRequest('Invalid sessionOnly flag')
      }
      const scope = await scopeFor(Object.fromEntries(params), context, false)
      const only = ['true', '1'].includes(params.get('sessionOnly') ?? '')
      const entries = scope && (!only || scope.sessionId) ? await listPromptHistory(scope, Number(limit), signal) : []
      signal.throwIfAborted()
      return Response.json({ entries }, { headers })
    }
    if (req.method !== 'POST') return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405, headers })
    if (url.search) throw ApiError.badRequest('Unexpected query parameters')
    const body = await readBody(req)
    if (typeof body.display !== 'string' || !body.display.trim()) throw ApiError.badRequest('Missing prompt display text')
    signal.throwIfAborted()
    const scope = await scopeFor(body, context, true)
    if (!scope) throw forbidden()
    await appendPromptHistory(scope, body.display, signal)
    return Response.json({ ok: true }, { headers })
  } catch (error) {
    if (signal.aborted) return new Response(null, { status: 499, headers })
    return errorResponse(error instanceof ApiError ? error : ApiError.internal('Prompt history is unavailable'))
  }
}
