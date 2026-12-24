import type { PromptResponse } from '@agentclientprotocol/sdk'
import { isTokenCount } from './acpProjection.js'
import type { RuntimeRequestFailure } from './contract.js'

const statuses = {
  INVALID_ARGUMENT: 400, UNAUTHENTICATED: 401, PERMISSION_DENIED: 403, NOT_FOUND: 404,
  RESOURCE_EXHAUSTED: 429, INTERNAL: 500, BAD_GATEWAY: 502, UNAVAILABLE: 503, DEADLINE_EXCEEDED: 504,
} as const

function failure(status: number | null, retryable = false): RuntimeRequestFailure {
  if (status === 429) return { status, retryable: false, code: 'RUNTIME_QUOTA', message: 'The bound account has insufficient quota or capacity.' }
  if (status === 401 || status === 403) return { status, retryable: false, code: 'RUNTIME_AUTH_REQUIRED', message: 'Check the bound runtime account.' }
  return { status, retryable, code: 'RUNTIME_REQUEST_FAILED',
    message: status ? 'The runtime rejected the request (' + status + ').' : 'The runtime could not confirm the request.' }
}

// Only recognize standalone AGY executor frames. Prose, code and quoted error
// messages must reach the user intact. Never forward the endpoint or raw details.
export function acpExecutorWarning(text: string): RuntimeRequestFailure | undefined {
  const match = /^\s*⚠\uFE0F?[ \t]+([^\r\n]+)\s*$/u.exec(text)
  if (!match) return
  const line = match[1]!
  const named = /^([A-Z_]+) \(code (\d{3})\):\s*\S/.exec(line)
  if (named && Object.hasOwn(statuses, named[1]!)) {
    const status = statuses[named[1] as keyof typeof statuses]
    if (Number(named[2]) === status) return failure(status, [404, 500, 502, 503].includes(status))
  }
  if (/^(?:Individual quota reached\.|Your organization's prepaid balance is insufficient\.|You have exhausted your capacity\b)/i.test(line)) {
    return failure(429)
  }
  if (/^agent executor error: generating and executing: request failed: .+: Bad Gateway$/i.test(line)) return failure(502, true)
  if (/^There was a network issue connecting to the server, please try again\.$/.test(line)) return failure(null)
}

export function acpRequestFailure(error: unknown): RuntimeRequestFailure | undefined {
  if (!error || typeof error !== 'object') return
  const { code, message } = error as { code?: unknown; message?: unknown }
  if (code === -32002) return { code: 'RUNTIME_SESSION_UNAVAILABLE', status: 404, retryable: false, message: 'The native session is unavailable for this account.' }
  if (code === -32000) return failure(401)
  if (typeof message === 'string' && /Individual quota reached\.|prepaid balance is insufficient|RESOURCE_EXHAUSTED \(code 429\)/i.test(message)) {
    return failure(429)
  }
}

export function sessionTokens(usage?: PromptResponse['usage']) {
  if (!usage || !isTokenCount(usage.inputTokens) || !isTokenCount(usage.outputTokens)) return
  const { inputTokens, outputTokens, thoughtTokens } = usage
  const cached = (isTokenCount(usage.cachedReadTokens) ? usage.cachedReadTokens : 0) +
    (isTokenCount(usage.cachedWriteTokens) ? usage.cachedWriteTokens : 0)
  const included = usage.totalTokens === inputTokens + cached + outputTokens || usage.totalTokens === inputTokens + outputTokens
  const output = outputTokens + (!included && isTokenCount(thoughtTokens) ? thoughtTokens : 0)
  return isTokenCount(output) ? { inputTokens, outputTokens: output } : undefined
}
