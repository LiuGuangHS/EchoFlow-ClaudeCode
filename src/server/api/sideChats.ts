import { rm } from 'node:fs/promises'
import { z } from 'zod/v4'
import { createPrivateStorageTempDirectory } from '../../utils/cachePaths.js'
import { THEME_STUDIO_PARENT } from '../services/themeSchema.js'
import { sessionService } from '../services/sessionService.js'
import { conversationService } from '../services/conversationService.js'
import { closeSideChat, getSideChat, isSideChatId, registerSideChat, SIDE_CHAT_PREFIX, type SideChat } from '../services/sideChatRegistry.js'
import { inheritAntigravityBinding, startAntigravitySession, type LocalRuntime } from '../services/sessionExecutionBinding.js'
import { readRuntimeHistory } from '../services/runtimeHistory.js'
import { closeSessionConnection } from '../ws/handler.js'
import { ApiError } from '../middleware/errorHandler.js'
import { loadMessagesFromJsonlPath } from '../../utils/conversationRecovery.js'

const inputSchema = z.strictObject({ sideChatId: z.uuid().optional() })
async function response(entry: SideChat, parentSessionId: string, local?: LocalRuntime): Promise<Response> {
  if (entry.parentSessionId !== parentSessionId || entry.closed) throw ApiError.conflict('Side chat ID is already used')
  if (entry.runtime && !local) throw new ApiError(403, 'Antigravity side chats require desktop control')
  await entry.runtime?.opening
  if (entry.closed) throw ApiError.conflict('Side chat has closed')
  return Response.json({
    sessionId: entry.sessionId, parentSessionId, workDir: entry.launchInfo.workDir,
    title: entry.launchInfo.customTitle, ephemeral: true,
    ...(entry.runtime && { engine: 'antigravity', permissionMode: entry.launchInfo.permissionMode }),
  })
}

async function openRuntimeSideChat(entry: SideChat, local: LocalRuntime, context?: string) {
  const { sessionId, parentSessionId, launchInfo } = entry
  const { workDir, executionBinding, permissionMode } = launchInfo
  const runtime: NonNullable<SideChat['runtime']> = {
    context,
    releaseWorkspace: entry.purpose === 'theme' ? () => rm(workDir, { recursive: true, force: true }) : undefined,
    async dispose() {
      local.browsers?.forget(sessionId)
      closeSessionConnection(sessionId, 'side chat closed')
      await local.host.closeSession(sessionId, true)
    },
  }
  entry.runtime = runtime
  registerSideChat(entry)
  runtime.opening = startAntigravitySession(local, sessionId, workDir, executionBinding, executionBinding?.modelId,
    permissionMode, launchInfo.additionalDirectories).then(async () => {
    if (entry.closed) await local.host.closeSession(sessionId, true)
  }).catch(async () => {
    await closeSideChat(entry)
    throw ApiError.conflict('Could not open the independent Antigravity conversation')
  }).finally(() => { runtime.opening = undefined })
  return response(entry, parentSessionId, local)
}

