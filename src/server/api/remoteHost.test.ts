import { afterEach, expect, mock, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRemoteHostApi, isRemoteHostRoute } from './remoteHost.js'
import { remoteHostDiagnostics, remoteHostIdentity } from '../services/remoteHostDiagnostics.js'
import { REMOTE_HOST_HEADER, REMOTE_PROTOCOL_HEADER } from '../services/remoteHostProtocol.js'
import { deleteEnvWithLegacy, readLegacyProductEnv } from '../../shared/brandCompatibility.js'

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

function fixture() {
  const old = readLegacyProductEnv('LOCAL_ACCESS_TOKEN')
  process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN = 'fixture-local'
  const dir = mkdtempSync(join(tmpdir(), 'remote-host-'))
  const device = new AbortController()
  cleanups.push(() => {
    device.abort()
    rmSync(dir, { recursive: true, force: true })
    if (old === undefined) deleteEnvWithLegacy(process.env, 'LOCAL_ACCESS_TOKEN')
    else process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN = old
  })
  const identity = () => remoteHostIdentity(dir)
  const im = mock(async (_action: string, _signal: AbortSignal) => ({ running: ['wechat'] }))
  const handler = createRemoteHostApi({
    identity, im, diagnostics: () => remoteHostDiagnostics({ platform: 'linux', env: {}, browser: () => undefined, fonts: async () => 'missing' }),
  })
  const context = {
    remoteBrowser: true, remoteDeviceId: 'phone', remoteDeviceExpiresAt: Date.now() + 60000,
    remoteHostAccess: { signal: device.signal },
  }
  const call = (action = '', init: RequestInit = {}, access: Parameters<typeof handler>[2] = context) => {
    const url = new URL('https://fixture.test/api/remote-host' + action)
    return handler(new Request(url, { ...init, headers: {
      [REMOTE_PROTOCOL_HEADER]: '1', Authorization: 'Bearer native_' + 'x'.repeat(43), ...init.headers,
    } }), url, access)
  }
  const grant = (enabled: boolean, capability = 'im') => call('/grants', {
    method: 'PUT', headers: { Authorization: 'Bearer fixture-local' },
    body: JSON.stringify({ deviceId: 'phone', grant: capability, enabled }),
  }, {})
  return { dir, device, call, grant, context, identity, im }
}

test('negotiates stable identity, directory, version, headless prerequisites and refuses obsolete protocol', async () => {
  const { dir, call, identity } = fixture()
  expect((await call('', { headers: { [REMOTE_PROTOCOL_HEADER]: '0' } })).status).toBe(426)
  const result = await call()
  expect(result.status).toBe(200)
  expect(await result.json()).toMatchObject({
    protocol: 1, hostId: identity(), deviceId: 'phone', version: expect.any(String), directory: expect.any(String),
    capabilities: { git: true, projects: true, localRuntimeControl: false, im: false, login: false },
    diagnostics: { headless: true, systemBrowser: false, chineseFonts: 'missing' },
  })
  expect((await call('', { headers: { [REMOTE_HOST_HEADER]: 'other' } })).status).toBe(409)
  const file = join(dir, 'remote-host-id')
  writeFileSync(file, 'unreadable-identity')
  expect((await call()).ok).toBe(false)
  expect(readFileSync(file, 'utf8')).toBe('unreadable-identity')
})

test('a remote identity cannot grant itself access, replay on another device, or retain a revoked IM grant', async () => {
  const { call, context, device, grant, identity, im } = fixture()
  const action = { method: 'POST', headers: { [REMOTE_HOST_HEADER]: identity() } }
  expect((await call('', {}, {})).status).toBe(403)
  expect((await call('', {}, { ...context, remoteHostAccess: undefined })).status).toBe(403)
  expect((await call('', {}, { ...context, remoteDeviceExpiresAt: Date.now() - 5 })).status).toBe(403)
  await call()
  expect((await call('/grants', { method: 'GET', headers: { Authorization: 'Bearer fixture-local' } })).status).toBe(403)
  expect((await call('/im/restart', action)).status).toBe(403)
  expect((await grant(true)).ok).toBe(true)
  expect((await call('/im/restart', action, { ...context, remoteDeviceId: 'other' })).status).toBe(403)
  expect((await call('/im/restart', action)).ok).toBe(true)
  await grant(false)
  expect((await call('/im/restart', action)).status).toBe(403)
  await grant(true)
  device.abort()
  expect((await call('/im/restart', action)).status).toBe(403)
  expect(im).toHaveBeenCalledTimes(1)
})

test('gateway exposes only exact remote actions, local export and grants stay local', () => {
  const check = (path: string, method = 'GET') => isRemoteHostRoute(new URL('https://fixture.test/api/remote-host' + path), method)
  expect(check('')).toBe(true)
  expect(check('/sync/apply', 'POST')).toBe(true)
  for (const path of ['/grants', '/sync/export', '/login/start?', '/im/extra', '?token=old', '//im', '/im/restart']) {
    expect(check(path)).toBe(false)
  }
})

test('independent server runtimes keep pending sign-ins separate even for identically named devices', async () => {
  const first = fixture()
  const second = fixture()
  const previous = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = first.dir
  cleanups.push(() => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
  })
  const login = (host: typeof first, action: string, input: object) => host.call('/login/' + action, {
    method: 'POST', headers: { [REMOTE_HOST_HEADER]: host.identity() }, body: JSON.stringify(input),
  })
  const begin = async (host: typeof first) => {
    expect((await host.call()).ok).toBe(true)
    expect((await host.grant(true, 'login')).ok).toBe(true)
    const response = await login(host, 'start', { provider: 'claude', port: 12345 })
    expect(response.status).toBe(200)
    return (await response.json() as { state: string }).state
  }
  const a = await begin(first)
  const b = await begin(second)
  expect(a).not.toBe(b)
  expect((await login(second, 'cancel', { state: a })).ok).toBe(false)
  first.device.abort()
  expect((await login(second, 'cancel', { state: b })).ok).toBe(true)
})

test('a delayed extension request cannot use a later approval of the same device', async () => {
  const { call, grant, identity } = fixture()
  await call()
  expect((await grant(true, 'extensions')).ok).toBe(true)
  let finish!: () => void
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      finish = () => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ kind: 'skill', name: 'pending-grant', data: '# Sample' })))
        controller.close()
      }
    },
  })
  const pending = call('/sync/preview', { method: 'POST', headers: { [REMOTE_HOST_HEADER]: identity() }, body })
  await grant(false, 'extensions')
  await grant(true, 'extensions')
  finish()
  expect(await (await pending).json()).toEqual({ status: 'unsupported' })
})

test('an in-flight capability stops exactly at device expiry without waiting for the gateway sweep', async () => {
  const { context, identity, call, grant, im } = fixture()
  context.remoteDeviceExpiresAt = Date.now() + 150
  expect((await call()).ok).toBe(true)
  expect((await grant(true)).ok).toBe(true)
  let aborted = false
  im.mockImplementationOnce(async (_action: string, signal: AbortSignal) => {
    signal.addEventListener('abort', () => { aborted = true }, { once: true })
    await Bun.sleep(200)
    return { running: [] }
  })
  const response = await call('/im', { headers: { [REMOTE_HOST_HEADER]: identity() } })
  expect(aborted).toBe(true)
  expect(response.status).toBe(403)
})
