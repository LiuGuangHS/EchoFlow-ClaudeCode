// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AntigravityCli } from './antigravityCli'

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
if (process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN || process.env.ANTHROPIC_API_KEY || process.env.DISPLAY) process.exit(8)
if (args === '--version') {
  console.log(state().version)
} else if (args === 'update') {
  if (state().failUpdate) { console.error('fixture secret'); process.exit(3) }
  save({ version: state().next })
} else if (args === 'acp --login') {
  const auth = new URL('/o/oauth2/auth', state().badOrigin ? 'https://wrong.example' : 'https://accounts.google.com')
  auth.searchParams.set('redirect_uri', 'https://antigravity.google/oauth-callback')
  auth.searchParams.set('response_type', 'code')
  auth.searchParams.set('state', 'fixture-state')
  console.log('Login\n  ' + auth.href)
  if (state().badOrigin) process.exit(1)
  require('node:readline').createInterface({ input: process.stdin }).on('line', code => {
    record('submitted')
    if (code !== '4/fixture') process.exit(2)
    save({ email: 'next@example.test' })
    process.exit(0)
  })
} else if (args === 'acp --stdio') {
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line)
    record(method)
    const reply = result => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    if (method === 'initialize') {
      if (state().stall) return
      const auth = state().noLogout ? {} : { logout: {} }
      reply({ protocolVersion: 1, agentCapabilities: { auth, sessionCapabilities: { close: {} } } })
    } else if (method === 'session/new') {
      if (params.cwd !== process.cwd() || params.mcpServers.length) process.exit(4)
      if (!state().email) return console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'private details' } }))
      reply({ sessionId: 'test', _meta: { antigravity: { account: { email: state().email, secret: 'fixture secret' } } } })
    } else if (method === 'logout') {
      save({ email: null })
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
  const create = (timeoutMs?: number) => new AntigravityCli({
    openExternal, fetchManifest, appVersion: '0.9.0', timeoutMs,
    resolveExecutable: () => join(root, 'agy'),
    env: { PATH: process.env.PATH, HOME: root, DISPLAY: ':0', ANTHROPIC_API_KEY: 'fake', ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN: 'fake' },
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
    for (let i = 0; i < 100 && calls().filter(item => item === 'initialize').length < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(calls().filter(item => item === 'initialize')).toHaveLength(2)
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
