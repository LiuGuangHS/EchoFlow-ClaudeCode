import { describe, expect, it } from 'bun:test'
import {
  createTranscriptTimingAccumulator,
  estimateCostUSD,
  isBillableUsageRecord,
  resolveModelCosts,
} from './usageAccounting.js'

describe('request timing from a session transcript', () => {
  const reply = { type: 'assistant', requestId: 'call', message: { id: 'reused' } }

  it('counts the measured parts of each request once across blocks and tool continuations', () => {
    const timing = createTranscriptTimingAccumulator()
    timing.add(reply)
    timing.add({ ...reply, ttftMs: 15 })
    const first = timing.snapshot()
    timing.add({ ...reply, ttftMs: 15, durationMs: 95, decodeMs: 80 })
    timing.add({ type: 'system', subtype: 'api_metrics', requestId: 'call', ttftMs: 15, durationMs: 95 })
    timing.add({ ...reply, requestId: 'after-tool', ttftMs: 0, durationMs: 21, decodeMs: 21 })
    timing.add({ ...reply, ttftMs: 15 })
    expect(first).toEqual({
      totalAPIDuration: 0, totalDecodeDuration: 0, totalTtftDuration: 15, totalTtftCount: 1, lastTtftDuration: 15,
    })
    expect(timing.snapshot()).toEqual({
      totalAPIDuration: 116, totalDecodeDuration: 101, totalTtftDuration: 15, totalTtftCount: 2, lastTtftDuration: 0,
    })
  })

  it('supports request metrics without usage, message ids without headers and independent legacy rows', () => {
    const timing = createTranscriptTimingAccumulator()
    timing.add({ type: 'system', subtype: 'api_metrics', requestId: 'r', ttftMs: 7, durationMs: 25 })
    const legacy = { type: 'assistant', message: { id: 'm' }, ttftMs: 9 }
    timing.add(legacy)
    timing.add(legacy)
    timing.add({ type: 'assistant', ttftMs: 4 })
    timing.add({ type: 'assistant', ttftMs: 2 })
    expect(timing.snapshot()).toEqual({
      totalAPIDuration: 25, totalDecodeDuration: 0, totalTtftDuration: 22, totalTtftCount: 4, lastTtftDuration: 2,
    })
  })

  it('excludes inherited, failed, unrelated and invalid samples without inferring latency from timestamps', () => {
    const timing = createTranscriptTimingAccumulator()
    for (const record of [
      null, reply, { ...reply, otps: 42 }, { ...reply, ttftMs: NaN, decodeMs: -2, durationMs: Infinity },
      { type: 'system', subtype: 'api_metrics', ttftMs: 9 }, { type: 'user', durationMs: 100 },
      { ...reply, isSidechain: true, ttftMs: 1 }, { ...reply, isApiErrorMessage: true, ttftMs: 1 },
      { ...reply, error: 'failed', durationMs: 1 },
      { ...reply, ttftMs: 1, forkedFrom: { sessionId: 'original', messageUuid: 'previous' } },
    ]) timing.add(record)
    expect(timing.snapshot()).toEqual({
      totalAPIDuration: 0, totalDecodeDuration: 0, totalTtftDuration: 0, totalTtftCount: 0, lastTtftDuration: null,
    })
  })
})

const ONE_MILLION = 1_000_000

function tokens(overrides: Partial<Parameters<typeof estimateCostUSD>[1]> = {}) {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    ...overrides,
  }
}

