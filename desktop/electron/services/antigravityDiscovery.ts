import { createHash } from 'node:crypto'
import type { AntigravityAccount } from '../../src/types/antigravity'

function record(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function label(value: unknown, limit = 254) {
  if (typeof value === 'string' && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value)) {
    return value.trim() || undefined
  }
}

function choicesById(options: unknown) {
  const displayed = new Map<string, string>()
  if (!Array.isArray(options)) return displayed
  for (const option of options) {
    const group = record(option)?.options
    for (const item of Array.isArray(group) ? group : [option]) {
      const entry = record(item)
      const id = label(entry?.value ?? entry?.modelId, 512)
      if (id && !displayed.has(id)) displayed.set(id, label(entry?.name) ?? id)
      if (displayed.size === 512) return displayed
    }
  }
  return displayed
}

function catalogFromSession(session: Record<string, unknown>) {
  const choices = Array.isArray(session.configOptions) ? session.configOptions.map(record) : []
  const select = (category: string) => choices.find(choice => choice?.category === category) ??
    choices.find(choice => choice?.id === category)
  const selector = select('model')
  const legacy = record(session.models)
  const options = selector?.options ?? legacy?.availableModels
  if (!Array.isArray(options)) return {}
  const displayed = choicesById(options)
  const currentModelId = label(selector?.currentValue ?? legacy?.currentModelId, 512)
  // Effort options describe the current selection only. A different model can
  // withdraw the selector entirely when the runtime applies a switch.
  const effort = select('thought_level') ?? select('reasoning_effort')
  const levels = choicesById(effort?.options)
  const currentEffortLevel = label(effort?.currentValue)
  return {
    ...(currentModelId && displayed.has(currentModelId) && { currentModelId }),
    ...(currentEffortLevel && levels.has(currentEffortLevel) && {
      currentEffortLevel, supportedReasoningEfforts: [...levels.keys()],
    }),
    models: Array.from(displayed, ([id, name]) => ({ id, name })),
  }
}

// Match the execution driver's stable identity. A display name, subscription
// and model choices are never evidence that two connections own one account.
export function describeAntigravityAccount(value: unknown, canLogout: boolean, version?: string) {
  const session = record(value) ?? {}
  const meta = record(record(session._meta)?.antigravity)
  const account = record(session.account) ?? record(meta?.account) ?? record(meta?.user)
  const id = label(account?.id, 512)
  const email = label(account?.email)
  const identity = id ? 'id:' + id : email && 'email:' + email.toLowerCase()
  const tierName = label(record(session.tier ?? meta?.tier)?.name)
  const result: AntigravityAccount = {
    state: 'signed-in', canLogout,
    account: email ?? label(account?.displayName) ?? label(account?.name),
    ...(version && version.length <= 128 && /^\d+\.\d+\.\d+[-+.\w]*$/.test(version) && { version }),
    ...(tierName && { tierName }),
    ...catalogFromSession(session),
  }
  return { result, fingerprint: identity ? createHash('sha256').update(identity).digest('hex') : undefined }
}
