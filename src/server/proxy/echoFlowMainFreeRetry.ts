/**
 * Main-station free-tier request recovery.
 *
 * The station's desktop relay retries transient relay failures before it gives
 * up on a turn. This module reproduces that policy for the free provider only:
 * every other provider keeps its single-attempt behavior.
 *
 * A retry replays the same free endpoint. There is no paid fallback, so a free
 * request can never be billed to the account's quota.
 *
 * Replaying an inference request is only safe while the caller has seen
 * nothing. `attempt` therefore reports whether output already escaped, and the
 * loop refuses to retry once it has.
 */

export const ECHOFLOW_MAIN_FREE_MAX_RETRIES = 5
export const ECHOFLOW_MAIN_FREE_INITIAL_DELAY_MS = 2_000
export const ECHOFLOW_MAIN_FREE_MAX_DELAY_MS = 20_000
export const ECHOFLOW_MAIN_FREE_JITTER_RATIO = 0.1
/** A stalled relay must reach the retry policy while the user is still watching. */
export const ECHOFLOW_MAIN_FREE_STREAM_IDLE_TIMEOUT_MS = 90_000

export type EchoFlowMainFreeFailureCode =
  | 'EMPTY_RESPONSE'
  | 'RATE_LIMIT'
  | 'SERVER'
  | 'TIMEOUT'
  | 'TRANSPORT'
  | 'ABORTED'
  | 'AUTH'
  | 'QUOTA'
  | 'INVALID_REQUEST'
  | 'MODEL_NOT_FOUND'
  | 'UNKNOWN'

export type EchoFlowMainFreeFailure = {
  code: EchoFlowMainFreeFailureCode
  /** Upstream-requested wait, when the relay sent one. */
  retryAfterMs?: number
  /** Upstream HTTP status, when the failure came from a response. */
  status?: number
  message?: string
}

const RETRYABLE_CODES: ReadonlySet<EchoFlowMainFreeFailureCode> = new Set([
  'EMPTY_RESPONSE',
  'RATE_LIMIT',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
])

/**
 * A completed response that carries no usable content.
 *
 * The station's adapter reads this as its own `EMPTY_RESPONSE` code and spends
 * the retry budget on it, so the converter's wording has to land here too.
 */
const EMPTY_RESPONSE_PATTERN = /returned no content|no message choice|invalid response|completed response with no content|returned no body for stream|stream ended without finish_reason/i

export type EchoFlowMainFreeRetryPolicy = {
  maxRetries: number
  initialDelayMs: number
  maxDelayMs: number
  jitterRatio: number
}

export const ECHOFLOW_MAIN_FREE_RETRY_POLICY: EchoFlowMainFreeRetryPolicy = Object.freeze({
  maxRetries: ECHOFLOW_MAIN_FREE_MAX_RETRIES,
  initialDelayMs: ECHOFLOW_MAIN_FREE_INITIAL_DELAY_MS,
  maxDelayMs: ECHOFLOW_MAIN_FREE_MAX_DELAY_MS,
  jitterRatio: ECHOFLOW_MAIN_FREE_JITTER_RATIO,
})

/**
 * Exponential backoff from `initialDelayMs`, capped at `maxDelayMs`, with a
 * symmetric jitter band around the computed value. The cap applies after the
 * jitter so no wait ever exceeds it.
 */
export function echoFlowMainFreeBackoffMs(
  retry: number,
  policy: EchoFlowMainFreeRetryPolicy = ECHOFLOW_MAIN_FREE_RETRY_POLICY,
  random: () => number = Math.random,
): number {
  const exponent = Math.min(Math.max(retry, 1) - 1, 1024)
  const exponential = Math.min(policy.initialDelayMs * 2 ** exponent, policy.maxDelayMs)
  const jitter = 1 - policy.jitterRatio + 2 * policy.jitterRatio * random()
  return Math.min(exponential * jitter, policy.maxDelayMs)
}

/**
 * The wait before the next attempt, or `undefined` when the failure must not be
 * retried. A relay that asks for longer than the cap is not retried at all:
 * waiting that long would strand the turn instead of failing it.
 */
export function echoFlowMainFreeRetryDelayMs(
  failure: EchoFlowMainFreeFailure,
  retry: number,
  policy: EchoFlowMainFreeRetryPolicy = ECHOFLOW_MAIN_FREE_RETRY_POLICY,
  random: () => number = Math.random,
): number | undefined {
  if (!RETRYABLE_CODES.has(failure.code)) return undefined
  if (retry < 1 || retry > policy.maxRetries) return undefined
  const requested = failure.retryAfterMs
  if (requested !== undefined && Number.isFinite(requested) && requested > 0) {
    if (requested > policy.maxDelayMs) return undefined
    return requested
  }
  return echoFlowMainFreeBackoffMs(retry, policy, random)
}

