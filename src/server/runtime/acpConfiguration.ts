import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { acpLabel } from './acpProjection.js'
import {
  RuntimeConfigurationUnknownError,
  UnsupportedRuntimeCapabilityError,
  type RuntimeCapabilities,
  type RuntimeChoice,
  type RuntimeConfigKey,
  type RuntimeConfiguration,
  type RuntimePermissionMode,
  type SessionConfigCandidate,
  type SessionConfigState,
} from './contract.js'

const modes = {
  default: 'default',
  acceptEdits: 'accept-edits',
  plan: 'plan',
  auto: 'auto',
  bypassPermissions: 'default',
} satisfies Record<RuntimePermissionMode, string>
const permissionModes = Object.keys(modes) as RuntimePermissionMode[]
const categories = { model: 'model', effort: 'thought_level', permissionMode: 'mode' } as const

type Selection = RuntimeChoice & { id: string }
function choice(options: SessionConfigState[], key: RuntimeConfigKey): Selection | undefined {
  const category = categories[key]
  const item = options.find(entry => entry.category === category) ??
    options.find(entry => entry.id === category)
  if (!item?.id || item.kind !== 'select' || typeof item.value !== 'string' || !item.value) return
  const candidates = new Map<string, SessionConfigCandidate>()
  for (const group of item.options ?? []) {
    for (const option of 'options' in group ? group.options : [group]) {
      const { value } = option
      if (!value || value.length > 512 || acpLabel(value, 512) !== value || candidates.has(value)) continue
      const description = acpLabel(option.description, 512)
      candidates.set(value, { value, name: acpLabel(option.name) || value, ...(description && { description }) })
      if (candidates.size >= 512) break
    }
    if (candidates.size >= 512) break
  }
  if (!candidates.has(item.value)) return
  return { current: item.value, options: [...candidates.values()], id: item.id }
}

function publicChoice(selection: Selection | undefined): RuntimeChoice | undefined {
  if (selection) return { current: selection.current, options: selection.options }
}

export function createAcpConfiguration(
  initial: SessionConfigState[],
  capabilities: RuntimeCapabilities,
  request: (id: string, value: string, deadline?: number) => Promise<SessionConfigState[]>,
) {
  const selected = {
    model: choice(initial, 'model'),
    effort: choice(initial, 'effort'),
    permissionMode: choice(initial, 'permissionMode'),
  }
  let turbo = false
  let revision = randomUUID()
  const support = (enabled: boolean) => enabled
    ? { state: 'native', source: 'handshake' } as const
    : { state: 'unsupported', source: 'protocol-baseline' } as const

  function state(): RuntimeConfiguration {
    const mode = selected.permissionMode
    const supported = permissionModes.filter(key => mode?.options.some(item => item.value === modes[key]))
    const permissionMode = turbo ? 'bypassPermissions' : supported.find(key => modes[key] === mode?.current)
    capabilities.config.model = support(Boolean(selected.model))
    capabilities.config.reasoningEffort = support(Boolean(selected.effort))
    capabilities.config.permissionMode = support(Boolean(permissionMode))
    return {
      revision, model: publicChoice(selected.model), effort: publicChoice(selected.effort),
      permissionMode, permissionModes: supported,
    }
  }

  function observe(options: SessionConfigState[], currentModeId?: string, requestedMode?: string) {
    const model = choice(options, 'model')
    const effort = choice(options, 'effort')
    const mode = choice(options, 'permissionMode')
    const previous = { ...selected, turbo }
    // A mode-only notification says nothing about the model's effort catalog.
    // A model change without a new effort table withdraws the previous one.
    if (effort || (model && model.current !== selected.model?.current)) selected.effort = effort
    if (model) selected.model = model
    if (mode) selected.permissionMode = mode
    else if (currentModeId && selected.permissionMode) {
      selected.permissionMode = { ...selected.permissionMode, current: currentModeId }
    }
    if (requestedMode !== undefined) turbo = requestedMode === 'bypassPermissions'
    if (selected.permissionMode?.current !== 'default') turbo = false
    if (!isDeepStrictEqual(previous, { ...selected, turbo })) revision = randomUUID()
  }

  async function select(key: RuntimeConfigKey, value: string, deadline?: number) {
    const option = selected[key]
    if (!option) {
      throw new UnsupportedRuntimeCapabilityError('config.' + key)
    }
    const permission = permissionModes.find(mode => mode === value)
    if (key === 'permissionMode' && !permission) throw new Error('Unknown permission mode')
    const target = key === 'permissionMode' && permission ? modes[permission] : value
    if (!option.options.some(entry => entry.value === target)) throw new Error('Unknown Antigravity ' + key)
    let changes: SessionConfigState[] = []
    if (option.current !== target) {
      changes = await request(option.id, target, deadline)
      const confirmed = choice(changes, key)
      if (confirmed?.id !== option.id || confirmed.current !== target) throw new RuntimeConfigurationUnknownError()
    }
    observe(changes, undefined, key === 'permissionMode' ? value : undefined)
  }

  return { state, select, observe }
}
