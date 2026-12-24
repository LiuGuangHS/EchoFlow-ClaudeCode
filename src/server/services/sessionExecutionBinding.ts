import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute, win32 } from 'node:path'
import { z } from 'zod/v4'
import { ApiError } from '../middleware/errorHandler.js'
import type { DriverId, EngineId, McpServerSpec, NewSessionInput, ResumeSessionInput, RuntimeInstallation, RuntimeSession } from '../runtime/contract.js'
import type { RuntimeHost } from '../runtime/controlPlane.js'
import type { BrowserSessions } from './browserSessions.js'
import type { AntigravityLocalTools } from './antigravityLocalTools.js'
import { getSideChat } from './sideChatRegistry.js'
import { antigravityInstallation } from './antigravityLifecycle.js'
import type { SessionLaunchInfo, SessionService } from './sessionService.js'
import { verifyRuntimeWorkspace } from './repositoryLaunchService.js'
import type { ClaudeCodeRuntimeId } from './claudeCodeRuntimeService.js'

const engines = {
  'legacy-echoflow-runtime': 'echoflow-agent',
  'claude-agent-sdk': 'claude-code',
  'antigravity-acp': 'antigravity',
  'codex-app-server': 'codex',
  'dsh-acp': 'dsh',
  'dsh-host': 'dsh',
} as const satisfies Record<DriverId, EngineId>

const identifier = z.string().min(1).max(512).regex(/^[^\u0000-\u001f\u007f]+$/).refine(value => value.trim() === value)
const absoluteWorkspace = (value: string) => isAbsolute(value) || win32.isAbsolute(value)
const bindingSchema = z.looseObject({
  schemaVersion: z.literal(1),
  driverId: z.enum(Object.keys(engines) as DriverId[]),
  engineId: z.enum(Object.values(engines)),
  installationId: identifier,
  nativeSessionId: identifier.optional(),
  modelId: identifier.optional(),
  reasoningEffort: identifier.optional(),
  accountFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  installationFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  sharedCheckoutOwnerId: z.uuid().optional(),
  cwd: z.string().max(32768).refine(value => !value.includes('\0') && absoluteWorkspace(value)),
}).refine(binding => engines[binding.driverId] === binding.engineId)

export type SessionExecutionBinding = z.infer<typeof bindingSchema>

type Selection = { cliRuntimeId?: ClaudeCodeRuntimeId; executionBinding?: SessionExecutionBinding }

export type ExecutionMetadata = { cliRuntimeId?: ClaudeCodeRuntimeId; rawExecutionBinding?: unknown }

export function applyExecutionMetadata(state: ExecutionMetadata, record: Record<string, unknown>): void {
  if (record.executionBinding !== undefined) state.rawExecutionBinding = record.executionBinding
  const pin = record.cliRuntimeId
  if (pin !== 'installed' && pin !== 'bundled') return
  state.cliRuntimeId = pin
  // Older clients append only the CLI selection. Honor a later patch to a known CLI binding,
  // while leaving same-record conflicts, external engines and future schemas for validation on launch.
  if (record.executionBinding !== undefined || state.rawExecutionBinding === undefined) return
  const parsed = bindingSchema.safeParse(state.rawExecutionBinding)
  if (parsed.success && parsed.data.driverId === 'legacy-echoflow-runtime' &&
      (parsed.data.installationId === 'installed' || parsed.data.installationId === 'bundled')) {
    state.rawExecutionBinding = { ...parsed.data, installationId: pin }
  }
}

export function readExecutionBinding(sessionId: string, cwd: string, cliRuntimeId?: ClaudeCodeRuntimeId, raw?: unknown): Selection {
  if (raw === undefined && !cliRuntimeId) return {}
  // A legacy relative path cannot identify a workspace across restarts. Keep the old pin until launch resolves it.
  if (raw === undefined && !absoluteWorkspace(cwd)) return { cliRuntimeId }
  const parsed = bindingSchema.safeParse(raw === undefined ? {
    schemaVersion: 1, driverId: 'legacy-echoflow-runtime', engineId: 'echoflow-agent',
    installationId: cliRuntimeId, nativeSessionId: sessionId, cwd,
  } : raw)
  if (!parsed.success) throw ApiError.conflict('Unsupported or invalid session execution binding')
  const binding = parsed.data
  if (binding.driverId !== 'legacy-echoflow-runtime') {
    if (cliRuntimeId) throw ApiError.conflict('CLI selection conflicts with the session execution binding')
    if (binding.cwd !== cwd) throw ApiError.conflict('Workspace conflicts with the session execution binding')
    return { executionBinding: binding }
  }
  const installationId = binding.installationId
  if (!absoluteWorkspace(cwd) || (installationId !== 'installed' && installationId !== 'bundled') ||
      (cliRuntimeId && installationId !== cliRuntimeId) || binding.nativeSessionId !== sessionId) {
    throw ApiError.conflict('Invalid CLI execution binding for this session')
  }
  // CLI worktree initialization may move the transcript out of its launch directory.
  return { cliRuntimeId: installationId, executionBinding: { ...binding, cwd } }
}

