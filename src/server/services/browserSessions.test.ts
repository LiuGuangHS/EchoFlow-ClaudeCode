import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserSessions } from './browserSessions.js'
import { ManagedSettingsService } from './managedSettingsService.js'

const original = process.env.CLAUDE_CONFIG_DIR
const settings = new ManagedSettingsService()
let directory: string
let browsers: BrowserSessions

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'browser-settings-'))
  process.env.CLAUDE_CONFIG_DIR = directory
  browsers = new BrowserSessions(() => {}, {
    builtin: async () => ({
      tabId: 'page', closed: new AbortController().signal, dispose() {},
      async run(action) {
        return { documentId: 1, url: 'https://example.test/', ...(action.action === 'screenshot' && { image: 'YWJj' }) }
      },
    }),
  })
})

afterEach(async () => {
  try { await browsers.close() } finally {
    if (original === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = original
    await rm(directory, { recursive: true, force: true })
  }
})

async function enable() {
  await browsers.configure({ enabled: true, driver: 'builtin', confirmed: true, revision: 0 })
}

test('joins overlapping mounts for a single process and releases keyframes only for the cleared session', async () => {
  await enable()
  const controller = new AbortController()
  const owner = controller.signal
  const mount = mock(async () => {})
  await Promise.all([browsers.prepareClaude('one', owner, mount), browsers.prepareClaude('one', owner, mount)])
  expect(mount).toHaveBeenCalledTimes(1)
  await expect(browsers.prepareClaude('one', new AbortController().signal, mount)).rejects.toThrow()
  const second = new AbortController().signal
  await browsers.prepareClaude('two', second, mount)
  for (const [id, signal] of [['one', owner], ['two', second]] as const) {
    browsers.submitted(id, signal, 'first')
    expect(browsers.active(id)).toBeUndefined()
    browsers.onClaudeInput(id, signal, ['other'])
    expect(browsers.active(id)).toBeUndefined()
    browsers.onClaudeInput(id, signal, ['first'])
    const turn = browsers.active(id)!
    await turn.execute({ action: 'open', url: 'https://example.test/' })
    await turn.execute({ action: 'screenshot', tabId: 'page' })
    expect(browsers.replay(id, turn.owner.runId, 'page').at(-1)?.image).toBe('YWJj')
  }
  const runId = browsers.active('one')!.owner.runId
  browsers.forget('one')
  expect(browsers.replay('one', runId, 'page')).toEqual([])
  expect(browsers.snapshot('one')).toEqual([])
  expect(browsers.active('one')).toBeUndefined()
  expect(browsers.snapshot('two')).toHaveLength(1)
  controller.abort()
  expect(browsers.active('two')).toBeDefined()
})

test('rolls back registration if consent is revoked during the CLI acknowledgment', async () => {
  await enable()
  const owner = new AbortController().signal
  const mounts: boolean[] = []
  await browsers.prepareClaude('session', owner, async spec => {
    mounts.push(Boolean(spec))
    if (spec) await browsers.configure({ enabled: false, driver: 'builtin', revision: 1 })
  })
  expect(mounts).toEqual([true, false])
  await browsers.configure({ enabled: true, driver: 'builtin', confirmed: true, revision: 2 })
  browsers.submitted('session', owner, 'late')
  browsers.onClaudeInput('session', owner, ['late'])
  expect(browsers.active('session')).toBeUndefined()
})

test('a failed mount releases the bridge and a subsequent attempt opens exactly one new bridge', async () => {
  await enable()
  const owner = new AbortController().signal
  await expect(browsers.prepareClaude('session', owner, async () => { throw new Error('rejected') })).rejects.toThrow('rejected')
  const mount = mock(async () => {})
  await browsers.prepareClaude('session', owner, mount)
  expect(mount).toHaveBeenCalledTimes(1)
})

test('future settings prevent writing and browser control while ordinary input stays available', async () => {
  const future = { schemaVersion: 27, enabled: true, driver: 'builtin', extra: { retain: true } }
  await settings.updateSettings(current => ({ settings: { ...current, browserUse: future }, result: null }))
  await expect(browsers.status()).rejects.toThrow('Unsupported browser settings')
  await expect(enable()).rejects.toThrow('Unsupported browser settings')
  const mount = mock(async () => {})
  await browsers.prepareClaude('session', new AbortController().signal, mount)
  expect(mount).not.toHaveBeenCalled()
  expect((await settings.readSettings()).browserUse).toEqual(future)
})
