import { afterEach, beforeEach, expect, test } from 'bun:test'
import {
  addToTotalGenerationDuration,
  getSessionId,
  resetCostState,
  resetTotalDurationStateAndCost_FOR_TESTS_ONLY,
} from './bootstrap/state.js'
import {
  getSessionUsageSnapshot,
  restoreCostStateForSession,
  saveCurrentSessionCosts,
} from './cost-tracker.js'
import { getCurrentProjectConfig } from './utils/config.js'

// In test mode the current project is an in-memory fixture.
let previous: Record<string, unknown>
beforeEach(() => {
  expect(process.env.NODE_ENV).toBe('test')
  previous = { ...getCurrentProjectConfig() }
  resetCostState()
})

afterEach(() => {
  const config = getCurrentProjectConfig()
  for (const key of Object.keys(config)) Reflect.deleteProperty(config, key)
  Object.assign(config, previous)
  resetCostState()
})

const empty = { totalDecodeDuration: 0, totalTtftDuration: 0, totalTtftCount: 0, lastTtftDuration: null }

test('round trips request totals and a zero last wait, keeping the older aggregate and project extensions', () => {
  Object.assign(getCurrentProjectConfig(), { extension: { persist: true } })
  expect(getSessionUsageSnapshot()).toMatchObject(empty)
  addToTotalGenerationDuration(321, 62)
  addToTotalGenerationDuration(129, 0)
  const expected = { totalDecodeDuration: 450, totalTtftDuration: 62, totalTtftCount: 2, lastTtftDuration: 0 }
  expect(getSessionUsageSnapshot()).toMatchObject(expected)
  saveCurrentSessionCosts()
  expect(getCurrentProjectConfig()).toMatchObject({
    lastTtftDuration: 62, lastTtftCount: 2, lastRequestTtftDuration: 0, extension: { persist: true },
  })
  resetCostState()
  expect(restoreCostStateForSession('another-session')).toBe(false)
  expect(getSessionUsageSnapshot()).toMatchObject(empty)
  expect(restoreCostStateForSession(getSessionId())).toBe(true)
  expect(getSessionUsageSnapshot()).toMatchObject(expected)
  addToTotalGenerationDuration(8, 11)
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalDecodeDuration: 458, totalTtftDuration: 73, totalTtftCount: 3, lastTtftDuration: 11,
  })
  resetTotalDurationStateAndCost_FOR_TESTS_ONLY()
  expect(getSessionUsageSnapshot()).toMatchObject(empty)
})

test('an older total without a count remains readable and never skews the first measured average', () => {
  Object.assign(getCurrentProjectConfig(), {
    lastSessionId: getSessionId(), lastTtftDuration: 900, lastDecodeDuration: 600,
    lastTtftCount: undefined, lastRequestTtftDuration: undefined,
  })
  expect(restoreCostStateForSession(getSessionId())).toBe(true)
  expect(getSessionUsageSnapshot()).toMatchObject({ ...empty, totalTtftDuration: 900, totalDecodeDuration: 600 })
  addToTotalGenerationDuration(70, 19)
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalDecodeDuration: 670, totalTtftDuration: 19, totalTtftCount: 1, lastTtftDuration: 19,
  })
})

test('broken statistics cannot introduce invalid counts, decode spans or latest waits', () => {
  Object.assign(getCurrentProjectConfig(), {
    lastSessionId: getSessionId(), lastTtftDuration: -88, lastDecodeDuration: NaN,
    lastTtftCount: 1.5, lastRequestTtftDuration: -4,
  })
  expect(restoreCostStateForSession(getSessionId())).toBe(true)
  addToTotalGenerationDuration(-1, Infinity)
  expect(getSessionUsageSnapshot()).toMatchObject(empty)
})
