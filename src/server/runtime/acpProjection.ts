/**
 * ACP session updates, translated into contract events.
 *
 * Nothing is dropped silently: an update the contract has no shape for still
 * becomes a diagnostic carrying the native payload, so a newer dsh cannot make
 * a turn go quiet.
 */
import type { RuntimeCommand, RuntimeEventBody, RuntimePlanItem, SessionConfigGroup, SessionConfigState } from './contract.js'
import { redactDiagnosticText } from '../services/diagnosticRedaction.js'
import { redactRetryDiagnosticText } from '../../services/api/errorUtils.js'

/** ACP updates that carry metadata the contract has no product meaning for yet. */
const METADATA_UPDATES = new Set([
  'available_commands_update',
  'current_mode_update',
  'session_info_update',
  'plan_update',
  'plan_removed',
  'compaction_update',
  'compaction_summary_chunk',
])

type AnyUpdate = Record<string, unknown>

export function acpLabel(value: unknown, limit = 256): string {
  if (typeof value !== 'string') return ''
  const text = value.slice(0, limit * 2).replace(/[\x00-\x1f\x7f]/g, ' ').trim()
  return redactRetryDiagnosticText(redactDiagnosticText(text)).slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')
}

function commandList(raw: unknown[]): RuntimeCommand[] {
  const commands = new Map<string, RuntimeCommand>()
  for (const item of raw.slice(0, 512)) {
    if (!item || typeof item !== 'object') continue
    const { name, description, input } = item as AnyUpdate
    if (typeof name !== 'string' || !/^[\p{L}\p{N}_-][\p{L}\p{N}_.:-]{0,127}$/u.test(name) || commands.has(name)) continue
    const argumentHint = acpLabel((input as AnyUpdate | undefined)?.hint)
    commands.set(name, { name, description: acpLabel(description, 512), ...(argumentHint && { argumentHint }) })
  }
  return [...commands.values()]
}

function planItems(raw: unknown[]): RuntimePlanItem[] {
  const items: RuntimePlanItem[] = []
  for (const item of raw.slice(0, 256)) {
    const entry = item as AnyUpdate | null
    const content = acpLabel(entry?.content, 1024)
    if (!content) continue
    const status = entry?.status
    items.push({ content, status: status === 'completed' || status === 'in_progress' ? status : 'pending' })
  }
  return items
}

// ACP content replaces the previous display value. Never fall back to rawOutput.
export function toolDisplayText(update: AnyUpdate): string | undefined {
  if (!Array.isArray(update.content)) return undefined
  let text = ''
  for (const block of update.content) {
    if (block?.type !== 'content' || block.content?.type !== 'text' || typeof block.content.text !== 'string') continue
    if (text) text += '\n'
    text += block.content.text.slice(0, 2049 - text.length)
    if (text.length > 2048) break
  }
  const safe = redactRetryDiagnosticText(redactDiagnosticText(text))
  if (safe.length <= 2000 && text.length <= 2048) return safe
  return safe.slice(0, 1999).replace(/[\uD800-\uDBFF]$/, '') + '…'
}

export function projectSessionUpdate(update: unknown): RuntimeEventBody | null {
  if (update === null || typeof update !== 'object') return unknownUpdate(update)
  const record = update as AnyUpdate
  const kind = record.sessionUpdate
  if (typeof kind !== 'string') return unknownUpdate(update)

  switch (kind) {
    case 'user_message_chunk':
      // Our own input echoed back; the caller already has it.
      return null
    case 'agent_message_chunk': {
      const text = textOf(record)
      if (text !== null) return { kind: 'assistant.delta', text }
      return diagnostic('info', 'acp.unsupported_content', 'the agent sent content this driver does not render', update)
    }
    case 'agent_thought_chunk': {
      const text = textOf(record)
      if (text !== null) return { kind: 'assistant.thinking', text }
      return diagnostic('info', 'acp.unsupported_content', 'the agent sent content this driver does not render', update)
    }
    case 'current_mode_update':
      if (typeof record.currentModeId === 'string' && record.currentModeId) {
        return { kind: 'config.changed', options: [], currentModeId: record.currentModeId }
      }
      break
    case 'config_option_update':
      return { kind: 'config.changed', options: configOptions(record.configOptions) }
    case 'available_commands_update':
      if (Array.isArray(record.availableCommands)) return { kind: 'commands.changed', commands: commandList(record.availableCommands) }
      break
    case 'session_info_update': {
      const title = acpLabel(record.title)
      if (title) return { kind: 'session.title', title }
      break
    }
    case 'plan_update': {
      const plan = record.plan as AnyUpdate | undefined
      if (!plan || typeof plan.planId !== 'string' || !plan.planId || plan.planId.length > 256) break
      const entries = plan.type === 'items' ? plan.entries
        : plan.type === 'markdown' ? [{ content: plan.content }]
        : plan.type === 'file' ? [{ content: plan.uri }] : undefined
      if (Array.isArray(entries)) return { kind: 'plan', planId: plan.planId, entries: planItems(entries), native: update }
      break
    }
    case 'plan_removed':
      if (typeof record.planId === 'string' && record.planId && record.planId.length <= 256) {
        return { kind: 'plan', planId: record.planId, removed: true, entries: [], native: update }
      }
      break
    case 'tool_call':
      return {
        kind: 'tool.started',
        toolCallId: String(record.toolCallId ?? ''),
        name: typeof record.title === 'string' ? record.title : typeof record.kind === 'string' ? record.kind : 'tool',
        input: record.rawInput,
        native: update,
      }
    case 'tool_call_update':
      return toolUpdate(record, update)
    case 'plan':
      return { kind: 'plan', entries: Array.isArray(record.entries) ? planItems(record.entries) : [], native: update }
    case 'usage_update':
      return usage(record, update)
  }
  if (METADATA_UPDATES.has(kind)) return diagnostic('info', `acp.${kind}`, `Unprojected ACP update ${kind}`, update)
  return unknownUpdate(update)
}