export function updateExecutionBinding(
  sessionId: string,
  cwd: string,
  stored: (Selection & { transcriptMessageCount: number }) | null,
  requested: Selection,
): Selection {
  const previous = stored?.executionBinding
  if (previous && previous.driverId !== 'legacy-echoflow-runtime' && previous.cwd !== cwd) {
    throw ApiError.conflict('Cannot change the workspace of an external execution binding')
  }
  const cliRuntimeId = requested.cliRuntimeId === 'installed' || requested.cliRuntimeId === 'bundled'
    ? requested.cliRuntimeId : stored?.cliRuntimeId
  if (requested.executionBinding !== undefined) {
    const next = readExecutionBinding(sessionId, cwd, cliRuntimeId, requested.executionBinding).executionBinding!
    const changesOwner = previous && (previous.driverId !== next.driverId ||
      previous.installationId !== next.installationId ||
      (previous.accountFingerprint && previous.accountFingerprint !== next.accountFingerprint) ||
      (previous.installationFingerprint && previous.installationFingerprint !== next.installationFingerprint) ||
      (previous.nativeSessionId && previous.nativeSessionId !== next.nativeSessionId))
    const claimsHistory = !previous && stored?.transcriptMessageCount && next.driverId !== 'legacy-echoflow-runtime'
    if (requested.executionBinding.cwd !== cwd || changesOwner || claimsHistory) {
      throw ApiError.conflict('Cannot replace an existing session execution binding')
    }
    return readExecutionBinding(sessionId, cwd, cliRuntimeId, { ...previous, ...next })
  }
  if (!previous) return readExecutionBinding(sessionId, cwd, cliRuntimeId)
  if (previous.driverId === 'legacy-echoflow-runtime') {
    return readExecutionBinding(sessionId, cwd, cliRuntimeId, { ...previous, installationId: cliRuntimeId, cwd })
  }
  return readExecutionBinding(sessionId, cwd, cliRuntimeId, previous)
}

export function clearedExecutionBinding(binding?: SessionExecutionBinding): SessionExecutionBinding | undefined {
  if (!binding || binding.driverId === 'legacy-echoflow-runtime') return binding
  const { nativeSessionId: _nativeSessionId, ...cleared } = binding
  return cleared
}

/** Children share the verified checkout, never the parent's native conversation or its write lease. */
export function inheritAntigravityBinding(parentId: string, info: SessionLaunchInfo) {
  const binding = info.executionBinding
  if (binding?.driverId !== 'antigravity-acp' || !binding.accountFingerprint || !binding.installationFingerprint) {
    throw ApiError.conflict('The bound runtime needs a verified account and installation')
  }
  const { nativeSessionId: _parent, ...child } = binding
  if (info.repository?.worktree) child.sharedCheckoutOwnerId ??= parentId
  return readExecutionBinding(parentId, info.workDir, undefined, child).executionBinding!
}

export type LocalRuntime = { host: RuntimeHost; browsers?: BrowserSessions; tools?: AntigravityLocalTools }

export async function connectAntigravity(host: RuntimeHost, cwd: string) {
  const executablePath = antigravityInstallation(host).executablePath
  if (!executablePath || !isAbsolute(executablePath)) throw ApiError.conflict('Antigravity is unavailable')
  const installationId = 'agy:' + createHash('sha256').update(cwd).digest('hex')
  const connection = await host.connect({ cwd, installation: {
    engineId: 'antigravity', driverId: 'antigravity-acp', installationId, executablePath,
    distribution: 'system', location: { kind: 'local' }, version: null,
  } })
  return { installationId, ...connection }
}