describe('resolveModelCosts', () => {
  it('prices every Claude family the app can run', () => {
    expect(resolveModelCosts('claude-opus-5')).toMatchObject({
      inputTokens: 5,
      outputTokens: 25,
      promptCacheReadTokens: 0.5,
      promptCacheWriteTokens: 6.25,
    })
    expect(resolveModelCosts('claude-opus-4-8')?.inputTokens).toBe(5)
    expect(resolveModelCosts('claude-opus-4-1')?.inputTokens).toBe(15)
    expect(resolveModelCosts('claude-fable-5')?.outputTokens).toBe(50)
    expect(resolveModelCosts('claude-haiku-4-5')?.outputTokens).toBe(5)
  })

  it('prices Sonnet 5 at its published $2/$10, which replaced the announced $3/$15', () => {
    expect(resolveModelCosts('claude-sonnet-5')).toEqual({
      inputTokens: 2,
      outputTokens: 10,
      promptCacheWriteTokens: 2.5,
      promptCacheReadTokens: 0.2,
      webSearchRequests: 0.01,
    })
    // Sonnet 4.x keeps the older Sonnet rate.
    expect(resolveModelCosts('claude-sonnet-4-6')).toMatchObject({ inputTokens: 3, outputTokens: 15 })
  })

  it('prices Opus 5.5 below Opus 5 rather than inheriting the shorter prefix', () => {
    expect(resolveModelCosts('claude-opus-5-5')).toEqual({
      inputTokens: 4,
      outputTokens: 20,
      promptCacheWriteTokens: 5,
      promptCacheReadTokens: 0.2,
      webSearchRequests: 0.01,
    })
    expect(resolveModelCosts('anthropic/claude-opus-5-5')).toEqual(resolveModelCosts('claude-opus-5-5')!)
    expect(resolveModelCosts('claude-opus-5')).toMatchObject({ inputTokens: 5, outputTokens: 25 })
  })

  it('sees through the decorations gateways and dated snapshots add', () => {
    const opus = resolveModelCosts('claude-opus-4-8')
    expect(resolveModelCosts('claude-opus-4-8-r')).toEqual(opus!)
    expect(resolveModelCosts('CLAUDE-OPUS-4-8')).toEqual(opus!)
    expect(resolveModelCosts('anthropic/claude-opus-4-8')).toEqual(opus!)
    expect(resolveModelCosts('claude-haiku-4-5-20251001')?.outputTokens).toBe(5)
  })

  it('picks the longest matching prefix rather than the first', () => {
    // `claude-opus-4-1` bills at the old Opus tier; a bare `claude-opus-4` must not swallow it.
    expect(resolveModelCosts('claude-opus-4-1')?.inputTokens).toBe(15)
    expect(resolveModelCosts('claude-opus-4-5')?.inputTokens).toBe(5)
    // The same holds when a point release extends a whole-number model id.
    expect(resolveModelCosts('claude-sonnet-5')?.inputTokens).toBe(2)
    expect(resolveModelCosts('claude-sonnet-5-5')?.inputTokens).toBe(2)
    expect(resolveModelCosts('claude-fable-5')?.promptCacheReadTokens).toBe(1)
    expect(resolveModelCosts('claude-fable-5-1')?.promptCacheReadTokens).toBe(0.25)
  })

  it('returns null for third-party models instead of guessing Claude rates', () => {
    for (const model of [
      'k3',
      'glm-5.2',
      'MiniMax-M3',
      'deepseek-v4-flash',
      'kimi-k2.7-code',
      'gpt-5.6-sol',
      'grok-4.5',
      'google/gemini-3.6-flash',
      'doubao-seed-2.0-code',
      '<synthetic>',
      '',
      '   ',
    ]) {
      expect(resolveModelCosts(model)).toBeNull()
    }
  })

  it('bills fast mode at its own rate only where fast mode exists', () => {
    expect(resolveModelCosts('claude-opus-5', 'fast')?.inputTokens).toBe(10)
    expect(resolveModelCosts('claude-opus-5', 'standard')?.inputTokens).toBe(5)
    // Sonnet has no fast mode — a stray `speed` must not change what it costs.
    expect(resolveModelCosts('claude-sonnet-5', 'fast')?.inputTokens).toBe(2)
    expect(resolveModelCosts('claude-sonnet-5-5', 'fast')).toEqual(resolveModelCosts('claude-sonnet-5-5')!)
  })

  it('bills Opus 5.5 and Opus 4.8 fast mode at their published premiums', () => {
    // https://platform.claude.com/docs/en/about-claude/pricing#fast-mode-pricing
    expect(resolveModelCosts('claude-opus-5-5', 'fast')).toEqual({
      inputTokens: 8,
      outputTokens: 40,
      promptCacheWriteTokens: 10,
      promptCacheReadTokens: 0.4,
      webSearchRequests: 0.01,
    })
    // Opus 5.5 must not inherit Opus 5's $10/$50 fast rate through the shorter prefix.
    expect(resolveModelCosts('claude-opus-5', 'fast')).toMatchObject({ inputTokens: 10, outputTokens: 50 })
    expect(resolveModelCosts('claude-opus-4-8', 'fast')).toMatchObject({ inputTokens: 10, outputTokens: 50 })
    expect(resolveModelCosts('claude-opus-4-8', 'standard')).toMatchObject({ inputTokens: 5, outputTokens: 25 })
  })
})

describe('isBillableUsageRecord', () => {
  it('rejects usage inherited from the source transcript of a fork', () => {
    expect(isBillableUsageRecord({
      messageId: 'msg_inherited',
      requestId: 'req_inherited',
      forkedFrom: {
        sessionId: 'source-session',
        messageUuid: 'source-assistant',
      },
    })).toBe(false)
  })

  it('does not reject an unrelated or malformed provenance value', () => {
    expect(isBillableUsageRecord({ messageId: 'msg_new' })).toBe(true)
    expect(isBillableUsageRecord({
      messageId: 'msg_new',
      forkedFrom: { sessionId: 'source-session' },
    })).toBe(true)
  })
})