function sleep(delayMs: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, delayMs)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

let testWait: ((delayMs: number, signal?: AbortSignal) => Promise<boolean>) | undefined

/**
 * Replace the backoff wait so a test can drive the whole budget without real
 * time. Passing `undefined` restores the real wait.
 */
export function setEchoFlowMainFreeRetryWaitForTests(
  wait: ((delayMs: number, signal?: AbortSignal) => Promise<boolean>) | undefined,
): void {
  testWait = wait
}

export type EchoFlowMainFreeAttemptResult<T> =
  | { outcome: 'success'; value: T }
  | { outcome: 'failure'; failure: EchoFlowMainFreeFailure; outputStarted: boolean }

export type EchoFlowMainFreeRetryOptions<T> = {
  attempt: (attemptNumber: number) => Promise<EchoFlowMainFreeAttemptResult<T>>
  signal?: AbortSignal
  policy?: EchoFlowMainFreeRetryPolicy
  random?: () => number
  /** Injectable backoff wait, so callers can drive the loop without real time. */
  wait?: (delayMs: number, signal?: AbortSignal) => Promise<boolean>
  onRetry?: (event: { retry: number; delayMs: number; failure: EchoFlowMainFreeFailure }) => void
}

/**
 * Run one request with the station's retry budget.
 *
 * `attempt` classifies its own failure and reports whether any output already
 * reached the caller. An attempt that emitted output is never replayed, and
 * neither is an attempt cancelled by `signal`.
 */
export async function runEchoFlowMainFreeWithRetry<T>(
  options: EchoFlowMainFreeRetryOptions<T>,
): Promise<T> {
  const policy = options.policy ?? ECHOFLOW_MAIN_FREE_RETRY_POLICY
  const wait = options.wait ?? testWait ?? sleep
  let retry = 0
  for (;;) {
    options.signal?.throwIfAborted()
    const result = await options.attempt(retry)
    if (result.outcome === 'success') return result.value
    const { failure } = result
    if (failure.code === 'ABORTED' || options.signal?.aborted || result.outputStarted) {
      throw toError(failure)
    }
    const delayMs = echoFlowMainFreeRetryDelayMs(failure, retry + 1, policy, options.random)
    if (delayMs === undefined) throw toError(failure)
    retry += 1
    options.onRetry?.({ retry, delayMs, failure })
    if (!await wait(delayMs, options.signal)) throw toError({ ...failure, code: 'ABORTED' })
  }
}

function toError(failure: EchoFlowMainFreeFailure): Error {
  const error = new Error(failure.message ?? `EchoFlow main free request failed (${failure.code})`)
  error.name = 'EchoFlowMainFreeRequestError'
  // The caller needs the classification to answer with the upstream's own
  // status instead of a generic gateway failure.
  Object.assign(error, { failure })
  return error
}

// ─── Failure classification ────────────────────────────────

/**
 * The gateway's lockout after repeated dead-key requests. Answered as a 429,
 * yet every retry restarts the 120s window, so the station's client re-codes
 * it to AUTH and never retries it.
 */
const LOCKOUT_PHRASES = ['used invalid tokens multiple times', '多次使用无效令牌']

const QUOTA_PATTERN = /\binsufficient[\s_-]+(?:quota|balance|credits?)\b|\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b|\bexceed(?:ed|s)?[\s_-]+(?:(?:your|the)[\s_-]+)?(?:current[\s_-]+)?quota\b|\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b|\bout[\s_-]+of[\s_-]+(?:credits?|budget)\b|\binsufficient_quota\b/i

const CONTEXT_OVERFLOW_PATTERN = /\bcontext[\s_-]+(?:window|length)[\s_-]+(?:exceed(?:ed|s)?|overflow(?:ed)?|limit[\s_-]+exceeded)\b|\b(?:maximum|max)(?:\s+(?:allowed|supported))?\s+context\s+(?:length|window)\b/i
const MODEL_NOT_FOUND_PATTERN = /\bmodel[\s_-]*not[\s_-]*found\b|\bno such model\b|\bmodel does not exist\b/i
const AUTH_PATTERN = /\b401\b|\b403\b|\bunauthorized\b|\bforbidden\b|\binvalid[\s_-]+(?:api[\s_-]+)?key\b|\binvalid token\b|\btoken not provided\b|\bauthentication\b|\bpermission[\s_-]+denied\b/i
const INVALID_REQUEST_PATTERN = /\b400\b|\b413\b|\b422\b|\binvalid[\s_-]?request\b|\bpayload too large\b|\brequest body too large\b/i
const RATE_LIMIT_PATTERN = /\b429\b|rate[\s_.-]?limit|too many requests|\bupstream load is saturated\b|\bchannels are full\b/i
const SERVER_PATTERN = /\b5\d\d\b|service[\s_.-]?unavailable|server[\s_.-]?error|internal[\s_.-]?error|\btemporarily unavailable\b|\bprovider[\s_.-]?returned[\s_.-]?error\b/i
const TIMEOUT_PATTERN = /\btime(?:d)?[\s_-]*out\b|\btimeout\b/i
const TRANSPORT_PATTERN = /\b(?:network|connection|socket|fetch)\b|\bECONN[A-Z]+\b|\bother side closed\b|\bterminated\b|premature close|\bstream ended (?:before|without)\b|\bended without\b|\bhttp2 request did not get a response\b|\breset before headers\b|\bsocket hang up\b|\bgetaddrinfo\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bupstream[\s_-]+connect\b/i

