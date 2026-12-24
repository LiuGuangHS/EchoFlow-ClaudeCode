import { afterEach, describe, expect, test } from 'bun:test'

import { subprocessEnv } from './subprocessEnv.js'
import { deleteEnvWithLegacy, readEnvWithLegacy, readLegacyProductEnv } from '../shared/brandCompatibility.js'

const originalLocalAccessToken = readLegacyProductEnv('LOCAL_ACCESS_TOKEN')
const originalScrubFlag = process.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB

afterEach(() => {
  if (originalLocalAccessToken === undefined) {
    deleteEnvWithLegacy(process.env, 'LOCAL_ACCESS_TOKEN')
  } else {
    process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN = originalLocalAccessToken
  }

  if (originalScrubFlag === undefined) {
    delete process.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB
  } else {
    process.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB = originalScrubFlag
  }
})

describe('subprocessEnv', () => {
  test('never exposes the desktop local access token to tool subprocesses', () => {
    process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    delete process.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB

    const env = subprocessEnv()

    expect(readEnvWithLegacy(env, 'LOCAL_ACCESS_TOKEN')).toBeUndefined()
    expect(readLegacyProductEnv('LOCAL_ACCESS_TOKEN')).toBe('desktop-local-secret')
  })

  test('keeps the session collaboration token in-process only', () => {
    const original = readLegacyProductEnv('SESSION_COLLABORATION_TOKEN')
    process.env.ECHOFLOW_SESSION_COLLABORATION_TOKEN = 'collaboration-secret'
    try {
      expect(subprocessEnv().ECHOFLOW_SESSION_COLLABORATION_TOKEN).toBeUndefined()
      expect(readLegacyProductEnv('SESSION_COLLABORATION_TOKEN')).toBe('collaboration-secret')
    } finally {
      if (original === undefined) deleteEnvWithLegacy(process.env, 'SESSION_COLLABORATION_TOKEN')
      else process.env.ECHOFLOW_SESSION_COLLABORATION_TOKEN = original
    }
  })
})
