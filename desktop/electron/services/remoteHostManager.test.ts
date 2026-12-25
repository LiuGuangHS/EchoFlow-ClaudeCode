// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { RemoteHostManager } from './remoteHostManager'
import { RemoteHostProfiles } from './remoteHostProfiles'
import { RemoteHostFault, type HostFetch } from './remoteHostConnection'
import * as remoteLogin from './remoteHostLogin'
import { createServerPlan } from './sidecarManager'
import { setStorageWritesFrozen } from './storageMaintenance'
import type { RemoteConnection } from '../../src/lib/desktopHost/remoteHosts'

// Both Bun and Vitest must settle health-check promises between clock ticks.
async function advanceTime(milliseconds: number) {
  if (typeof vi.advanceTimersByTimeAsync === 'function') {
    await vi.advanceTimersByTimeAsync(milliseconds)
    return
  }
  for (let remaining = milliseconds; remaining > 0; remaining -= 100) {
    vi.advanceTimersByTime(Math.min(remaining, 100))
    await new Promise<void>(resolve => queueMicrotask(resolve))
  }
}


const roots: string[] = []
const managers: RemoteHostManager[] = []
const directory = () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-profiles-'))
  roots.push(dir)
  return dir
}
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(value.split('').reverse().join('')),
  decryptString: (value: Buffer) => value.toString().split('').reverse().join(''),
}
const native = (letter: string) => 'native_' + letter.repeat(43)
const hello = (hostId: string) => ({
  protocol: 1, hostId, version: '0.9.0', deviceId: 'desktop-' + hostId, expiresAt: Date.now() + 86400000,
  platform: 'linux', directory: '/fixture/' + hostId,
  capabilities: { settings: true, login: false, im: true, extensions: false, git: true, browser: true, projects: true, localRuntimeControl: false },
  diagnostics: { headless: true, systemBrowser: true, chineseFonts: 'available' },
})
const record = (name: string) => ({
  name, baseUrl: 'https://' + name + '.test', hostId: name, expiresAt: Date.now() + 86400000, deviceId: 'desktop-' + name,
})

