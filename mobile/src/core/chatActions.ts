import type { ChatState } from './chat'
import type { ClientMessage, PermissionRequest, RuntimeConfig } from './types'

export function isRuntimeRequest(request: PermissionRequest) {
  return request.toolName === 'RuntimeTool' || request.requestId.startsWith('runtime:')
}

const projectedTools = new Set(['RuntimeTool', 'Edit', 'Write', 'Bash', 'Read', 'Agent'])

export function runtimeChoices(state: ChatState, request: PermissionRequest) {
  const choices = state.runtimeApprovals?.find(item => item.requestId === request.requestId)
  if (!choices || (state.runtimeUsage && state.runtimeUsage.runId !== choices.runId)) return
  if (choices.toolUseId && choices.toolUseId !== request.toolUseId) return
  if (choices.kind === 'user-input') return request.toolName === 'AskUserQuestion' ? choices : undefined
  if (!projectedTools.has(request.toolName)) return
  const label = typeof request.allowAlwaysLabel === 'string' ? request.allowAlwaysLabel.trim() : ''
  return { ...choices, alwaysLabel: label && label === choices.alwaysLabel ? label : undefined }
}

export function acceptsRuntimeResponse(
  state: ChatState,
  request: PermissionRequest,
  message: Extract<ClientMessage, { type: 'permission_response' }>,
) {
  const choices = runtimeChoices(state, request)
  if (!choices || request.requestId !== message.requestId ||
      message.permissionUpdates?.length || message.runtimeOverride) return false
  if (message.rule !== undefined) return message.rule === 'always' && message.allowed === true &&
    choices.kind === 'tool' && !!choices.alwaysLabel && !message.updatedInput
  if (!message.allowed) return choices.deny && !message.updatedInput
  if (!choices.allow) return false
  if (choices.kind === 'tool') return !message.updatedInput
  const answers = message.updatedInput?.answers
  return !!answers && typeof answers === 'object' && !Array.isArray(answers) && Object.keys(answers).length > 0
}

export function runtimeMatches(
  actual: RuntimeConfig | undefined,
  desired: RuntimeConfig
) {
  return (
    !!actual &&
    actual.providerId === desired.providerId &&
    actual.modelId === desired.modelId &&
    (desired.effortLevel === undefined ||
      actual.effortLevel === desired.effortLevel) &&
    (desired.openAIFastMode === undefined ||
      actual.openAIFastMode === desired.openAIFastMode)
  )
}

/** A notification is a reference to one pending tool request, never blanket consent. */
export function notificationPermissionResponse(
  state: ChatState,
  action?: string,
  requestId?: string
): Extract<ClientMessage, { type: 'permission_response' }> | null {
  if (!requestId || (action !== 'allow' && action !== 'deny')) return null
  const request = state.permissions.find(
    (value) => value.requestId === requestId
  )
  if (
    !request ||
    request.toolName === 'AskUserQuestion' ||
    request.toolName === 'ExitPlanMode'
  )
    return null
  if (isRuntimeRequest(request) && !runtimeChoices(state, request)?.[action]) return null
  return { type: 'permission_response', requestId, allowed: action === 'allow' }
}
