import type { ClientMessage, ServerEvent } from './types'
import { runtimeCatalog } from './composerReferences'

type RuntimeTurn = Extract<ServerEvent, { type: 'runtime_turn' }>['runtime']
type Snapshot = NonNullable<Extract<ServerEvent, { type: 'antigravity_session' }>['snapshot']>
type RuntimeSession = Extract<ServerEvent, { type: 'antigravity_session' }>
type Configuration = NonNullable<Snapshot['configuration']>
export type AntigravityView = {
  state: 'active' | 'resume'
  configuration?: Configuration
  configStatus?: RuntimeSession['configStatus']
  canConfigure: boolean
  image: boolean
  needsCommands: boolean
}
export type UsageFields = Pick<Snapshot, 'contextUsed' | 'contextSize' | 'cost' | 'sessionUsage' | 'usageUpdatedAt'>
export type RuntimeUsage = UsageFields & Pick<Snapshot, 'runId' | 'seq'> & {
  previousRuns?: string[]
}
export type RuntimeView = {
  antigravity?: AntigravityView
  runtimeUsage?: RuntimeUsage
  runtimeApprovals?: RuntimeApproval[]
  runtimeCommands?: Snapshot['commands']
  runtimePlan?: Snapshot['plan']
  runtimePlanId?: string
  runtimeModelId?: string
  title?: string
}
export type RuntimeApproval = {
  runId: string
  requestId: string
  toolUseId?: string
  kind: 'tool' | 'user-input'
  allow: boolean
  deny: boolean
  alwaysLabel?: string
}

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const id = (value: unknown): value is string => typeof value === 'string' && !!value.trim()

