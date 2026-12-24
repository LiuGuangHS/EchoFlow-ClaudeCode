import { afterEach, expect, mock, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { remoteHostDiagnostics } from './remoteHostDiagnostics.js'
import { inspectRemoteWorkspace } from './remoteHostWorkspace.js'
import { createRemoteLogin } from './remoteHostLogin.js'
import { applyRemoteSync, portableProvider } from './remoteHostSync.js'
import type { SavedProvider } from '../types/provider.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const temporary = () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-fixture-'))
  roots.push(dir)
  return dir
}

test('diagnoses headless Linux separately from missing browser, missing CJK glyphs and unprobeable fonts', async () => {
  expect(await remoteHostDiagnostics({
    platform: 'linux', env: {}, browser: () => '/fixture/chromium', fonts: async () => 'available',
  })).toEqual({ headless: true, systemBrowser: true, chineseFonts: 'available' })
  expect(await remoteHostDiagnostics({
    platform: 'linux', env: { WAYLAND_DISPLAY: ':1' }, browser: () => undefined, fonts: async () => 'missing',
  })).toEqual({ headless: false, systemBrowser: false, chineseFonts: 'missing' })
  expect(await remoteHostDiagnostics({
    platform: 'darwin', env: {}, browser: () => undefined, fonts: async () => { throw new Error('unexpected probe') },
  })).toEqual({ headless: false, systemBrowser: false, chineseFonts: 'unknown' })
})

