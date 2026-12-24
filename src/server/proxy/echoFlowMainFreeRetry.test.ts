import { describe, expect, test } from 'bun:test'
import {
  ECHOFLOW_MAIN_FREE_MAX_DELAY_MS,
  ECHOFLOW_MAIN_FREE_RETRY_POLICY,
  classifyEchoFlowMainFreeFailure,
  classifyEchoFlowMainFreeHttpFailure,
  echoFlowMainFreeBackoffMs,
  echoFlowMainFreeRetryAfterMs,
  echoFlowMainFreeRetryDelayMs,
  runEchoFlowMainFreeWithRetry,
  type EchoFlowMainFreeAttemptResult,
  type EchoFlowMainFreeFailure,
} from './echoFlowMainFreeRetry.js'

const noJitter = () => 0.5

describe('main free-tier backoff', () => {
  test('doubles from 2s and caps at 20s', () => {
    expect([1, 2, 3, 4, 5].map(retry => echoFlowMainFreeBackoffMs(retry, ECHOFLOW_MAIN_FREE_RETRY_POLICY, noJitter)))
      .toEqual([2_000, 4_000, 8_000, 16_000, 20_000])
  })

  test('keeps a jittered wait inside the cap', () => {
    for (const random of [() => 0, () => 1]) {
      for (let retry = 1; retry <= 5; retry += 1) {
        expect(echoFlowMainFreeBackoffMs(retry, ECHOFLOW_MAIN_FREE_RETRY_POLICY, random))
          .toBeLessThanOrEqual(ECHOFLOW_MAIN_FREE_MAX_DELAY_MS)
      }
    }
  })
})

describe('main free-tier retry decision', () => {
  test('honors a Retry-After inside the cap and refuses one beyond it', () => {
    expect(echoFlowMainFreeRetryDelayMs({ code: 'RATE_LIMIT', retryAfterMs: 20_000 }, 1)).toBe(20_000)
    expect(echoFlowMainFreeRetryDelayMs({ code: 'RATE_LIMIT', retryAfterMs: 20_001 }, 1)).toBeUndefined()
  })

  test('retries a saturated relay 429 but not exhausted free quota', () => {
    expect(echoFlowMainFreeRetryDelayMs({ code: 'RATE_LIMIT' }, 1, ECHOFLOW_MAIN_FREE_RETRY_POLICY, noJitter)).toBe(2_000)
    expect(echoFlowMainFreeRetryDelayMs({ code: 'QUOTA' }, 1)).toBeUndefined()
  })

  test('stops at the retry budget', () => {
    expect(echoFlowMainFreeRetryDelayMs({ code: 'SERVER' }, 5, ECHOFLOW_MAIN_FREE_RETRY_POLICY, noJitter)).toBe(20_000)
    expect(echoFlowMainFreeRetryDelayMs({ code: 'SERVER' }, 6)).toBeUndefined()
  })

  test('never retries a deterministic failure', () => {
    for (const code of ['AUTH', 'MODEL_NOT_FOUND', 'INVALID_REQUEST', 'ABORTED', 'UNKNOWN'] as const) {
      expect(echoFlowMainFreeRetryDelayMs({ code }, 1)).toBeUndefined()
    }
  })
})