const modes = new Set(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'])

function readChoice(choice: Configuration['model']) {
  if (!choice || !id(choice.current) || !Array.isArray(choice.options)) return
  const seen = new Set<string>()
  const options = choice.options.flatMap(item => {
    if (!id(item?.name) || !id(item.value) || seen.has(item.value)) return []
    seen.add(item.value)
    return [{ name: item.name, value: item.value, ...(id(item.description) && { description: item.description }) }]
  })
  return { current: choice.current, options }
}

export function antigravityView(event: RuntimeSession): AntigravityView {
  const active = event.state === 'active'
  const raw = active ? event.snapshot?.configuration : undefined
  const configuration = raw && id(raw.revision) && Array.isArray(raw.permissionModes) ? {
    revision: raw.revision,
    permissionModes: [...new Set(raw.permissionModes.filter(mode => modes.has(mode)))],
    permissionMode: raw.permissionMode && modes.has(raw.permissionMode) ? raw.permissionMode : undefined,
    model: readChoice(raw.model),
    effort: readChoice(raw.effort),
  } : undefined
  return {
    state: active ? 'active' : 'resume',
    configuration,
    configStatus: event.configStatus,
    canConfigure: !!configuration && event.canConfigure === true,
    image: active && event.image === true,
    needsCommands: active && event.snapshot?.commands === undefined,
  }
}

export function runtimeTarget(state: RuntimeView) {
  return state.antigravity ? 'agy:' + (state.runtimeUsage?.runId ?? state.antigravity.state) : 'claude'
}

export function runtimeInputError(view: AntigravityView | undefined, message: ClientMessage) {
  if (!view || message.type !== 'user_message') return
  if (view.state !== 'active') return '请先在电脑上恢复 Antigravity 会话。'
  if (message.sessionReferences?.length || message.attachments?.some(item => item.path))
    return '请移除会话引用或电脑本地路径，再发送给 Antigravity。'
  if (!view.image && message.attachments?.some(item => item.type === 'image'))
    return '当前 Antigravity 模型不支持图片，请移除图片后再发送。'
}

export function runtimeAllows(view: AntigravityView | undefined, message: ClientMessage) {
  const config = view?.canConfigure ? view.configuration : undefined
  switch (message.type) {
    case 'set_runtime_config': return !view
    case 'set_antigravity_config':
      return config?.revision === message.revision &&
        !!config?.[message.key]?.options.some(option => option.value === message.value)
    case 'set_permission_mode':
      return !view || !!config?.permissionModes.some(mode => mode === message.mode)
    case 'user_message': return !runtimeInputError(view, message)
    default: return true
  }
}

export function runtimeFrame(value: Record<string, unknown>) {
  if (!id(value.runId) || !count(value.seq)) return false
  switch (value.kind) {
    case 'usage':
    case 'turn.completed': return true
    case 'commands.changed': return Array.isArray(value.commands)
    case 'session.title': return id(value.title)
    case 'plan': return Array.isArray(value.plan) &&
      (value.planId === undefined || id(value.planId)) && (value.removed === undefined || typeof value.removed === 'boolean')
    case 'approval.requested': return id(value.turnId) && id(value.requestId)
    default: return false
  }
}

/** The inspection endpoint and WebSocket use the same field names and units. */
export function readUsageFields(raw: unknown): UsageFields {
  const next: UsageFields = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return next
  const { contextUsed, contextSize, cost, sessionUsage, usageUpdatedAt } = raw as UsageFields
  if (count(contextUsed) && count(contextSize) && contextSize > 0) {
    next.contextUsed = contextUsed
    next.contextSize = contextSize
    if (count(usageUpdatedAt)) next.usageUpdatedAt = usageUpdatedAt
  }
  if (cost && Number.isFinite(cost.amount) && cost.amount >= 0 &&
      typeof cost.currency === 'string' && /^[A-Z]{3}$/.test(cost.currency)) {
    next.cost = { amount: cost.amount, currency: cost.currency }
  }
  if (sessionUsage && count(sessionUsage.inputTokens) && count(sessionUsage.outputTokens)) {
    next.sessionUsage = { inputTokens: sessionUsage.inputTokens, outputTokens: sessionUsage.outputTokens }
  }
  return next
}

/** Commands, plans and usage are session projections, even for an engine-initiated update. */
export function applyRuntimeFrame<T extends RuntimeView>(state: T, frame: RuntimeTurn | Snapshot): T {
  const current = state.runtimeUsage
  if (!id(frame.runId) || !count(frame.seq)) return state
  const same = current?.runId === frame.runId
  const event = 'kind' in frame ? frame : undefined
  if (same && (frame.seq < current.seq || (event && frame.seq === current.seq))) return state
  if (current?.previousRuns?.includes(frame.runId)) return state
  const usage: RuntimeUsage = { ...(same ? current : {}), runId: frame.runId, seq: frame.seq }
  if (current && !same) usage.previousRuns = [...(current.previousRuns ?? []), current.runId].slice(-16)
  const next = { ...state, runtimeUsage: usage }
  if (!same) {
    next.runtimeApprovals = state.runtimeApprovals?.filter(offer => offer.runId === frame.runId)
    next.runtimeModelId = undefined
    next.antigravity = { state: 'active', image: false, canConfigure: false, needsCommands: true }
  }
  if (!same || !event) {
    next.runtimeCommands = []
    next.runtimePlan = undefined
    next.runtimePlanId = undefined
  }
  if (!event) Object.assign(usage, readUsageFields(frame))
  if (event?.kind === 'usage') {
    const { contextUsed, contextSize, cost, at } = event
    Object.assign(usage, readUsageFields({ contextUsed, contextSize, cost, usageUpdatedAt: at }))
  }
  if (event?.kind === 'turn.completed') Object.assign(usage, readUsageFields({ sessionUsage: event.sessionUsage }))
  if (event?.kind === 'session.title' && id(event.title)) next.title = event.title.trim()
  if ((!event || event.kind === 'commands.changed') && Array.isArray(frame.commands)) {
    next.runtimeCommands = runtimeCatalog(frame.commands)
    if (next.antigravity?.needsCommands) next.antigravity = { ...next.antigravity, needsCommands: false }
  }
  if ((!event || event.kind === 'plan') && Array.isArray(frame.plan)) {
    if (event?.removed && frame.planId !== state.runtimePlanId) return next
    next.runtimePlanId = !event?.removed && id(frame.planId) ? frame.planId : undefined
    next.runtimePlan = event?.removed ? undefined : frame.plan.filter(item =>
      id(item?.content) && ['pending', 'in_progress', 'completed'].includes(item.status))
  }
  return next
}

/** Only the subsequent permission_request can create a decision. This is its capability projection. */
export function runtimeApproval(frame: RuntimeTurn): RuntimeApproval | undefined {
  if (!id(frame.turnId) || !id(frame.requestId)) return
  const { approval } = frame
  if (approval?.kind !== 'tool' && approval?.kind !== 'user-input') return
  const options = Array.isArray(approval.options) ? approval.options : []
  const unique = (effect: string) => {
    const matches = options.filter(option => option?.effect === effect)
    if (matches.length === 1 && id(matches[0]?.id)) return matches[0]
  }
  const always = approval.kind === 'tool' && unique('allow-always')?.label
  return {
    runId: frame.runId,
    requestId: 'runtime:' + frame.turnId + ':' + frame.requestId,
    ...(id(frame.toolUseId) && { toolUseId: frame.toolUseId }),
    kind: approval.kind,
    allow: !!unique('allow-once'),
    deny: !!unique('deny'),
    ...(id(always) && { alwaysLabel: always.trim() }),
  }
}