test('projects only the product binding and the actual repository status of each remote work directory', async () => {
  const dir = temporary()
  execFileSync('git', ['init', '-q'], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' } })
  writeFileSync(join(dir, 'unsaved.txt'), 'fixture')
  const sessions = {
    listSessions: async () => ({ sessions: [
      { id: 'same', title: 'First', workDir: dir, workDirExists: true },
      { id: 'other', title: 'Second', workDir: dir, workDirExists: true },
      { id: 'old', title: 'Missing', workDir: dir + '-old', workDirExists: false },
    ] }),
    getSessionLaunchInfo: async () => ({
      executionBinding: { engineId: 'antigravity', installationId: 'secret-install-id', modelId: 'fixture', accountFingerprint: 'secret-account' },
    }),
  }
  const result = await inspectRemoteWorkspace(sessions as never, new AbortController().signal)
  expect(result.items).toHaveLength(1)
  expect(result.items[0]).toMatchObject({ sessionId: 'same', directory: dir, engine: 'antigravity', model: 'fixture', changedFiles: 1, headSha: null })
  expect(result.items[0]?.branch).toBeTruthy()
  expect(JSON.stringify(result)).not.toContain('secret-')
  await expect(inspectRemoteWorkspace(sessions as never, AbortSignal.abort())).rejects.toThrow()
})

test('a sign-in belongs to the granting device, is consumed once and is cancelled on revocation', async () => {
  const cancel = mock(async () => {})
  const exchange = mock(async () => {})
  const login = createRemoteLogin(async () => ({ authorizeUrl: 'https://auth.x.ai/oauth2/authorize', cancel, exchange }))
  const grant = new AbortController()
  const execute = (path: string, input: unknown, device = 'first') =>
    login('/login/' + path, input, device, grant.signal, new AbortController().signal)
  const request = { provider: 'grok', port: 12345 }
  const { state } = await execute('start', request) as { state: string }
  const callback = { state, code: 'fixture-only' }
  await expect(execute('complete', callback, 'second')).rejects.toThrow()
  await expect(execute('complete', { ...callback, token: 'foreign' })).rejects.toThrow()
  expect(exchange).not.toHaveBeenCalled()
  expect(await execute('complete', callback)).toEqual({ ok: true })
  await expect(execute('complete', callback)).rejects.toThrow()
  expect(exchange).toHaveBeenCalledTimes(1)
  await execute('start', request)
  grant.abort()
  expect(cancel).toHaveBeenCalledTimes(1)
})

test('prepares and cancels each account flow with the desktop loopback redirect and no token exchange', async () => {
  const home = temporary()
  const child = Bun.spawn([process.execPath, '--no-env-file', '--no-install', '--eval', `
    import assert from 'node:assert/strict'
    const calls = []
    let deepSeekRequest
    globalThis.fetch = async (address, init) => {
      const url = new URL(address)
      assert.equal(url.origin, 'https://platform.deepseek.com')
      calls.push(url.pathname)
      if (url.pathname.endsWith('/auth_init')) deepSeekRequest = JSON.parse(init.body)
      return Response.json({ code: 0, data: { biz_code: 0, biz_data: {
        authorize_url: url.origin + '/dsh/authorize?id=fixture', authorize_id: 'fixture', expires_in: 60,
      } } })
    }
    const { createRemoteLogin } = await import(${JSON.stringify(new URL('./remoteHostLogin.ts', import.meta.url).href)})
    const login = createRemoteLogin()
    const targets = {
      claude: ['https://claude.com/cai/oauth/authorize', 'http://localhost:12340/callback'],
      openai: ['https://auth.openai.com/oauth/authorize', 'http://localhost:1455/auth/callback'],
      grok: ['https://auth.x.ai/oauth2/authorize', 'http://127.0.0.1:12340/callback'],
      deepseek: ['https://platform.deepseek.com/dsh/authorize', 'http://127.0.0.1:12340/oauth/callback'],
    }
    for (const [provider, [authorization, redirect]] of Object.entries(targets)) {
      const signal = new AbortController().signal
      const run = (path, payload) => login('/login/' + path, payload, 'desktop-a', signal, signal)
      const payload = { provider, port: provider === 'openai' ? 1455 : 12340 }
      const reply = await run('start', payload)
      assert.deepEqual(Object.keys(reply).sort(), ['authorizeUrl', 'state'])
      const url = new URL(reply.authorizeUrl)
      assert.equal(url.origin + url.pathname, authorization)
      const parameters = provider === 'deepseek' ? deepSeekRequest : Object.fromEntries(url.searchParams)
      assert.equal(parameters.redirect_uri, redirect)
      assert.equal(parameters.state, reply.state)
      assert.equal(parameters.code_challenge_method, 'S256')
      assert.ok(parameters.code_challenge)
      assert.equal(parameters.code_verifier, undefined)
      await assert.rejects(run('start', payload))
      assert.deepEqual(await run('cancel', { state: reply.state }), { ok: true })
      await assert.rejects(run('complete', { state: reply.state, code: 'unused' }))
    }
    assert.deepEqual(calls, ['/auth-api/v0/dsh/auth_init', '/auth-api/v0/dsh/auth_cancel'])
  `], { cwd: home, env: createSandboxedTestEnvironment(home), stdout: 'ignore', stderr: 'pipe', timeout: 15_000 })
  const [exitCode, errors] = await Promise.all([child.exited, new Response(child.stderr).text()])
  expect(exitCode, errors).toBe(0)
}, 20_000)

test('projects portable API providers without transferring official accounts, proxy or local dependencies', () => {
  const provider: SavedProvider = {
    id: 'a', presetId: 'generic', name: 'A', apiFormat: 'anthropic', runtimeKind: 'anthropic_compatible', apiKey: 'fake-selected-key',
    baseUrl: 'https://models.example.test', models: { main: 'model', haiku: 'model', sonnet: 'model', opus: 'model' },
    notes: 'private', proxy: { mode: 'custom', url: 'http://localhost:9876' } as never,
  }
  const data = portableProvider(provider)
  expect(data?.apiKey).toBe('fake-selected-key')
  expect(JSON.stringify(data)).not.toMatch(/localhost|private/)
  expect(portableProvider({ ...provider, runtimeKind: 'grok_oauth' })).toBeUndefined()
  expect(portableProvider({ ...provider, credentialSource: { kind: 'echoflowsihub-app-oauth' } as never })).toBeUndefined()
  for (const baseUrl of ['http://localhost:9876', 'https://127.0.0.1', 'https://[::1]', 'https://user:pass@a.test', 'https://192.168.0.1']) {
    expect(portableProvider({ ...provider, baseUrl })).toBeUndefined()
  }
})

test('sync validates the destination grant, avoids global permission changes and preserves an existing skill', async () => {
  const dir = temporary()
  const old = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = dir
  try {
    const signal = new AbortController().signal
    const invalid = { kind: 'settings', name: 'Preferences', data: { permissionMode: 'bypassPermissions' } }
    expect(await applyRemoteSync(true, invalid, signal)).toEqual({ status: 'unsupported' })
    const skill = { kind: 'skill', name: 'fixture', data: '# Fixture' }
    expect(await applyRemoteSync(true, skill, signal)).toEqual({ status: 'unsupported' })
    expect(await applyRemoteSync(true, { ...skill, name: '../other' }, signal, signal)).toEqual({ status: 'unsupported' })
    const { getMarketSkillsDir } = await import('./market/marketService.js')
    expect(getMarketSkillsDir()).toBe(join(dir, 'skills'))
    mkdirSync(join(dir, 'skills', 'fixture'), { recursive: true })
    writeFileSync(join(dir, 'skills', 'fixture', 'SKILL.md'), 'original')
    expect(await applyRemoteSync(true, skill, signal, signal)).toEqual({ status: 'conflict' })
    expect(readFileSync(join(dir, 'skills', 'fixture', 'SKILL.md'), 'utf8')).toBe('original')
    const incoming = { ...skill, name: 'new' }
    expect(await applyRemoteSync(false, incoming, signal, signal)).toEqual({ status: 'ready' })
    const results = await Promise.all([applyRemoteSync(true, incoming, signal, signal), applyRemoteSync(true, incoming, signal, signal)])
    expect(results).toEqual([{ status: 'added' }, { status: 'conflict' }])
    expect(readFileSync(join(dir, 'skills', 'new', 'SKILL.md'), 'utf8')).toBe('# Fixture')
    const mcp = { kind: 'mcp', name: 'example', data: { type: 'http', url: 'https://mcp.example.test', headersHelper: 'hidden' } }
    expect(await applyRemoteSync(false, mcp, signal, signal)).toEqual({ status: 'unsupported' })
    for (const args of [['--api-key', 'fake'], ['--access-token=fake'], ['--env', 'PASSWORD=fixture'], ['https://service.test/?key=fake']]) {
      const data = { type: 'stdio', command: 'bun', args }
      expect(await applyRemoteSync(false, { ...mcp, data }, signal, signal)).toEqual({ status: 'unsupported' })
    }
    await expect(applyRemoteSync(true, incoming, AbortSignal.abort(), signal)).rejects.toThrow()
  } finally {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = old
  }
})

test('round-trips selected preferences, an inactive API provider and a registered MCP through isolated user stores', async () => {
  const home = temporary()
  const env = createSandboxedTestEnvironment(home)
  const child = Bun.spawn([process.execPath, '--no-env-file', '--no-install', '--eval', `
    import assert from 'node:assert/strict'
    import { mkdir, writeFile } from 'node:fs/promises'
    import { join } from 'node:path'
    globalThis.fetch = async () => { throw new Error('Offline fixture') }
    const { applyRemoteSync, exportRemoteSync } = await import(${JSON.stringify(new URL('./remoteHostSync.ts', import.meta.url).href)})
    const { ProviderService } = await import(${JSON.stringify(new URL('./providerService.ts', import.meta.url).href)})
    const { SettingsService } = await import(${JSON.stringify(new URL('./settingsService.ts', import.meta.url).href)})
    const signal = new AbortController().signal
    const provider = {
      presetId: 'generic', name: 'Fixture', apiFormat: 'anthropic', runtimeKind: 'anthropic_compatible',
      apiKey: 'fake-key', baseUrl: 'https://model.example.test',
      models: { main: 'model', haiku: 'model', sonnet: 'model', opus: 'model' },
    }
    const settings = { kind: 'settings', name: 'preferences', data: { language: 'zh', chatSendBehavior: 'modifierEnter' } }
    const api = { kind: 'provider', name: 'Fixture', data: provider }
    const mcp = { kind: 'mcp', name: 'fixture', data: { type: 'http', url: 'https://mcp.example.test/server' } }
    await mkdir(process.env.CLAUDE_CONFIG_DIR, { recursive: true })
    await writeFile(join(process.env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ extraFixture: 'preserved' }))
    for (const item of [settings, api, mcp]) {
      assert.equal((await applyRemoteSync(false, item, signal, signal)).status, 'ready', item.kind + ' preview')
      assert.equal((await applyRemoteSync(true, item, signal, signal)).status, 'added', item.kind + ' apply')
    }
    for (const item of [api, mcp]) {
      assert.equal((await applyRemoteSync(true, item, signal, signal)).status, 'conflict', item.kind + ' conflict')
    }
    const other = { ...api, data: { ...api.data, baseUrl: 'https://other.example.test' } }
    assert.equal((await applyRemoteSync(false, other, signal, signal)).status, 'conflict', 'same name on another endpoint')
    const stored = await new SettingsService().getUserSettings()
    assert.equal(stored.extraFixture, 'preserved')
    assert.equal(stored.language, 'zh')
    assert.equal((await new ProviderService().listProviders()).activeId, null)
    const items = await exportRemoteSync()
    assert.equal(items.find(item => item.kind === 'provider').data.apiKey, 'fake-key')
    assert.equal(items.find(item => item.kind === 'settings').data.chatSendBehavior, 'modifierEnter')
    assert.equal(items.find(item => item.kind === 'settings').data.extraFixture, undefined)
    assert.deepEqual(items.find(item => item.kind === 'mcp'), mcp)
  `], { cwd: home, env, stdout: 'ignore', stderr: 'pipe', timeout: 15_000 })
  const [exitCode, errors] = await Promise.all([child.exited, new Response(child.stderr).text()])
  expect(exitCode, errors).toBe(0)
}, 20_000)