export async function startAntigravitySession(
  { host, browsers, tools }: LocalRuntime,
  sessionId: string,
  cwd: string,
  binding?: SessionExecutionBinding,
  modelId = binding?.modelId,
  permissionMode?: string,
  additionalDirectories?: string[],
) {
  const identity = antigravityInstallation(host)
  if (identity.accountFingerprint && binding?.accountFingerprint && identity.accountFingerprint !== binding.accountFingerprint) {
    throw ApiError.conflict('Restore the original account before resuming')
  }
  const { installationId, runId, connection } = await connectAntigravity(host, cwd)
  const request: NewSessionInput & { installationId: string } = {
    cwd, installationId, sessionId, model: modelId ? { provider: 'antigravity', model: modelId } : undefined,
    additionalDirectories,
    reasoningEffort: binding?.reasoningEffort,
    // Local auto-approval requires an explicit choice in the current session.
    permissionMode: permissionMode === 'bypassPermissions' ? 'default' : permissionMode,
  }
  try {
    const themeOnly = getSideChat(sessionId)?.purpose === 'theme'
    const current = (owner: RuntimeSession) => host.hasSession(sessionId) && host.getSession(sessionId) === owner
    const open = (mcpServers?: McpServerSpec[], systemPromptAppend?: string) => {
      if (themeOnly && !mcpServers?.some(server => server.name === 'echoflow-theme-diy')) {
        throw ApiError.conflict('Theme design requires an HTTP MCP connection')
      }
      const input = { ...request, mcpServers, systemPromptAppend }
      return binding?.nativeSessionId
        ? host.resumeSession({ ...input, nativeSessionId: binding.nativeSessionId })
        : host.openSession(input)
    }
    const mount = (browserSpecs: McpServerSpec[] = []) => tools
      ? tools.openRuntime(sessionId, connection.capabilities,
          (specs, append) => open([...browserSpecs, ...specs], append), current, themeOnly)
      : open(browserSpecs)
    return browsers && !themeOnly
      ? await browsers.openRuntime(sessionId, connection.capabilities, mount, current)
      : await mount()
  } catch (error) {
    await host.closeIdleConnection(installationId, runId)
    throw error
  }
}

export async function persistRuntimeConfiguration(
  sessions: SessionService, sessionId: string, owner: RuntimeSession, currentOwner: () => boolean,
) {
  const info = await sessions.getSessionLaunchInfo(sessionId)
  const binding = info?.executionBinding
  if (!info || binding?.driverId !== 'antigravity-acp' || binding.nativeSessionId !== owner.nativeSessionId ||
      binding.accountFingerprint !== owner.accountFingerprint || !currentOwner()) {
    throw ApiError.conflict('Runtime no longer owns this session')
  }
  const configuration = owner.snapshot?.configuration
  if (!configuration) return
  const { permissionMode } = configuration
  const reasoningEffort = configuration.effort?.current
  if (binding.modelId === owner.modelId && binding.reasoningEffort === reasoningEffort &&
      (!permissionMode || permissionMode === info.permissionMode)) return
  await sessions.appendSessionMetadata(sessionId, {
    workDir: info.workDir,
    ...(permissionMode && { permissionMode }),
    executionBinding: { ...binding, modelId: owner.modelId, reasoningEffort },
  }, { ...info, currentOwner })
}

export async function prepareRuntimeBinding(
  sessions: SessionService, installation: RuntimeInstallation, request: NewSessionInput | ResumeSessionInput,
  expectedAccount?: string,
) {
  if (installation.driverId !== 'antigravity-acp') return
  const { sessionId, cwd } = request
  const info = await sessions.getSessionLaunchInfo(sessionId)
  const binding = info?.executionBinding
  const nativeSessionId = 'nativeSessionId' in request ? request.nativeSessionId : undefined
  if (!info || info.workDir !== cwd || info.cliRuntimeId || (info.transcriptMessageCount && !binding) ||
      (binding && (binding.driverId !== installation.driverId || binding.installationId !== installation.installationId)) ||
      binding?.nativeSessionId !== nativeSessionId) {
    throw ApiError.conflict('Session binding does not match this runtime request')
  }
  await verifyRuntimeWorkspace(sessionId, info)
  const installationFingerprint = createHash('sha256').update(await realpath(installation.executablePath)).digest('hex')
  if ((nativeSessionId || binding?.installationFingerprint) && binding?.installationFingerprint !== installationFingerprint) {
    throw ApiError.conflict('Restore the original Antigravity installation before resuming')
  }
  return async (session: RuntimeSession, openingCurrent?: () => boolean) => {
    const { accountFingerprint } = session
    if (!accountFingerprint || (expectedAccount && accountFingerprint !== expectedAccount) ||
        ((nativeSessionId || binding?.accountFingerprint) && binding?.accountFingerprint !== accountFingerprint)) {
      throw ApiError.conflict('Verify the original Antigravity account before continuing')
    }
    if (nativeSessionId && nativeSessionId !== session.nativeSessionId) throw ApiError.conflict('Runtime resumed a different session')
    if (binding?.modelId && binding.modelId !== session.modelId) throw ApiError.conflict('Runtime model changed during recovery')
    await verifyRuntimeWorkspace(sessionId, info)
    const configuration = session.snapshot?.configuration
    await sessions.appendSessionMetadata(sessionId, {
      workDir: cwd,
      ...(configuration?.permissionMode && { permissionMode: configuration.permissionMode }),
      executionBinding: {
        ...binding, schemaVersion: 1, engineId: installation.engineId, driverId: installation.driverId,
        installationId: installation.installationId, cwd, nativeSessionId: session.nativeSessionId,
        accountFingerprint, installationFingerprint,
        ...(session.modelId ? { modelId: session.modelId } : {}),
        ...(configuration?.effort && { reasoningEffort: configuration.effort.current }),
      },
    }, { ...info, openingCurrent })
  }
}