afterEach(() => {
  managers.splice(0).forEach(manager => manager.reset())
  roots.splice(0).forEach(dir => rmSync(dir, { force: true, recursive: true }))
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function fixture(transport: HostFetch = async url => Response.json(hello(new URL(url).hostname[0]!))) {
  const store = new RemoteHostProfiles(directory(), cipher)
  const views: Array<{ origin: string; close: ReturnType<typeof vi.fn>; expired: () => void; offline: () => void }> = []
  const changed: RemoteConnection[] = []
  const local = vi.fn(async () => ({ baseUrl: 'http://127.0.0.1:8321', token: 'local-credential' }))
  const manager = new RemoteHostManager({
    store: () => store, transport, local, open: vi.fn(),
    changed: value => changed.push(value),
    view: (origin, _token, expired, offline) => {
      const close = vi.fn()
      views.push({ origin, close, expired, offline })
      return { close, resize: vi.fn() }
    },
  })
  managers.push(manager)
  const target = () => ({ id: manager.activeId, generation: manager.status().generation })
  const select = (id: string) => manager.request({ ...target(), id, action: 'switch' })
  const show = () => manager.request({ ...target(), action: 'bounds', bounds: { x: 0, y: 48, width: 600, height: 500 } })
  return { manager, views, changed, store, local, target, show, select }
}

describe('host profiles and accepted selection', () => {
  it('reports the packaged desktop version to peers when the server is launched without a version override', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    const options = { appRoot: '/fixture', desktopRoot: '/fixture/desktop', port: 3456 }
    expect(createServerPlan({ ...options, env: {} }).env.APP_VERSION).toBe(manifest.version)
    expect(createServerPlan({ ...options, env: { APP_VERSION: '1.2.3' } }).env.APP_VERSION).toBe('1.2.3')
  })

  it('migrates an old profile only after an atomic replacement, carrying unknown fields and protecting credentials', () => {
    const dir = directory()
    const file = join(dir, 'server-profiles.json')
    const old = JSON.stringify({
      extra: { value: 9 }, activeProfileId: 'a',
      profiles: [{ id: 'a', name: 'A', baseUrl: 'https://a.test/', token: native('a'), extra: ['kept'] }],
    })
    writeFileSync(file, old)
    let fail = true
    const store = new RemoteHostProfiles(dir, cipher, (from, to) => {
      if (fail) throw new Error('fixture: disk busy')
      renameSync(from, to)
    })
    expect(store.activeId).toBe('a')
    expect(() => store.select('local')).toThrow('disk busy')
    expect(store.activeId).toBe('a')
    expect(readFileSync(file, 'utf8')).toBe(old)
    expect(readdirSync(dir)).toEqual(['server-profiles.json'])
    fail = false
    store.select('local')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      extra: { value: 9 }, version: 1, activeProfileId: 'local',
      profiles: [{ extra: ['kept'], encryptedToken: expect.stringMatching(/^v1:safe:/) }],
    })
    expect(readFileSync(file, 'utf8')).not.toContain(native('a'))
    expect(new RemoteHostProfiles(dir, cipher).token('a')).toBe(native('a'))
  })

  it.each(['{', '{"version":5,"profiles":[]}', '{"profiles":[null]}', '{"activeProfileId":"missing","profiles":[]}'])('leaves unreadable/future settings intact (%s)', bad => {
    const dir = directory()
    const file = join(dir, 'server-profiles.json')
    writeFileSync(file, bad)
    expect(() => new RemoteHostProfiles(dir, cipher)).toThrow()
    expect(readFileSync(file, 'utf8')).toBe(bad)
  })

  it.each(['hostId', 'deviceId', 'encryptedToken', 'expiresAt'])('rejects a malformed %s before writing a migrated selection', key => {
    const dir = directory()
    const file = join(dir, 'server-profiles.json')
    const raw = JSON.stringify({ profiles: [{ id: 'a', ...record('a'), [key]: {} }] })
    writeFileSync(file, raw)
    expect(() => new RemoteHostProfiles(dir, cipher)).toThrow()
    expect(readFileSync(file, 'utf8')).toBe(raw)
  })

  it('retains an in-memory grant only for this launch when there is no secure backend', () => {
    const dir = directory()
    const store = new RemoteHostProfiles(dir, { ...cipher, isEncryptionAvailable: () => false })
    const id = store.pair(record('a'), native('a'))
    expect(store.token(id)).toBe(native('a'))
    expect(store.list()[0]?.sessionOnly).toBe(true)
    expect(new RemoteHostProfiles(dir, cipher).token(id)).toBeUndefined()
    expect(readFileSync(join(dir, 'server-profiles.json'), 'utf8')).not.toContain(native('a'))
    expect(() => store.pair(record('b'), 'local-credential')).toThrow()
  })

  it('does not publish changes during a desktop storage move', () => {
    const dir = directory()
    const store = new RemoteHostProfiles(dir, cipher)
    const id = store.pair(record('a'), native('a'))
    setStorageWritesFrozen(true)
    try {
      expect(() => store.select(id)).toThrow()
      expect(store.activeId).toBe('local')
      expect(new RemoteHostProfiles(dir, cipher).activeId).toBe('local')
    } finally { setStorageWritesFrozen(false) }
  })

  it('refuses a competing write without replacing the newer selection', () => {
    const dir = directory()
    const a = new RemoteHostProfiles(dir, cipher)
    const b = new RemoteHostProfiles(dir, cipher)
    a.pair(record('a'), native('a'))
    expect(() => b.pair(record('b'), native('b'))).toThrow()
    expect(b.list()).toEqual([])
    expect(new RemoteHostProfiles(dir, cipher).list().map(it => it.name)).toEqual(['a'])
  })

  it('keeps a legacy credential recoverable and allows local selection without secure storage', () => {
    const dir = directory()
    const file = join(dir, 'server-profiles.json')
    writeFileSync(file, JSON.stringify({
      activeProfileId: 'a', profiles: [{ ...record('a'), id: 'a', token: native('a') }],
    }))
    const store = new RemoteHostProfiles(dir, { ...cipher, isEncryptionAvailable: () => false })
    store.select('local')
    expect(store.activeId).toBe('local')
    const reopened = new RemoteHostProfiles(dir, cipher)
    expect(reopened.token('a')).toBe(native('a'))
    reopened.update('a', { name: 'Recovered' })
    expect(readFileSync(file, 'utf8')).not.toContain(native('a'))
  })

  it('keeps an unknown old credential recoverable but never uses it to authenticate a desktop', () => {
    const dir = directory()
    const file = join(dir, 'server-profiles.json')
    const legacy = { ...record('a'), id: 'old', token: 'unsupported-fixture', foreign: true }
    writeFileSync(file, JSON.stringify({ activeProfileId: 'old', profiles: [legacy] }))
    const store = new RemoteHostProfiles(dir, cipher)
    expect(store.token('old')).toBeUndefined()
    store.select('local')
    expect(new RemoteHostProfiles(dir, cipher).activeId).toBe('local')
    expect(JSON.parse(readFileSync(file, 'utf8')).profiles[0]).toMatchObject(legacy)
    expect(JSON.stringify(store.list())).not.toContain('unsupported-fixture')
  })

  it('does not replace the active endpoint when another approved origin reports the same identity', () => {
    const store = new RemoteHostProfiles(directory(), cipher)
    const first = store.pair(record('a'), native('a'))
    store.select(first)
    const next = store.pair({ ...record('b'), hostId: 'a' }, native('b'))
    expect(next).not.toBe(first)
    expect(store.get(store.activeId)?.baseUrl).toBe('https://a.test')
    expect(store.token(first)).toBe(native('a'))
  })
})