function toolUpdate(record: AnyUpdate, native: unknown): RuntimeEventBody {
  const toolCallId = String(record.toolCallId ?? '')
  if (record.status === 'completed' || record.status === 'failed') {
    return {
      kind: 'tool.completed',
      toolCallId,
      output: record.rawOutput,
      isError: record.status === 'failed',
      native,
    }
  }
  return { kind: 'tool.updated', toolCallId, native }
}

/** ACP reports context pressure, not per-turn tokens; only these three fields are real. */
function usage(record: AnyUpdate, native: unknown): RuntimeEventBody {
  const body: Extract<RuntimeEventBody, { kind: 'usage' }> = { kind: 'usage', native }
  if (isTokenCount(record.used)) body.contextUsed = record.used
  if (isTokenCount(record.size)) body.contextSize = record.size
  const cost = record.cost as { amount?: unknown; currency?: unknown } | null | undefined
  if (typeof cost?.amount === 'number' && Number.isFinite(cost.amount) && cost.amount >= 0 &&
      typeof cost.currency === 'string' && /^[A-Z]{3}$/.test(cost.currency)) {
    body.cost = { amount: cost.amount, currency: cost.currency }
  }
  return body
}

export function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** ACP sends the whole option table, with select values and booleans mixed. */
function configOptionCandidates(raw: unknown): SessionConfigState['options'] {
  if (!Array.isArray(raw)) return []
  return raw.map((entry) => {
    const record = (entry ?? {}) as AnyUpdate
    const nested = record.options
    if (Array.isArray(nested)) {
      return {
        name: String(record.name ?? ''),
        options: configOptionCandidates(nested) as SessionConfigGroup['options'],
      }
    }
    return {
      value: String(record.value ?? ''),
      name: String(record.name ?? ''),
      ...(record.description == null ? {} : { description: String(record.description) }),
    }
  })
}

export function configOptions(raw: unknown): SessionConfigState[] {
  if (!Array.isArray(raw)) return []
  return raw.map((option) => {
    const record = (option ?? {}) as AnyUpdate
    const base = {
      id: String(record.id ?? ''),
      name: String(record.name ?? ''),
      // ACP makes these `string | null`: an explicit null is absent, not the word "null".
      ...(record.category == null ? {} : { category: String(record.category) }),
      ...(record.description == null ? {} : { description: String(record.description) }),
    }
    // value has to stay the variant `kind` promises, not a stringified copy.
    if (record.type === 'boolean') return { ...base, kind: 'boolean' as const, value: record.currentValue === true }
    return {
      ...base,
      kind: 'select' as const,
      value: String(record.currentValue ?? ''),
      options: configOptionCandidates(record.options),
    }
  })
}

function textOf(record: AnyUpdate): string | null {
  const content = record.content
  if (content === null || typeof content !== 'object') return null
  const { type, text } = content as { type?: unknown; text?: unknown }
  return type === 'text' && typeof text === 'string' ? text : null
}

function unknownUpdate(native: unknown): RuntimeEventBody {
  return diagnostic('warn', 'acp.unknown_update', 'unrecognised ACP session update', native)
}

function diagnostic(
  level: 'info' | 'warn' | 'error',
  code: string,
  message: string,
  native: unknown,
): RuntimeEventBody {
  return { kind: 'diagnostic', level, code, message, native }
}