describe('estimateCostUSD', () => {
  it('uses the reduced Fable 5.1 cache-read rate without changing Fable 5', () => {
    const cacheReads = tokens({ cacheReadInputTokens: ONE_MILLION })
    expect(estimateCostUSD('claude-fable-5-1', cacheReads)).toBe(0.25)
    expect(estimateCostUSD('anthropic/claude-fable-5-1-20260825', cacheReads)).toBe(0.25)
    expect(estimateCostUSD('claude-fable-5', cacheReads)).toBe(1)
    expect(estimateCostUSD('claude-fable-5-1', tokens({
      inputTokens: ONE_MILLION,
      outputTokens: ONE_MILLION,
      cacheReadInputTokens: ONE_MILLION,
      cacheCreationInputTokens: ONE_MILLION,
    }))).toBe(72.75)
  })

  it('bills each token bucket at its own rate', () => {
    const cost = estimateCostUSD('claude-opus-5', tokens({
      inputTokens: ONE_MILLION,
      outputTokens: ONE_MILLION,
      cacheReadInputTokens: ONE_MILLION,
      cacheCreationInputTokens: ONE_MILLION,
    }))
    // 5 input + 25 output + 0.50 cache read + 6.25 cache write
    expect(cost).toBeCloseTo(36.75, 10)
  })

  it('bills Sonnet 5 and the newer Sonnet 5.5 identically at $2/$10', () => {
    const million = tokens({
      inputTokens: ONE_MILLION,
      outputTokens: ONE_MILLION,
      cacheReadInputTokens: ONE_MILLION,
      cacheCreationInputTokens: ONE_MILLION,
    })
    // 2 input + 10 output + 0.20 cache read + 2.50 cache write
    expect(estimateCostUSD('claude-sonnet-5', million)).toBeCloseTo(14.7, 10)
    expect(estimateCostUSD('claude-sonnet-5-5', million)).toBeCloseTo(14.7, 10)
  })

  it('bills Opus 5.5 at $4/$20 with the 5%-of-input cache read rate', () => {
    // 4 input + 20 output + 0.20 cache read + 5 cache write
    expect(estimateCostUSD('claude-opus-5-5', tokens({
      inputTokens: ONE_MILLION,
      outputTokens: ONE_MILLION,
      cacheReadInputTokens: ONE_MILLION,
      cacheCreationInputTokens: ONE_MILLION,
    }))).toBeCloseTo(29.2, 10)
    expect(estimateCostUSD('claude-opus-5-5', tokens({ cacheReadInputTokens: ONE_MILLION })))
      .toBeCloseTo(0.2, 10)
  })

  it('bills fast-mode usage at the fast rate and standard usage at the standard rate', () => {
    const million = tokens({ inputTokens: ONE_MILLION, outputTokens: ONE_MILLION })
    expect(estimateCostUSD('claude-opus-5-5', million, 'fast')).toBeCloseTo(48, 10)
    expect(estimateCostUSD('claude-opus-5-5', million, 'standard')).toBeCloseTo(24, 10)
    expect(estimateCostUSD('claude-opus-4-8', million, 'fast')).toBeCloseTo(60, 10)
  })

  it('prices cache reads at a tenth of input, which is why token totals overstate spend', () => {
    const cacheRead = estimateCostUSD('claude-opus-5', tokens({ cacheReadInputTokens: ONE_MILLION }))
    const input = estimateCostUSD('claude-opus-5', tokens({ inputTokens: ONE_MILLION }))
    expect(cacheRead).toBeCloseTo(input! / 10, 10)
  })

  it('charges per web search request', () => {
    expect(estimateCostUSD('claude-opus-5', { ...tokens(), webSearchRequests: 100 }))
      .toBeCloseTo(1, 10)
  })

  it('returns null — never zero — for an unpriceable model', () => {
    const cost = estimateCostUSD('glm-5.2', tokens({
      inputTokens: ONE_MILLION,
      outputTokens: ONE_MILLION,
    }))
    // A zero here would silently understate spend for anyone on third-party providers; callers
    // must be able to tell "no rates published" apart from "this turn was free".
    expect(cost).toBeNull()
  })

  it('costs nothing for a zeroed usage record on a known model', () => {
    expect(estimateCostUSD('claude-opus-5', tokens())).toBe(0)
  })
})