describe('main free-tier failure classification', () => {
  test('separates the station transient messages from deterministic ones', () => {
    expect(classifyEchoFlowMainFreeFailure('temporarily unavailable')).toBe('SERVER')
    expect(classifyEchoFlowMainFreeFailure('malformed server-sent event JSON')).toBe('TRANSPORT')
    // The relay answers a saturated group with a 429, which the client reads as
    // a rate limit rather than a server fault; both are retryable.
    expect(classifyEchoFlowMainFreeFailure('Current group upstream load is saturated')).toBe('RATE_LIMIT')
    expect(classifyEchoFlowMainFreeFailure('fetch failed')).toBe('TRANSPORT')
    expect(classifyEchoFlowMainFreeFailure('404 model_not_found')).toBe('MODEL_NOT_FOUND')
    expect(classifyEchoFlowMainFreeFailure('insufficient_quota')).toBe('QUOTA')
  })

  test('treats quota exhaustion as terminal even on a 429', () => {
    expect(classifyEchoFlowMainFreeHttpFailure(429, 'insufficient_quota').code).toBe('QUOTA')
    expect(classifyEchoFlowMainFreeHttpFailure(429, 'Current group upstream load is saturated').code).toBe('RATE_LIMIT')
    expect(classifyEchoFlowMainFreeHttpFailure(429, '').code).toBe('RATE_LIMIT')
  })

  test('re-codes the dead-key lockout to AUTH so retries never restart its lockout window', () => {
    for (const message of [
      'You have used invalid tokens multiple times, please wait 120 seconds before trying again',
      '多次使用无效令牌，请 120 秒后再试',
    ]) {
      expect(classifyEchoFlowMainFreeFailure(message)).toBe('AUTH')
      expect(classifyEchoFlowMainFreeHttpFailure(429, message).code).toBe('AUTH')
    }
  })

  test('applies the station client re-coding rules out of the fallback bucket', () => {
    expect(classifyEchoFlowMainFreeFailure('Upstream {"type":"overloaded_error"}')).toBe('SERVER')
    expect(classifyEchoFlowMainFreeFailure('{"type":"api_error"}')).toBe('SERVER')
    expect(classifyEchoFlowMainFreeFailure('Could not parse Anthropic SSE event')).toBe('TRANSPORT')
    expect(classifyEchoFlowMainFreeFailure('model "x" returned a completed response with no content')).toBe('EMPTY_RESPONSE')
  })

  test('classifies status codes without reading the body', () => {
    expect(classifyEchoFlowMainFreeHttpFailure(401, '').code).toBe('AUTH')
    expect(classifyEchoFlowMainFreeHttpFailure(403, '').code).toBe('AUTH')
    expect(classifyEchoFlowMainFreeHttpFailure(404, '').code).toBe('MODEL_NOT_FOUND')
    expect(classifyEchoFlowMainFreeHttpFailure(400, 'bad request').code).toBe('INVALID_REQUEST')
    expect(classifyEchoFlowMainFreeHttpFailure(503, '').code).toBe('SERVER')
    expect(classifyEchoFlowMainFreeHttpFailure(504, '').code).toBe('TIMEOUT')
  })

  test('reads the relay wait from either header', () => {
    expect(echoFlowMainFreeRetryAfterMs(new Headers({ 'retry-after': '3' }))).toBe(3_000)
    expect(echoFlowMainFreeRetryAfterMs(new Headers({ 'retry-after-ms': '1500' }))).toBe(1_500)
    expect(echoFlowMainFreeRetryAfterMs(new Headers())).toBeUndefined()
    expect(echoFlowMainFreeRetryAfterMs(undefined)).toBeUndefined()
  })
})

describe('main free-tier retry loop', () => {
  const waits: number[] = []
  const recordWait = async (delayMs: number) => {
    waits.push(delayMs)
    return true
  }

  test('retries five times then gives up', async () => {
    waits.length = 0
    let attempts = 0
    await expect(runEchoFlowMainFreeWithRetry<string>({
      wait: recordWait,
      random: noJitter,
      attempt: async (): Promise<EchoFlowMainFreeAttemptResult<string>> => {
        attempts += 1
        return { outcome: 'failure', failure: { code: 'SERVER' }, outputStarted: false }
      },
    })).rejects.toThrow()
    expect(attempts).toBe(6)
    expect(waits).toEqual([2_000, 4_000, 8_000, 16_000, 20_000])
  })

  test('returns the first success without waiting', async () => {
    waits.length = 0
    let attempts = 0
    const value = await runEchoFlowMainFreeWithRetry<string>({
      wait: recordWait,
      attempt: async (): Promise<EchoFlowMainFreeAttemptResult<string>> => {
        attempts += 1
        return attempts === 1
          ? { outcome: 'failure', failure: { code: 'TRANSPORT' }, outputStarted: false }
          : { outcome: 'success', value: 'ok' }
      },
    })
    expect(value).toBe('ok')
    expect(attempts).toBe(2)
    expect(waits).toHaveLength(1)
  })

  test('never replays an attempt that already emitted output', async () => {
    waits.length = 0
    let attempts = 0
    await expect(runEchoFlowMainFreeWithRetry<string>({
      wait: recordWait,
      attempt: async (): Promise<EchoFlowMainFreeAttemptResult<string>> => {
        attempts += 1
        return { outcome: 'failure', failure: { code: 'TRANSPORT' }, outputStarted: true }
      },
    })).rejects.toThrow()
    expect(attempts).toBe(1)
    expect(waits).toHaveLength(0)
  })

  test('stops immediately once the caller cancels', async () => {
    waits.length = 0
    const controller = new AbortController()
    let attempts = 0
    await expect(runEchoFlowMainFreeWithRetry<string>({
      signal: controller.signal,
      wait: recordWait,
      attempt: async (): Promise<EchoFlowMainFreeAttemptResult<string>> => {
        attempts += 1
        controller.abort()
        return { outcome: 'failure', failure: { code: 'SERVER' }, outputStarted: false }
      },
    })).rejects.toThrow()
    expect(attempts).toBe(1)
    expect(waits).toHaveLength(0)
  })

  test('does not retry a terminal failure', async () => {
    waits.length = 0
    let attempts = 0
    const failure: EchoFlowMainFreeFailure = { code: 'QUOTA', status: 429, message: 'insufficient_quota' }
    await expect(runEchoFlowMainFreeWithRetry<string>({
      wait: recordWait,
      attempt: async (): Promise<EchoFlowMainFreeAttemptResult<string>> => {
        attempts += 1
        return { outcome: 'failure', failure, outputStarted: false }
      },
    })).rejects.toMatchObject({ failure })
    expect(attempts).toBe(1)
    expect(waits).toHaveLength(0)
  })
})