describe('paired workspace lifecycle', () => {
  it('orders handshake snapshots and immediately tears down a view on a revoked API response', async () => {
    const f = fixture(async url => url.endsWith('/workspace') ? new Response(null, { status: 401 }) : Response.json(hello('a')))
    const id = f.store.pair(record('a'), native('a'))
    await f.select(id)
    expect(f.changed[1]!.revision).toBeGreaterThan(f.changed[0]!.revision)
    await f.show()
    const response = await f.manager.request({ action: 'workspace', ...f.target() })
    expect(response.connection.error).toBe('expired')
    expect(response.connection.hello).toBeUndefined()
    expect(f.views[0]!.close).toHaveBeenCalledOnce()
    expect(f.manager.activeId).toBe(id)
  })
  it('persists only a claimed and authenticated pairing, keeping all pairing material in the main process', async () => {
    const link = 'https://a.test/remote#pair=' + 's'.repeat(43)
    let claims = 0
    const { manager, store, changed } = fixture(async (url, options) => {
      const headers = new Headers(options.headers)
      expect(headers.get('Origin')).toBe('https://a.test')
      expect(options.redirect).toBe('error')
      expect(url).not.toContain('#')
      if (url.endsWith('/pair')) {
        expect(headers.has('Authorization')).toBe(false)
        expect(JSON.parse(String(options.body))).toMatchObject({ clientType: 'native', secret: 's'.repeat(43) })
        return Response.json({ id: 'desktop-a', claimSecret: 'private-claim' })
      }
      if (url.endsWith('/claim')) {
        if (!claims++) return Response.json({ status: 'pending' })
        return Response.json({ status: 'approved', tokenType: 'Bearer', token: native('a'), deviceId: 'desktop-a', expiresAt: hello('a').expiresAt })
      }
      expect(headers.get('Authorization')).toBe('Bearer ' + native('a'))
      return Response.json({ ...hello('a'), token: 'secret-response' })
    })
    await manager.request({ action: 'pair', link, name: 'A', attempt: 'request1' })
    expect((await manager.request({ action: 'claim', attempt: 'request1' })).pairing).toBe('pending')
    expect(store.list()).toHaveLength(0)
    const claimed = await manager.request({ action: 'claim', attempt: 'request1' })
    expect(claimed.pairing).toBe('approved')
    expect(store.list()).toHaveLength(1)
    expect(store.activeId).toBe('local')
    expect(JSON.stringify({ claimed, changed })).not.toMatch(/native_|private-claim|secret-response|#pair/)
  })

  it('isolates the same session name across two hosts, ignores late receipts, and closes the old view before exposing the next one', async () => {
    let reply!: (result: Response) => void
    const calls: string[] = []
    const f = fixture(async (address, options) => {
      const host = new URL(address).hostname[0]!
      expect(new Headers(options.headers).get('Authorization')).toBe('Bearer ' + native(host))
      calls.push(address)
      if (address.endsWith('/im/restart')) return new Promise(resolve => { reply = resolve })
      return Response.json(hello(host))
    })
    const a = f.store.pair(record('a'), native('a'))
    const b = f.store.pair(record('b'), native('b'))
    await f.select(a)
    await f.show()
    const before = f.target()
    const old = f.manager.request({ action: 'restartIm', ...before })
    await f.select(b)
    expect(f.views[0]?.close).toHaveBeenCalledOnce()
    await f.show()
    f.views[0]!.expired()
    reply(Response.json({ running: ['feishu'], sessionId: 'same' }))
    expect((await old).running).toBeUndefined()
    expect((await f.manager.request({ action: 'bounds', ...before, bounds: null })).error).toBe('failed')
    expect(f.manager.status().hello?.hostId).toBe('b')
    expect(f.views.map(view => view.origin)).toEqual(['https://a.test', 'https://b.test'])
    expect(calls.filter(url => url.endsWith('/im/restart'))).toEqual(['https://a.test/api/remote-host/im/restart'])
    f.views[1]!.expired()
    expect(f.manager.status()).toMatchObject({ activeId: b, error: 'expired' })
    expect(f.views[1]!.close).toHaveBeenCalledOnce()
    expect(f.local).not.toHaveBeenCalled()
  })

  it('returns to local immediately during an unresponsive handshake and drops the delayed connection', async () => {
    let reply!: (result: Response) => void
    const f = fixture(() => new Promise(resolve => { reply = resolve }))
    const id = f.store.pair(record('a'), native('a'))
    const pending = f.select(id)
    await f.select('local')
    expect(f.manager.activeId).toBe('local')
    reply(Response.json(hello('a')))
    await pending
    expect(f.manager.status().hello).toBeUndefined()
    expect(f.local).not.toHaveBeenCalled()
    expect(f.views).toHaveLength(0)
  })

  it('fails closed when the origin changes identity or advertises local runtime authority', async () => {
    for (const bad of [hello('b'), { ...hello('a'), capabilities: { localRuntimeControl: true } }, { ...hello('a'), protocol: 3 }]) {
      const f = fixture(async () => Response.json(bad))
      const id = f.store.pair(record('a'), native('a'))
      expect((await f.select(id)).connection).toMatchObject({ activeId: id, error: 'incompatible' })
      expect(f.views).toHaveLength(0)
    }
  })

  it('does not start the local runtime for a disconnected target and expires an open view at its deadline', async () => {
    vi.useFakeTimers()
    const f = fixture(async () => Response.json({ ...hello('a'), expiresAt: Date.now() + 500 }))
    const id = f.store.pair(record('a'), native('a'))
    await f.select(id)
    await f.show()
    await advanceTime(500)
    expect(f.views[0]!.close).toHaveBeenCalledOnce()
    expect(f.manager.status()).toMatchObject({ activeId: id, error: 'expired' })
    expect(f.local).not.toHaveBeenCalled()
  })

  it('honors the grant deadline even while the health check is waiting on a network response', async () => {
    vi.useFakeTimers()
    let probes = 0
    const f = fixture(async (_, init) => {
      if (++probes === 1) return Response.json({ ...hello('a'), expiresAt: Date.now() + 21_000 })
      return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('expired'))))
    })
    const id = f.store.pair(record('a'), native('a'))
    await f.select(id)
    await f.show()
    await advanceTime(21_000)
    expect(probes).toBe(2)
    expect(f.manager.status()).toMatchObject({ activeId: id, error: 'expired' })
    expect(f.views[0]?.close).toHaveBeenCalledOnce()
  })

  it('exports only selected settings with a single-use preview, regardless of an unknown apply response', async () => {
    const sent: string[] = []
    const f = fixture(async (url, init) => {
      if (url.endsWith('/sync/export')) {
        expect(new Headers(init.headers).get('Authorization')).toBe('Bearer local-credential')
        return Response.json({ items: [
          { kind: 'provider', name: 'Test', data: { apiKey: 'local-fixture-key' } },
          { kind: 'settings', name: 'preferences', data: { language: 'zh' } },
        ] })
      }
      if (url.endsWith('/remote-host')) return Response.json(hello('a'))
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer ' + native('a'))
      sent.push(String(init.body))
      if (url.endsWith('/apply')) throw new RemoteHostFault('offline')
      return Response.json({ status: 'ready' })
    })
    const id = f.store.pair(record('a'), native('a'))
    await f.select(id)
    const result = await f.manager.request({ action: 'preview', ...f.target() })
    expect(sent).toHaveLength(0)
    expect(JSON.stringify(result)).not.toContain('local-fixture-key')
    const apply = { action: 'apply' as const, selection: [result.choices![1]!.id], ...f.target() }
    expect((await f.manager.request(apply)).error).toBe('offline')
    expect((await f.manager.request(apply)).error).toBe('failed')
    expect(sent).toHaveLength(2)
    expect(sent.join('')).not.toContain('local-fixture-key')
  })

  it('retires a selection on revocation, including a preview still in flight when the grant returns', async () => {
    vi.useFakeTimers()
    let allowed = true
    const sent: string[] = []
    let approve!: (reply: Response) => void
    const f = fixture(async url => {
      if (url.endsWith('/remote-host')) {
        const response = hello('a')
        response.capabilities.extensions = allowed
        return Response.json(response)
      }
      if (url.endsWith('/sync/export')) return Response.json({ items: [
        { kind: 'skill', name: 'fixture', data: '# Fixture' },
      ] })
      sent.push(url)
      if (url.endsWith('/sync/preview')) return new Promise(resolve => { approve = resolve })
      return Response.json({ status: 'added' })
    })
    await f.select(f.store.pair(record('a'), native('a')))
    const apply = async () => {
      const result = await f.manager.request({ ...f.target(), action: 'preview' })
      return { ...f.target(), action: 'apply' as const, selection: [result.choices![0]!.id] }
    }
    const pending = f.manager.request(await apply())
    const unused = await apply()
    allowed = false
    await advanceTime(20_000)
    expect(f.manager.status().hello?.capabilities.extensions).toBe(false)
    allowed = true
    await advanceTime(20_000)
    expect(f.manager.status().hello?.capabilities.extensions).toBe(true)
    approve(Response.json({ status: 'ready' }))
    const cancelled = await pending
    expect(cancelled.choices).toBeUndefined()
    expect(cancelled.cancelled).toBe(true)
    expect(cancelled.error).toBeUndefined()
    expect((await f.manager.request(unused)).error).toBe('failed')
    expect(sent).toEqual(['https://a.test/api/remote-host/sync/preview'])
  })

  it('cancels the pending login relay and IM request when their grants are withdrawn without switching hosts', async () => {
    vi.useFakeTimers()
    let allowed = true
    let loginSignal: AbortSignal | undefined
    let imSignal: AbortSignal | undefined
    const waitForAbort = (signal: AbortSignal) => new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('grant withdrawn')), { once: true })
    })
    vi.spyOn(remoteLogin, 'relayRemoteLogin').mockImplementation(async (_, signal) => {
      loginSignal = signal
      await waitForAbort(signal)
    })
    const f = fixture(async (url, options) => {
      if (url.endsWith('/im')) {
        imSignal = options.signal!
        return waitForAbort(imSignal)
      }
      const response = hello('a')
      response.capabilities.login = allowed
      response.capabilities.im = allowed
      return Response.json(response)
    })
    await f.select(f.store.pair(record('a'), native('a')))
    const login = f.manager.request({ ...f.target(), action: 'login', provider: 'claude' })
    const im = f.manager.request({ ...f.target(), action: 'im' })
    allowed = false
    await advanceTime(20_000)
    expect(loginSignal?.aborted).toBe(true)
    expect(imSignal?.aborted).toBe(true)
    expect((await login).cancelled).toBe(true)
    const stopped = await im
    expect(stopped.running).toBeUndefined()
    expect(stopped.cancelled).toBe(true)
    expect(stopped.error).toBeUndefined()
    expect(f.manager.status().hello?.hostId).toBe('a')
  })
})
