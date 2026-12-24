import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { shouldSkipWebFetchPreflight } from './utils.js'
import { deleteEnvWithLegacy, readLegacyProductEnv } from '../../shared/brandCompatibility.js'

describe('shouldSkipWebFetchPreflight', () => {
  const originalDesktopServerUrl = readLegacyProductEnv('DESKTOP_SERVER_URL')

  beforeEach(() => {
    deleteEnvWithLegacy(process.env, 'DESKTOP_SERVER_URL')
  })

  afterEach(() => {
    if (originalDesktopServerUrl === undefined) {
      deleteEnvWithLegacy(process.env, 'DESKTOP_SERVER_URL')
    } else {
      process.env.ECHOFLOW_DESKTOP_SERVER_URL = originalDesktopServerUrl
    }
  })

  test('respects explicit true from settings', () => {
    expect(
      shouldSkipWebFetchPreflight({ skipWebFetchPreflight: true }),
    ).toBe(true)
  })

  test('respects explicit false from settings even on desktop', () => {
    process.env.ECHOFLOW_DESKTOP_SERVER_URL = 'http://127.0.0.1:3456'

    expect(
      shouldSkipWebFetchPreflight({ skipWebFetchPreflight: false }),
    ).toBe(false)
  })

  test('defaults to enabled for desktop sessions', () => {
    process.env.ECHOFLOW_DESKTOP_SERVER_URL = 'http://127.0.0.1:3456'

    expect(shouldSkipWebFetchPreflight({})).toBe(true)
  })

  test('defaults to disabled outside desktop sessions', () => {
    expect(shouldSkipWebFetchPreflight({})).toBe(false)
  })
})
