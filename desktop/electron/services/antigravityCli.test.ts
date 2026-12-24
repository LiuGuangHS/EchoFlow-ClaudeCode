// @vitest-environment node
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElectronHost } from '../../src/lib/desktopHost/electronHost'
import type { AntigravityRequest } from '../../src/lib/desktopHost/types'
import { ELECTRON_IPC_CHANNELS, type ElectronIpcChannel } from '../ipc/channels'
import { AntigravityCli, antigravityManifestUrl } from './antigravityCli'
import { legacyEnvName } from '../../../src/shared/brandCompatibility'

// A standalone fixture exercises the CLI pipes and the ACP handshake without a browser or an account.
const executable = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const file = name => path.join(__dirname, name)
const record = method => fs.appendFileSync(file('calls'), method + '\n')
const state = () => JSON.parse(fs.readFileSync(file('state'), 'utf8'))
const save = patch => fs.writeFileSync(file('state'), JSON.stringify({ ...state(), ...patch }))
const args = process.argv.slice(2).join(' ')
record(args)
if (state().inspectEnv && args.startsWith('acp')) {
  fs.writeFileSync(file('env'), JSON.stringify({
    http: process.env.HTTP_PROXY, https: process.env.HTTPS_PROXY, bypass: process.env.NO_PROXY,
    compact: process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE, adc: process.env.AGY_ADC_AUTH,
    leaked: process.env.GOOGLE_API_KEY || process.env.ECHOFLOW_SYSTEM_PROXY_URL || process.env['${legacyEnvName('SYSTEM_PROXY_URL')}'],
  }))
}
if (process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN || process.env.ANTHROPIC_API_KEY || process.env.DISPLAY) process.exit(8)
if (args === '--version') {
  if (state().stallVersion) setInterval(() => {}, 1000)
  console.log(state().version)
} else if (args === 'update') {
  if (state().replaceBinary) fs.copyFileSync(file('replacement'), __filename)
  if (state().failUpdate) { console.error('fixture secret'); process.exit(3) }
  save({ version: state().next })
} else if (args === 'acp --login') {
  const auth = new URL('/o/oauth2/auth', state().badOrigin ? 'https://wrong.example' : 'https://accounts.google.com')
  auth.searchParams.set('redirect_uri', 'https://antigravity.google/oauth-callback')
  auth.searchParams.set('response_type', 'code')
  auth.searchParams.set('state', 'fixture-state')
  if (state().stderrLogin) console.error('Login\n  \x1b[34m' + auth.href + '\x1b[0m')
  else console.log('Login\n  ' + auth.href)
  if (state().badOrigin) process.exit(1)
  require('node:readline').createInterface({ input: process.stdin }).on('line', code => {
    record('submitted')
    if (code !== (state().expectedCode || '4/fixture')) process.exit(2)
    save({ email: 'next@example.test', failInspect: state().failAfterLogin })
    if (state().loseLoginReply) process.exit(3)
    process.exit(0)
  })
} else if (args === 'acp --stdio' && state().perSessionOnly) {
  console.error('Error: unknown flag: --stdio')
  process.exit(2)
} else if (args === 'acp --stdio' || args === 'acp --process-per-session') {
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line)
    record(method)
    const reply = result => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    if (method === 'initialize') {
      if (state().failInspect) process.exit(9)
      if (state().stall) return
      const auth = state().noLogout ? {} : { logout: {} }
      const agentInfo = state().catalog && { name: 'Antigravity', version: state().version }
      reply({ protocolVersion: 1, agentInfo, agentCapabilities: { auth, sessionCapabilities: { close: {} } } })
    } else if (method === 'session/new') {
      if (params.cwd !== process.cwd() || params.mcpServers.length) process.exit(4)
      if (state().textChallenge) {
        const stream = state().textChallenge === 'stderr' ? process.stderr : process.stdout
        stream.write('  \x1b[33mOpen the following link to auth')
        setTimeout(() => stream.write('enticate the ACP server:\x1b[0m https://fixture.invalid/private\n'), 10)
        return
      }
      if (!state().email) return console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'private details' } }))
      const catalog = state().catalog ? {
        configOptions: [
          { id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'm1',
            options: [{ value: 'm1', name: 'Model 1' }, { value: 'm2', name: 'Model 2' }] },
          { id: 'thinking', name: 'Thinking', type: 'select', category: 'thought_level', currentValue: 'high',
            options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
        ],
      } : {}
      const account = state().opaque ? undefined : { id: state().id, email: state().email, secret: 'fixture secret' }
      const tier = state().catalog ? { id: 'pro', name: 'Pro', token: 'fixture secret' } : undefined
      if (state().rootAccount) reply({ sessionId: 'test', ...catalog, account, tier })
      else reply({ sessionId: 'test', ...catalog, _meta: { antigravity: { account, tier } } })
    } else if (method === 'logout') {
      save({ email: null })
      if (state().loseReply) {
        console.error('Error: unknown flag: --stdio')
        process.exit(2)
      }
      reply({})
    } else if (method === 'session/close') reply({})
    else process.exit(5)
  })
} else process.exit(6)
`

// The fixture is a POSIX executable. Windows command and path selection use injected discovery deps.
describe.skipIf(process.platform === 'win32')('Antigravity CLI lifecycle', () => {
  let root: string
  let cli: AntigravityCli
  const openExternal = vi.fn(async (_url: string) => {})
  const fetchManifest = vi.fn(async (_url: string) => Response.json({ version: '1.5.20' }))
  const seed = (patch = {}) => writeFileSync(join(root, 'state'), JSON.stringify({ version: '1.5.9', next: '1.5.20', ...patch }))
  const calls = () => readFileSync(join(root, 'calls'), 'utf8').trim().split('\n')
  async function waitForCall(method: string, count = 1) {
    const matching = () => calls().filter(item => item === method)
    for (let i = 0; i < 100 && matching().length < count; i++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(matching()).toHaveLength(count)
  }
  const create = (timeoutMs?: number, options: Partial<ConstructorParameters<typeof AntigravityCli>[0]> = {}) => new AntigravityCli({
    openExternal, fetchManifest, appVersion: '0.9.0', timeoutMs,
    resolveExecutable: () => join(root, 'agy'),
    env: { PATH: process.env.PATH, HOME: root, DISPLAY: ':0', ANTHROPIC_API_KEY: 'fake', ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN: 'fake' },
    ...options,
  })

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ef-test-agy-'))
    writeFileSync(join(root, 'agy'), executable, { mode: 0o700 })
    writeFileSync(join(root, 'calls'), '')
    seed()
    cli = create()
  })
  afterEach(() => {
    cli.dispose()
    vi.clearAllMocks()
    rmSync(root, { recursive: true, force: true })
  })

  it('selects the official manifest for the target and refuses an unsupported platform', () => {
    expect(antigravityManifestUrl('linux', 'arm64', true)).toMatch(/\/linux_arm64_musl\.json$/)
    expect(antigravityManifestUrl('win32', 'x64', false)).toMatch(/\/windows_amd64\.json$/)
    expect(antigravityManifestUrl('darwin', 'arm64', false)).toMatch(/\/darwin_arm64\.json$/)
    expect(antigravityManifestUrl('freebsd', 'x64', false)).toBeNull()
    expect(antigravityManifestUrl('linux', 'ia32', false)).toBeNull()
  })

  it('refreshes the non-secret ACP catalog and invalidates the connection epoch on identity changes', async () => {
    const changed = vi.fn()
    cli = create(undefined, { onIdentityChange: changed })
    seed({ email: 'a@example.test', id: 'a', catalog: true })
    const first = await cli.run({ action: 'inspect' })
    expect(first).toMatchObject({
      state: 'signed-in', account: 'a@example.test', version: '1.5.9', tierName: 'Pro', currentModelId: 'm1',
      models: [{ id: 'm1', name: 'Model 1' }, { id: 'm2', name: 'Model 2' }],
    })
    expect(JSON.stringify(first)).not.toContain('fixture secret')
    expect(changed).not.toHaveBeenCalled()
    seed({ email: 'Alias@example.test', id: 'a' })
    await cli.run({ action: 'inspect' })
    expect(changed).not.toHaveBeenCalled()
    seed({ email: 'b@example.test', id: 'b' })
    expect(await cli.run({ action: 'inspect' })).toMatchObject({ account: 'b@example.test' })
    expect(changed).toHaveBeenCalledTimes(1)
    const epoch = cli.authEpoch
    await cli.run({ action: 'logout' })
    expect(cli.authEpoch).toBeGreaterThan(epoch)
    await cli.run({ action: 'login', attemptId: 'new' })
    await cli.run({ action: 'submit', attemptId: 'new', code: '4/fixture' })
    expect(changed).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(changed.mock.calls)).not.toContain('@example.test')
    seed({ email: 'hidden@example.test', opaque: true })
    await cli.run({ action: 'inspect' })
    const opaqueEpoch = cli.authEpoch
    await cli.run({ action: 'inspect' })
    expect(cli.authEpoch).toBeGreaterThan(opaqueEpoch)
    expect(calls()).not.toContain('session/prompt')
  })

  it('rechecks the displayed account before logout and leaves a replacement account signed in', async () => {
    seed({ email: 'original@example.test' })
    await cli.run({ action: 'inspect' })
    seed({ email: 'replacement@example.test' })
    expect(await cli.run({ action: 'logout' })).toMatchObject({ state: 'signed-in', account: 'replacement@example.test' })
    expect(calls()).not.toContain('logout')
    expect(await cli.run({ action: 'logout' })).toEqual({ state: 'signed-out' })
  })

  it('does not log out an externally signed-in account on a stale second logout', async () => {
    seed({ email: 'first@example.test' })
    await cli.run({ action: 'inspect' })
    expect(await cli.run({ action: 'logout' })).toEqual({ state: 'signed-out' })
    seed({ email: 'replacement@example.test' })
    expect(await cli.run({ action: 'logout' })).toMatchObject({ state: 'signed-in', account: 'replacement@example.test' })
    expect(calls().filter(call => call === 'logout')).toHaveLength(1)
  })

  it('retires an old connection if a CLI disappears and returns at the same location', async () => {
    let path: string | null = join(root, 'agy')
    const changed = vi.fn()
    cli = create(undefined, { resolveExecutable: () => path, onIdentityChange: changed })
    seed({ email: 'first@example.test', perSessionOnly: true })
    await cli.run({ action: 'inspect' })
    path = null
    expect(await cli.run({ action: 'inspect' })).toMatchObject({ reason: 'missing' })
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ reason: 'installation', epoch: 1 }))
    path = join(root, 'agy')
    seed({ email: 'replacement@example.test' })
    expect(await cli.run({ action: 'logout' })).toMatchObject({ reason: 'authFailed' })
    expect(calls()).not.toContain('logout')
    expect(await cli.run({ action: 'inspect' })).toMatchObject({ account: 'replacement@example.test' })
    expect(calls().filter(call => call === 'acp --stdio')).toHaveLength(2)
    expect(cli.authEpoch).toBe(2)
  })

  it('invalidates the former account on an interrupted code exchange without submitting twice', async () => {
    seed({ email: 'old@example.test', loseLoginReply: true })
    await cli.run({ action: 'inspect' })
    await cli.run({ action: 'login', attemptId: 'swap' })
    const submit = { action: 'submit', attemptId: 'swap', code: '4/fixture' } as const
    expect(await cli.run(submit)).toMatchObject({ reason: 'authFailed' })
    expect(cli.authEpoch).toBe(1)
    expect(await cli.run(submit)).toMatchObject({ reason: 'expired' })
    expect(calls().filter(call => call === 'submitted')).toHaveLength(1)
    expect(await cli.run({ action: 'inspect' })).toMatchObject({ account: 'next@example.test' })
  })

  it('retires the old installation if the updater rewrites it and then reports failure', async () => {
    seed({ email: 'old@example.test', replaceBinary: true, failUpdate: true })
    writeFileSync(join(root, 'replacement'), executable + '\n// replaced\n')
    await cli.run({ action: 'inspect' })
    await cli.run({ action: 'check' })
    expect(await cli.run({ action: 'update' })).toEqual({ state: 'error', reason: 'updateFailed' })
    expect(cli.authEpoch).toBe(1)
    expect(await cli.run({ action: 'update' })).toMatchObject({ reason: 'checkFailed' })
    expect(calls().filter(call => call === 'update')).toHaveLength(1)
  })

  it('uses process-per-session only on an explicit pre-handshake stdio flag rejection', async () => {
    seed({ email: 'acp@example.test', perSessionOnly: true })
    expect(await cli.run({ action: 'inspect' })).toMatchObject({ state: 'signed-in', account: 'acp@example.test' })
    expect(calls().slice(0, 3)).toEqual(['acp --stdio', 'acp --process-per-session', 'initialize'])
    expect(await cli.run({ action: 'logout' })).toEqual({ state: 'signed-out' })
    expect(calls().filter(call => call === 'acp --stdio')).toHaveLength(1)
    expect(calls().filter(call => call === 'logout')).toHaveLength(1)
  })

  it('publishes native installation and identity snapshots without exposing the account or spawning on a rescan', async () => {
    const changed = vi.fn()
    const link = join(root, 'current-agy')
    const binary = join(root, 'agy')
    cli = create(undefined, { resolveExecutable: () => link, onIdentityChange: changed })
    expect(cli.refreshRuntime()).toEqual({ epoch: 0, executablePath: null, accountState: 'unknown', acpFlag: '--stdio' })
    symlinkSync(binary, link)
    const initial = cli.refreshRuntime()
    expect(initial).toEqual({ epoch: 1, executablePath: realpathSync(binary), accountState: 'unknown', acpFlag: '--stdio' })
    expect(changed.mock.calls).toEqual([[{ ...initial, reason: 'installation' }]])
    expect(readFileSync(join(root, 'calls'), 'utf8')).toBe('')

    seed({ email: 'one@example.test', id: 'opaque-user', perSessionOnly: true, catalog: true })
    const renderer = await cli.run({ action: 'inspect' })
    expect(renderer).toMatchObject({ state: 'signed-in', account: 'one@example.test' })
    expect(renderer).not.toHaveProperty('accountFingerprint')
    expect(renderer).not.toHaveProperty('executablePath')
    const first = cli.refreshRuntime()
    expect(first).toEqual({
      ...initial, accountState: 'signed-in', acpFlag: '--process-per-session',
      accountFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    seed({ email: 'two@example.test', id: 'second-user' })
    await cli.run({ action: 'inspect' })
    const next = cli.refreshRuntime()
    expect(next.accountFingerprint).not.toBe(first.accountFingerprint)
    expect(next.epoch).toBe(2)
    expect(changed).toHaveBeenLastCalledWith({ ...next, reason: 'account' })
    await cli.run({ action: 'logout' })
    expect(cli.refreshRuntime()).toEqual({
      ...initial, epoch: 3, accountState: 'signed-out', acpFlag: '--process-per-session',
    })
    expect(JSON.stringify(changed.mock.calls)).not.toMatch(/example\.test|opaque-user|second-user|fixture secret/)

    const other = join(root, 'other-agy')
    copyFileSync(binary, other)
    rmSync(link)
    symlinkSync(other, link)
    expect(cli.refreshRuntime()).toEqual({ ...initial, epoch: 4, executablePath: realpathSync(other) })
    expect(cli.refreshRuntime().epoch).toBe(4)
    cli.dispose()
    expect(cli.refreshRuntime().executablePath).toBeNull()
  })

  it('never retries after a lost logout response even if stderr mentions an unknown flag', async () => {
    seed({ email: 'acp@example.test', loseReply: true })
    expect(await cli.run({ action: 'logout' })).toMatchObject({ reason: 'authFailed' })
    expect(calls().filter(call => call === 'logout')).toHaveLength(1)
    expect(calls()).not.toContain('acp --process-per-session')
    expect(cli.authEpoch).toBe(1)
    expect(await cli.run({ action: 'inspect' })).toEqual({ state: 'signed-out' })
  })

  it('passes the public catalog through the validated desktop host and keeps private account fields in the CLI', async () => {
    seed({ email: 'one@example.test', rootAccount: true, catalog: true })
    const host = createElectronHost({
      async invoke<T>(channel: ElectronIpcChannel, payload?: unknown) {
        expect(channel).toBe(ELECTRON_IPC_CHANNELS.runtimeAntigravity)
        return structuredClone(await cli.run(payload as AntigravityRequest)) as T
      },
      subscribe: vi.fn(),
    })
    const run = host.runtimeDiscovery.antigravity
    const first = await run({ action: 'inspect' })
    expect(first).toMatchObject({ account: 'one@example.test', tierName: 'Pro', currentModelId: 'm1' })
    expect(first).toMatchObject({ currentEffortLevel: 'high', supportedReasoningEfforts: ['low', 'high'] })
    expect(JSON.stringify(first)).not.toContain('fixture secret')
    await run({ action: 'login', attemptId: 'switch' })
    expect(await run({ action: 'submit', attemptId: 'switch', code: '4/fixture' })).toMatchObject({
      state: 'signed-in', account: 'next@example.test', version: '1.5.9',
    })
    expect(calls()).not.toContain('logout')
    expect(await run({ action: 'logout' })).toEqual({ state: 'signed-out' })
    expect(calls()).not.toContain('session/prompt')
  })

  it('invalidates the old identity when the CLI accepts a code but the verifying ACP session fails', async () => {
    const changed = vi.fn()
    cli = create(undefined, { onIdentityChange: changed })
    seed({ email: 'old@example.test', failAfterLogin: true })
    await cli.run({ action: 'inspect' })
    await cli.run({ action: 'login', attemptId: 'switch' })
    const submission = { action: 'submit', attemptId: 'switch', code: '4/fixture' } as const
    expect(await cli.run(submission)).toMatchObject({ reason: 'authFailed' })
    expect(changed).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ epoch: 1, reason: 'login' }))
    expect(await cli.run(submission)).toMatchObject({ reason: 'expired' })
    expect(calls().filter(call => call === 'submitted')).toHaveLength(1)
  })

  it('preserves the completed logout if a subscriber throws and prevents a repeated logout', async () => {
    cli = create(undefined, { onIdentityChange() { throw new Error('unavailable') } })
    seed({ email: 'one@example.test' })
    await cli.run({ action: 'inspect' })
    expect(await cli.run({ action: 'logout' })).toEqual({ state: 'signed-out' })
    expect(await cli.run({ action: 'inspect' })).toEqual({ state: 'signed-out' })
    expect(calls().filter(call => call === 'logout')).toHaveLength(1)
    expect(cli.authEpoch).toBe(1)
  })

  it('keeps the signed-out state after an asynchronous runtime notification rejects', async () => {
    const onIdentityChange = vi.fn(async () => { throw new Error('IPC closed') })
    cli = create(undefined, { onIdentityChange })
    seed({ email: 'signed-in@example.test' })
    await cli.run({ action: 'inspect' })
    expect(await cli.run({ action: 'logout' })).toEqual({ state: 'signed-out' })
    expect(onIdentityChange).toHaveBeenCalledWith(expect.objectContaining({ reason: 'logout', accountState: 'signed-out' }))
    expect(await cli.run({ action: 'inspect' })).toEqual({ state: 'signed-out' })
    expect(calls().filter(call => call === 'logout')).toHaveLength(1)
  })

  it('discards an inspection when discovery changes installation before the ACP result arrives', async () => {
    seed({ email: 'old@example.test' })
    let path = join(root, 'agy')
    copyFileSync(path, join(root, 'other'))
    cli = create(undefined, { resolveExecutable: () => path })
    const stale = cli.run({ action: 'inspect' })
    path = join(root, 'other')
    expect(await stale).toEqual({ state: 'cancelled' })
    seed({ email: 'new@example.test' })
    expect(await cli.run({ action: 'inspect' })).toMatchObject({ account: 'new@example.test' })
  })

  it('binds update permission and pending login to the inspected installation', async () => {
    let path = join(root, 'agy')
    const other = join(root, 'agy-other')
    copyFileSync(path, other)
    cli = create(undefined, { resolveExecutable: () => path })
    await cli.run({ action: 'check' })
    await cli.run({ action: 'login', attemptId: 'pinned' })
    path = other
    expect(await cli.run({ action: 'submit', attemptId: 'pinned', code: '4/fixture' })).toMatchObject({ reason: 'expired' })
    expect(calls()).not.toContain('submitted')
    expect(await cli.run({ action: 'update' })).toMatchObject({ reason: 'checkFailed' })
    expect(calls()).not.toContain('update')
  })

  it('accepts a colored stderr login prompt, rejects malformed escapes, and preserves a raw encoded code', async () => {
    const attemptId = 'stderr'
    seed({ stderrLogin: true, expectedCode: '4%2Ffixture==' })
    cli = create(650)
    expect(await cli.run({ action: 'login', attemptId })).toMatchObject({ state: 'awaiting-code' })
    for (const code of ['4%0Aabc', 'bad%zz', 'bad%00',
      'https://antigravity.google/oauth-callback?state=fixture-state&code=a&code=b',
      'https://antigravity.google/oauth-callback?state=fixture-state&code=bad%zz']) {
      expect(await cli.run({ action: 'submit', attemptId, code })).toMatchObject({ reason: 'invalidCode' })
    }
    expect(await cli.run({ action: 'submit', attemptId, code: '4%2Ffixture==' })).toMatchObject({ state: 'signed-in' })
    expect(calls().filter(item => item === 'submitted')).toHaveLength(1)
  })

  it('cancels a slow browser launch promptly and prevents late completion from owning another login', async () => {
    let finish!: () => void
    const opened = new Promise<void>(resolve => {
      openExternal.mockImplementationOnce(() => new Promise<void>(done => {
        finish = done
        resolve()
      }))
    })
    const old = cli.run({ action: 'login', attemptId: 'slow' })
    await opened
    expect(openExternal).toHaveBeenCalledTimes(1)
    try {
      const latest = await cli.run({ action: 'login', attemptId: 'latest' })
      expect(latest.state).toBe('awaiting-code')
      expect(await Promise.race([old, new Promise(resolve => setTimeout(resolve, 400, 'hung'))])).toEqual({ state: 'cancelled' })
      expect(await cli.run({ action: 'submit', attemptId: 'latest', code: '4/fixture' })).toMatchObject({ state: 'signed-in' })
    } finally {
      finish()
    }
  })

  it('retries Windows cleanup contention without turning a completed account check into failure', async () => {
    const paths: string[] = []
    const removeDir = vi.fn(async (directory: string) => {
      paths.push(directory)
      if (paths.length < 3) throw Object.assign(new Error('locked'), { code: paths.length === 1 ? 'EBUSY' : 'EPERM' })
      await rm(directory, { recursive: true, force: true })
    })
    cli = create(undefined, { removeDir })
    seed({ email: 'fixture@example.test' })
    expect(await cli.run({ action: 'inspect' })).toMatchObject({ state: 'signed-in' })
    expect(removeDir).toHaveBeenCalledTimes(3)
    expect(new Set(paths).size).toBe(1)
    expect(existsSync(paths[0]!)).toBe(false)
  })

  it('checks the current installed version again, rejects malformed manifests and discards checks on shutdown', async () => {
    fetchManifest.mockResolvedValueOnce(Response.json({ version: '01.5.99' }))
    expect(await cli.run({ action: 'check' })).toMatchObject({ reason: 'checkFailed' })
    await cli.run({ action: 'check' })
    seed({ version: '1.5.20+build.5' })
    expect(await cli.run({ action: 'check' })).toEqual({ state: 'current', version: '1.5.20+build.5' })
    seed({ version: '1.5.20-rc.2+build.5' })
    expect(await cli.run({ action: 'check' })).toEqual({ state: 'available', version: '1.5.20' })
    expect(fetchManifest).toHaveBeenCalledTimes(2)
    cli.dispose()
    cli = create()
    let release!: (response: Response) => void
    const requested = new Promise<void>(resolve => {
      fetchManifest.mockImplementationOnce(() => new Promise(done => {
        release = done
        resolve()
      }))
    })
    const pending = cli.run({ action: 'check' })
    await requested
    expect(fetchManifest).toHaveBeenCalledTimes(3)
    cli.dispose()
    release(Response.json({ version: '1.7.0' }))
    expect(await pending).toEqual({ state: 'cancelled' })
  })

  it('uses system proxy bridge or a SOCKS-only environment with loopback exemptions and a minimal CLI environment', async () => {
    seed({ email: 'a@example.test', inspectEnv: true })
    for (const [source, expected] of [
      [{ ECHOFLOW_SYSTEM_PROXY_URL: 'http://127.0.0.1:41000', ALL_PROXY: 'http://obsolete.invalid' }, 'http://127.0.0.1:41000'],
      [{ all_proxy: 'socks5h://127.0.0.1:41001' }, 'socks5://127.0.0.1:41001'],
    ] as const) {
      cli = create(undefined, { env: {
        ...source, HOME: root, PATH: process.env.PATH, no_proxy: 'internal.test',
        AGY_ADC_AUTH: '1', AGY_CLI_AUTO_COMPACT_OVERRIDE: '80%', GOOGLE_API_KEY: 'excluded',
      } })
      expect(await cli.run({ action: 'inspect' })).toMatchObject({ state: 'signed-in' })
      const env = JSON.parse(readFileSync(join(root, 'env'), 'utf8'))
      expect(env).toMatchObject({ http: expected, https: expected, compact: '80%', adc: '1' })
      expect(env.bypass.split(',')).toEqual(expect.arrayContaining(['localhost', '127.0.0.1', '::1', 'internal.test']))
      expect(env).not.toHaveProperty('leaked')
      cli.dispose()
    }
  })

  it('uses the CLI to sign in, recheck the account and sign out without sending a prompt', async () => {
    expect(await cli.run({ action: 'inspect' })).toEqual({ state: 'signed-out' })
    const attemptId = 'try-1'
    expect(await cli.run({ action: 'login', attemptId })).toMatchObject({ state: 'awaiting-code' })
    expect(openExternal).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/accounts\.google\.com\//))
    const callback = 'https://antigravity.google/oauth-callback?code=4%2Ffixture&state='
    expect(await cli.run({ action: 'submit', attemptId, code: callback + 'wrong' })).toMatchObject({ reason: 'invalidCode' })
    const submit = { action: 'submit', attemptId, code: callback + 'fixture-state' } as const
    const submitted = cli.run(submit)
    expect(await cli.run(submit)).toMatchObject({ reason: 'busy' })
    expect(await submitted).toEqual({ state: 'signed-in', canLogout: true, account: 'next@example.test' })
    expect(await cli.run(submit)).toMatchObject({ reason: 'expired' })
    expect(await cli.run({ action: 'logout' })).toEqual({ state: 'signed-out' })
    expect(await cli.run({ action: 'inspect' })).toEqual({ state: 'signed-out' })
    expect(calls().filter(item => item === 'submitted')).toHaveLength(1)
    expect(calls()).toContain('session/close')
    expect(calls()).not.toContain('session/prompt')
  })

  it('binds cancellation to its own login and rejects an untrusted browser destination', async () => {
    seed({ badOrigin: true })
    expect(await cli.run({ action: 'login', attemptId: 'bad' })).toMatchObject({ reason: 'authFailed' })
    expect(openExternal).not.toHaveBeenCalled()
    seed()
    await cli.run({ action: 'login', attemptId: 'first' })
    await cli.run({ action: 'login', attemptId: 'second' })
    await cli.run({ action: 'cancel', attemptId: 'first' })
    expect(await cli.run({ action: 'submit', attemptId: 'second', code: '4/fixture' })).toMatchObject({ state: 'signed-in' })
    await cli.run({ action: 'login', attemptId: 'third' })
    await cli.run({ action: 'cancel', attemptId: 'third' })
    expect(await cli.run({ action: 'submit', attemptId: 'third', code: '4/fixture' })).toMatchObject({ reason: 'expired' })
  })

  it('requires advertised logout support and discards a superseded account probe', async () => {
    seed({ noLogout: true })
    expect(await cli.run({ action: 'logout' })).toMatchObject({ reason: 'unsupported' })
    expect(calls()).not.toContain('logout')
    seed({ stall: true, email: 'old@example.test' })
    const stale = cli.run({ action: 'inspect' })
    await waitForCall('initialize', 2)
    seed({ email: 'new@example.test' })
    const logout = cli.run({ action: 'logout' })
    expect(await stale).toEqual({ state: 'cancelled' })
    expect(await logout).toEqual({ state: 'signed-out' })
  })

  it('releases a stalled probe and accepts a subsequent check', async () => {
    cli = create(350)
    seed({ stall: true })
    expect(await cli.run({ action: 'inspect' })).toMatchObject({ reason: 'timeout' })
    seed()
    expect(await cli.run({ action: 'inspect' })).toEqual({ state: 'signed-out' })
  })

  it.each(['stdout', 'stderr'])('recognizes a split textual ACP login challenge on %s without opening its link', async textChallenge => {
    cli = create(600)
    seed({ email: 'old@example.test' })
    await cli.run({ action: 'inspect' })
    seed({ textChallenge })
    expect(await cli.run({ action: 'inspect' })).toEqual({ state: 'signed-out' })
    expect(cli.refreshRuntime()).toMatchObject({ accountState: 'signed-out', epoch: 1 })
    expect(openExternal).not.toHaveBeenCalled()
    expect(calls()).not.toContain('acp --login')
    expect(calls()).not.toContain('session/prompt')
  })

  it('terminates a stuck version probe on shutdown without starting the manifest fetch', async () => {
    seed({ stallVersion: true })
    const result = cli.run({ action: 'check' })
    await waitForCall('--version')
    cli.dispose()
    const first = await Promise.race([result, new Promise(resolve => setTimeout(resolve, 500, 'hung'))])
    await result
    expect(first).toEqual({ state: 'cancelled' })
    expect(fetchManifest).not.toHaveBeenCalled()
  }, 7000)

  it('checks the release once, rereads the installed CLI, and verifies the update', async () => {
    expect(await cli.run({ action: 'check' })).toEqual({ state: 'available', version: '1.5.20' })
    expect(fetchManifest.mock.calls[0]?.[0]).toMatch(/\/manifests\/(linux|darwin)_(amd64|arm64)(_musl)?\.json$/)
    seed({ next: '1.5.9' })
    expect(await cli.run({ action: 'update' })).toMatchObject({ reason: 'updateFailed' })
    seed({ failUpdate: true })
    expect(await cli.run({ action: 'update' })).toEqual({ state: 'error', reason: 'updateFailed' })
    seed()
    expect(await cli.run({ action: 'update' })).toEqual({ state: 'updated', version: '1.5.20' })
    expect(await cli.run({ action: 'check' })).toEqual({ state: 'current', version: '1.5.20' })
    expect(await cli.run({ action: 'update' })).toEqual({ state: 'current', version: '1.5.20' })
    expect(calls().filter(item => item === 'update')).toHaveLength(3)
    expect(fetchManifest).toHaveBeenCalledTimes(1)
  })

  it('only updates after a valid manifest and serializes concurrent mutations', async () => {
    fetchManifest.mockResolvedValueOnce(Response.json({ version: 'invalid' }))
    expect(await cli.run({ action: 'check' })).toMatchObject({ reason: 'checkFailed' })
    expect(await cli.run({ action: 'update' })).toMatchObject({ reason: 'checkFailed' })
    await cli.run({ action: 'check' })
    const result = cli.run({ action: 'update' })
    expect(await cli.run({ action: 'update' })).toMatchObject({ reason: 'busy' })
    expect(await cli.run({ action: 'logout' })).toMatchObject({ reason: 'busy' })
    expect(await result).toMatchObject({ state: 'updated' })
    expect(calls().filter(item => item === 'update')).toHaveLength(1)
  })

  it('handles missing installations and cancels before the login URL is ready', async () => {
    const missing = new AntigravityCli({ openExternal, fetchManifest, appVersion: '0.9.0', resolveExecutable: () => null })
    expect(await missing.run({ action: 'inspect' })).toMatchObject({ reason: 'missing' })
    const started = cli.run({ action: 'login', attemptId: 'pending' })
    await cli.run({ action: 'cancel', attemptId: 'pending' })
    expect(await started).toEqual({ state: 'cancelled' })
    expect(openExternal).not.toHaveBeenCalled()
  })
})