/**
 * Map a transport error or upstream message to the station's failure codes,
 * following the station client's classifier order and its relay-failure
 * re-coding rules.
 *
 * Order matters: quota and context overflow come before 429/400 so a rate
 * limit caused by an exhausted balance stays terminal. The relay's own
 * transient phrases and its dead-key lockout are then re-coded the same way
 * the station client re-codes them before its retry policy reads them.
 */
export function classifyEchoFlowMainFreeFailure(message: string): EchoFlowMainFreeFailureCode {
  if (LOCKOUT_PHRASES.some(phrase => message.includes(phrase))) return 'AUTH'
  if (CONTEXT_OVERFLOW_PATTERN.test(message)) return 'INVALID_REQUEST'
  if (QUOTA_PATTERN.test(message)) return 'QUOTA'
  if (AUTH_PATTERN.test(message)) return 'AUTH'
  if (MODEL_NOT_FOUND_PATTERN.test(message)) return 'MODEL_NOT_FOUND'
  if (INVALID_REQUEST_PATTERN.test(message)) return 'INVALID_REQUEST'
  if (EMPTY_RESPONSE_PATTERN.test(message)) return 'EMPTY_RESPONSE'
  if (RATE_LIMIT_PATTERN.test(message)) return 'RATE_LIMIT'
  if (SERVER_PATTERN.test(message)) return 'SERVER'
  if (TIMEOUT_PATTERN.test(message)) return 'TIMEOUT'
  if (TRANSPORT_PATTERN.test(message)) return 'TRANSPORT'
  // The station client re-codes these out of its fallback PI_AI_ERROR bucket.
  if (message.includes('"overloaded_error"') || message.includes('"api_error"')) return 'SERVER'
  if (message.includes('Could not parse Anthropic SSE event') || message.includes('malformed server-sent event JSON')) {
    return 'TRANSPORT'
  }
  return 'UNKNOWN'
}

/** `Retry-After` in seconds, or `retry-after-ms` when the relay sends it. */
export function echoFlowMainFreeRetryAfterMs(headers: Headers | undefined): number | undefined {
  if (!headers) return undefined
  const millis = headers.get('retry-after-ms')
  if (millis) {
    const value = Number.parseFloat(millis)
    if (Number.isFinite(value) && value > 0) return value
  }
  const seconds = headers.get('retry-after')
  if (!seconds) return undefined
  const numeric = Number.parseFloat(seconds)
  const delayMs = Number.isNaN(numeric) ? Date.parse(seconds) - Date.now() : numeric * 1000
  return Number.isFinite(delayMs) && delayMs > 0 ? delayMs : undefined
}

/**
 * Classify an HTTP failure of the free endpoint.
 *
 * Status decides the class when it is unambiguous; the body only refines a
 * status the relay uses for both transient and terminal failures.
 */
export function classifyEchoFlowMainFreeHttpFailure(status: number, body: string): EchoFlowMainFreeFailure {
  const failure: EchoFlowMainFreeFailure = {
    code: classifyEchoFlowMainFreeFailure(body),
    status,
    message: body.slice(0, 500),
  }
  if (status === 401 || status === 403) return { ...failure, code: 'AUTH' }
  if (status === 404) return { ...failure, code: 'MODEL_NOT_FOUND' }
  if (status === 400 || status === 413 || status === 422) {
    // A 400 that reports transient relay trouble still deserves the retry
    // budget; anything else at this status is the caller's own request.
    return failure.code === 'SERVER' || failure.code === 'TRANSPORT'
      ? failure
      : { ...failure, code: 'INVALID_REQUEST' }
  }
  if (status === 429) {
    return failure.code === 'QUOTA' || failure.code === 'AUTH' ? failure : { ...failure, code: 'RATE_LIMIT' }
  }
  if (status === 408 || status === 504) return { ...failure, code: 'TIMEOUT' }
  if (status >= 500) return { ...failure, code: 'SERVER' }
  if (failure.code === 'UNKNOWN') return { ...failure, code: 'INVALID_REQUEST' }
  return failure
}