export async function handleSideChatsRoute(req: Request, parentSessionId: string, childId?: string, local?: LocalRuntime): Promise<Response> {
  const theme = parentSessionId === THEME_STUDIO_PARENT
  if (theme && !local) throw new ApiError(403, 'Theme design requires desktop control')
  if (isSideChatId(parentSessionId)) throw ApiError.badRequest('Nested side chats are not supported')
  const parentInfo = theme ? undefined : await sessionService.getSessionLaunchInfo(parentSessionId)
  if (parentInfo?.agentProfile === 'lean') throw ApiError.conflict('Side chats are unavailable in lean sessions')
  if (req.method === 'DELETE' && childId) {
    const entry = getSideChat(childId)
    if (!entry || entry.parentSessionId !== parentSessionId) throw ApiError.notFound('Side chat not found')
    if (entry.runtime && !local) throw new ApiError(403, 'Antigravity side chats require desktop control')
    await closeSideChat(entry)
    await conversationService.stopSessionAndWait(childId)
    return Response.json({ sessionId: childId, closed: true })
  }
  if (req.method !== 'POST' || childId) return new Response(null, { status: 405 })
  const text = await req.text()
  if (text.length > 1024) throw ApiError.badRequest('Side chat request is too large')
  let input: unknown
  try { input = text ? JSON.parse(text) : {} } catch { throw ApiError.badRequest('Invalid JSON') }
  const parsed = inputSchema.safeParse(input)
  if (!parsed.success) throw ApiError.badRequest('Invalid side chat request')
  const cliSessionId = parsed.data.sideChatId ?? crypto.randomUUID()
  const sessionId = SIDE_CHAT_PREFIX + cliSessionId
  const existing = getSideChat(sessionId)
  if (existing) return response(existing, parentSessionId, local)
  if (theme && local) {
    const workDir = await createPrivateStorageTempDirectory('theme-')
    const raced = getSideChat(sessionId)
    if (raced || req.signal.aborted) {
      await rm(workDir, { recursive: true, force: true })
      return raced ? response(raced, parentSessionId, local) : new Response(null, { status: 499 })
    }
    const entry: SideChat = {
      purpose: 'theme', sessionId, parentSessionId, cliSessionId, resumePath: '', resumeAt: '',
      launchInfo: {
        workDir, projectDir: '', filePath: '', transcriptMessageCount: 0,
        customTitle: 'Theme studio', permissionMode: 'default',
      },
      createdAt: new Date().toISOString(), started: false, closed: false,
    }
    const opened = await openRuntimeSideChat(entry, local)
    if (!req.signal.aborted) return opened
    await closeSideChat(entry)
    return new Response(null, { status: 499 })
  }
  const info = parentInfo ?? await sessionService.getSessionLaunchInfo(parentSessionId)
  if (info?.agentProfile === 'lean') throw ApiError.conflict('Side chats are unavailable in lean sessions')
  if (!info) throw ApiError.notFound('Parent session not found')
  if (info.executionBinding?.driverId === 'antigravity-acp') {
    const binding = inheritAntigravityBinding(parentSessionId, info)
    if (!local) throw new ApiError(403, 'Antigravity side chats require desktop control')
    const history = await readRuntimeHistory(info.filePath, parentSessionId, info.runtimeTail?.uuid, req.signal)
    const parent = await sessionService.getSessionLaunchInfo(parentSessionId)
    if (!parent || parent.filePath !== info.filePath || parent.executionBinding?.nativeSessionId !== info.executionBinding.nativeSessionId) {
      throw ApiError.conflict('Parent session changed during side chat startup')
    }
    const raced = getSideChat(sessionId)
    if (raced) return response(raced, parentSessionId, local)
    const entry: SideChat = {
      sessionId, parentSessionId, cliSessionId, resumePath: info.filePath, resumeAt: history.through,
      launchInfo: {
        ...info, filePath: '', runtimeTail: undefined, worktreeSession: undefined,
        transcriptMessageCount: 0, customTitle: 'Side chat', executionBinding: binding,
      },
      createdAt: new Date().toISOString(), started: false, closed: false,
    }
    return openRuntimeSideChat(entry, local, history.text)
  }
  if (info.executionBinding && info.executionBinding.driverId !== 'legacy-echoflow-runtime') {
    throw ApiError.conflict('The bound runtime does not support CLI side chats')
  }
  // Capture a stable transcript boundary. The CLI truncates at this UUID even
  // if the parent appends more messages before the child starts.
  const { messages } = await loadMessagesFromJsonlPath(info.filePath)
  const last = messages.findLast(message => message.type !== 'system')
  if (!last) throw ApiError.conflict('Start a conversation before opening a side chat')
  const entry: SideChat = {
    sessionId, parentSessionId, cliSessionId, resumePath: info.filePath, resumeAt: last.uuid,
    launchInfo: {
      ...info, filePath: '', repository: undefined, worktreeSession: undefined, transcriptMessageCount: 0, customTitle: 'Side chat',
      ...(info.executionBinding ? { executionBinding: { ...info.executionBinding, nativeSessionId: cliSessionId } } : {}),
    },
    createdAt: new Date().toISOString(), started: false, closed: false,
  }
  const raced = getSideChat(sessionId)
  if (raced) return response(raced, parentSessionId, local)
  registerSideChat(entry)
  return response(entry, parentSessionId, local)
}
