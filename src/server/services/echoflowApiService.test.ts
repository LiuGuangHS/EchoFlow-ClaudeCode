import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { EchoFlowApiService } from './echoflowApiService.js'
import { diagnosticsService } from './diagnosticsService.js'

let temporaryConfigDir: string
let previousConfigDir: string | undefined
let originalFetch: typeof fetch

beforeEach(async () => {
  temporaryConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'echoflow-api-service-test-'))
  previousConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = temporaryConfigDir
  originalFetch = globalThis.fetch
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  await fs.rm(temporaryConfigDir, { recursive: true, force: true })
})

function stubSite(quota = 1_000_000) {
  const calls: { url: string; headers: Headers }[] = []
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, headers: new Headers(init?.headers) })
    if (url.endsWith('/api/user/self')) {
      const headers = new Headers(init?.headers)
      const id = headers.has('authorization') ? headers.get('new-api-user') : 851842
      return Response.json({
        success: true,
        data: { id, username: 'zhijun2003', quota, group: 'default' },
      })
    }
    return Response.json({ success: true, data: { items: [] } })
  }) as typeof fetch
  return calls
}

async function readAccountFile(): Promise<string> {
  return await fs.readFile(
    path.join(temporaryConfigDir, 'echoflow-code', 'echoflow-account.json'),
    'utf-8',
  )
}

describe('EchoFlowApiService credentials', () => {
  test.each([
    new Response('<html>Access denied</html>', { status: 403 }),
    Response.json({ success: false, message: 'token service temporarily unavailable' }),
  ])('preserves a live session on an ambiguous gateway refusal %#', async response => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    globalThis.fetch = mock(async () => response) as typeof fetch
    await expect(service.refreshAccount()).rejects.toMatchObject({ code: 'service_unavailable' })
    expect((await service.getAccount())?.live).toBe(true)
  })

  test('retains the live credential during throttling', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    globalThis.fetch = mock(async () => new Response('', { status: 429 })) as typeof fetch
    await expect(service.refreshAccount()).rejects.toMatchObject({ code: 'service_unavailable', status: 429 })
    expect((await service.getAccount())?.live).toBe(true)
  })

  test.each([
    { schemaVersion: 4, userId: 'legacy-looking', managementToken: 'fixture' },
    { schemaVersion: 3, accounts: { main: { userId: '7', credential: 'future', managementToken: 'fixture' }, dedicated: null } },
    { schemaVersion: 3, accounts: { main: { userId: '7', credential: 'session', tokens: {} }, dedicated: null } },
    { accounts: { future: {} } },
  ])('refuses to overwrite unrecognized account data %#', async (fixture) => {
    const accountPath = path.join(temporaryConfigDir, 'echoflow-code', 'echoflow-account.json')
    await fs.mkdir(path.dirname(accountPath))
    const original = JSON.stringify(fixture)
    await fs.writeFile(accountPath, original)
    await expect(new EchoFlowApiService().disconnectAccount()).rejects.toThrow()
    expect(await readAccountFile()).toBe(original)
  })

  test('preserves a corrupt account file when disconnecting', async () => {
    const accountPath = path.join(temporaryConfigDir, 'echoflow-code', 'echoflow-account.json')
    await fs.mkdir(path.dirname(accountPath))
    await fs.writeFile(accountPath, '{')
    await expect(new EchoFlowApiService().disconnectAccount()).rejects.toThrow()
    expect(await readAccountFile()).toBe('{')
  })

  test('retains version two extension fields during migration and rebinding', async () => {
    const accountPath = path.join(temporaryConfigDir, 'echoflow-code', 'echoflow-account.json')
    await fs.mkdir(path.dirname(accountPath))
    const main = { userId: '851842', managementToken: 'old', extra: 1, tokens: [{ id: '9', name: 'test', note: 2 }] }
    const old = { schemaVersion: 2, extra: 3, accounts: { main, dedicated: null, extra: 4 } }
    await fs.writeFile(accountPath, JSON.stringify(old))
    globalThis.fetch = mock(async (input) => Response.json({ success: true, data: String(input).endsWith('/self') ? {} : [{ id: 9, name: 'test' }] })) as typeof fetch
    const service = new EchoFlowApiService()
    await service.bindAccount('851842', 'new')
    expect(JSON.parse(await readAccountFile())).toMatchObject({ schemaVersion: 3, extra: 3, accounts: { extra: 4, main: { extra: 1, tokens: [{ note: 2 }] } } })
    const backup = (await fs.readdir(path.dirname(accountPath))).find(file => file.includes('.bak-before-migration-'))!
    expect(await fs.readFile(path.join(path.dirname(accountPath), backup), 'utf8')).toBe(JSON.stringify(old))
  })

  test('retains a created key across an account lookup outage without replaying create', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    let posts = 0
    globalThis.fetch = mock(async (_url, init) => {
      if (init?.method !== 'POST') return new Response('', { status: 503 })
      posts++
      return Response.json({ success: true, data: { id: 9, key: 'sk-once' } })
    }) as typeof fetch
    const account = await service.createAccountToken()
    expect(account.refreshedAt).toBeUndefined()
    expect(posts).toBe(1)
    await expect(new EchoFlowApiService().selectAccountToken('main', '9')).resolves.toMatchObject({ key: 'sk-once' })
  })

  test('requires sign-in after a structured 403 even if the reason must be redacted', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    globalThis.fetch = mock(async () => Response.json({ message: 'invalid session: fixture' }, { status: 403 })) as typeof fetch
    await expect(service.refreshAccount()).rejects.toMatchObject({ code: 'token_invalid', detail: undefined })
    expect((await service.getAccount())?.live).toBe(false)
  })

  test('a failed group lookup reports its reason before any create is sent', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('dedicated', { kind: 'bearer', userId: '7', accessToken: 'fixture' })
    const methods: string[] = []
    globalThis.fetch = mock(async (_url, init) => {
      methods.push(init?.method ?? 'GET')
      return Response.json({ message: 'groups temporarily unavailable' }, { status: 503 })
    }) as typeof fetch
    await expect(service.createAccountToken('dedicated')).rejects.toMatchObject({ code: 'service_unavailable', detail: 'groups temporarily unavailable' })
    expect(methods).toEqual(['GET'])
  })

  test.each(['{', 'null', '[]', '"accepted"'])('reports an uncertain create for an unusable successful reply %s', async body => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    const requests = mock(async () => new Response(body, { status: 200 }))
    globalThis.fetch = requests as typeof fetch
    await expect(service.createAccountToken()).rejects.toMatchObject({
      code: 'service_unavailable', detail: expect.stringContaining('check the gateway token list'),
    })
    expect(requests).toHaveBeenCalledTimes(1)
  })

  test('reports an uncertain create when the gateway loses its reply', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    const lostReply = mock(async () => { throw new Error('connection closed') })
    globalThis.fetch = lostReply as unknown as typeof fetch
    await expect(service.createAccountToken()).rejects.toMatchObject({
      code: 'service_unavailable', detail: expect.stringContaining('check the gateway token list'),
    })
    expect(lostReply).toHaveBeenCalledTimes(1)
    expect((await service.getAccount())?.live).toBe(true)
  })

  test('never writes a create response across an account change by another service', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    const started = Promise.withResolvers<void>()
    const creation = Promise.withResolvers<Response>()
    globalThis.fetch = mock(async (input, init) => {
      if (init?.method === 'POST') { started.resolve(); return creation.promise }
      return Response.json({ success: true, data: String(input).endsWith('/self')
        ? { id: new Headers(init?.headers).get('new-api-user') } : [] })
    }) as typeof fetch
    const result = service.createAccountToken()
    await started.promise
    await new EchoFlowApiService().setCredential('main', { kind: 'session', userId: '8', cookie: 'session=new' })
    creation.resolve(Response.json({ success: true, data: 'sk-old-key' }))
    await expect(result).rejects.toThrow()
    expect((await service.getAccount())?.userId).toBe('8')
    expect(await readAccountFile()).not.toContain('sk-old-key')
  })
  test('lists tokens with the session cookie and the New-Api-User header', async () => {
    const calls = stubSite()
    const service = new EchoFlowApiService()

    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })
    await service.listTokensWithCredential('main')

    const tokenCall = calls.at(-1)
    expect(tokenCall?.url).toBe('https://api.echoflowai.cc/api/token/?page=1&page_size=100')
    expect(tokenCall?.headers.get('cookie')).toBe('session=live')
    expect(tokenCall?.headers.get('new-api-user')).toBe('851842')
  })

  test('persists only the session metadata, never the site cookie', async () => {
    stubSite()
    const service = new EchoFlowApiService()

    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })

    const raw = await readAccountFile()
    expect(raw).toContain('"credential": "session"')
    expect(raw).not.toContain('session=live')
  })

  test('marks a session account live only while its credential is held in memory', async () => {
    stubSite()
    const service = new EchoFlowApiService()

    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })
    expect((await service.getAccount('main'))?.live).toBe(true)

    service.clearCredential('main')
    const account = await service.getAccount('main')
    expect(account?.live).toBe(false)
    expect(account?.userId).toBe('851842')
  })

  test('does not restore a credential whose verification finishes after sign-out', async () => {
    const verification = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    globalThis.fetch = mock(async () => {
      started.resolve()
      return verification.promise
    }) as typeof fetch
    const service = new EchoFlowApiService()
    const restoring = service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    await started.promise
    await service.disconnectAccount('main')
    verification.resolve(Response.json({ success: true, data: { id: 851842, username: 'fixture' } }))

    await expect(restoring).rejects.toMatchObject({ code: 'token_invalid' })
    await expect(service.getAccount('main')).resolves.toBeNull()
    await expect(new EchoFlowApiService().getAccount('main')).resolves.toBeNull()
  })

  test('does not restore account metadata from a refresh finishing after sign-out', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    const verification = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      if (String(input).endsWith('/api/user/self')) {
        started.resolve()
        return verification.promise
      }
      return Response.json({ success: true, data: { items: [] } })
    }) as typeof fetch
    const refreshing = service.refreshAccount('main')
    await started.promise
    await service.disconnectAccount('main')
    verification.resolve(Response.json({ success: true, data: { id: 851842, username: 'fixture' } }))

    await expect(refreshing).rejects.toMatchObject({ code: 'token_invalid' })
    await expect(service.getAccount('main')).resolves.toBeNull()
    await expect(new EchoFlowApiService().getAccount('main')).resolves.toBeNull()
  })

  test('does not replace a newer login with a late restored user', async () => {
    const verification = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    globalThis.fetch = mock(async (_input: string | URL | Request, init?: RequestInit) => {
      if (new Headers(init?.headers).get('cookie') === 'session=old-fixture') {
        started.resolve()
        return verification.promise
      }
      return Response.json({ success: true, data: { id: 8, username: 'new-fixture' } })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    const restoring = service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=old-fixture' })
    await started.promise
    await service.setCredential('main', { kind: 'session', userId: '8', cookie: 'session=new-fixture' })
    verification.resolve(Response.json({ success: true, data: { id: 851842, username: 'old-fixture' } }))

    await expect(restoring).rejects.toMatchObject({ code: 'token_invalid' })
    await expect(service.getAccount('main')).resolves.toMatchObject({ userId: '8', live: true })
    expect(await readAccountFile()).not.toContain('old-fixture')
  })

  test.each(['refreshAccount', 'createAccountToken'] as const)('does not let %s reuse an old credential during a new login', async (operation) => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=old-fixture' })
    const verification = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    const requests = mock(async (_input: string | URL | Request, init?: RequestInit) => {
      if (new Headers(init?.headers).get('cookie') === 'session=new-fixture') {
        started.resolve()
        return verification.promise
      }
      return Response.json({ success: false, message: 'invalid session' }, { status: 401 })
    })
    globalThis.fetch = requests as typeof fetch
    const signingIn = service.setCredential('main', { kind: 'session', userId: '8', cookie: 'session=new-fixture' })
    try {
      await started.promise
      await expect(service[operation]('main')).rejects.toMatchObject({ code: 'token_invalid' })
      expect(requests).toHaveBeenCalledTimes(1)
    } finally {
      verification.resolve(Response.json({ success: true, data: { id: 8 } }))
      await signingIn.catch(() => {})
    }
    await expect(signingIn).resolves.toMatchObject({ userId: '8', live: true })
    await expect(service.getAccount('main')).resolves.toMatchObject({ userId: '8', live: true })
  })

  test('keeps a newer login live when an old refresh is rejected', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=old-fixture' })
    const verification = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    globalThis.fetch = mock(async (_input: string | URL | Request, init?: RequestInit) => {
      if (new Headers(init?.headers).get('cookie') === 'session=old-fixture') {
        started.resolve()
        return verification.promise
      }
      return Response.json({ success: true, data: { id: 8, username: 'new-fixture' } })
    }) as typeof fetch
    const refreshing = service.refreshAccount('main')
    await started.promise
    await service.setCredential('main', { kind: 'session', userId: '8', cookie: 'session=new-fixture' })
    verification.resolve(Response.json({ success: false, message: 'invalid session' }, { status: 401 }))

    await expect(refreshing).rejects.toMatchObject({ code: 'token_invalid' })
    await expect(service.getAccount('main')).resolves.toMatchObject({ userId: '8', live: true })
    await expect(new EchoFlowApiService().getAccount('main')).resolves.toMatchObject({ userId: '8', live: false })
  })

  test('does not commit an old refresh whose token list finishes after a newer login', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=old-fixture' })
    const listing = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/api/token/')) {
        expect(new Headers(init?.headers).get('cookie')).toBe('session=old-fixture')
        started.resolve()
        return listing.promise
      }
      const id = new Headers(init?.headers).get('cookie') === 'session=old-fixture' ? 851842 : 8
      return Response.json({ success: true, data: { id } })
    }) as typeof fetch
    const refreshing = service.refreshAccount('main')
    await started.promise
    await service.setCredential('main', { kind: 'session', userId: '8', cookie: 'session=new-fixture' })
    listing.resolve(Response.json({ success: true, data: { items: [{ id: 11, name: 'old-token', key: 'sk-old-fixture' }] } }))

    await expect(refreshing).rejects.toMatchObject({ code: 'token_invalid' })
    await expect(service.getAccount('main')).resolves.toMatchObject({ userId: '8', live: true })
    expect(await readAccountFile()).not.toContain('sk-old-fixture')
  })

  test.each(['clear', 'disconnect'] as const)('invalidates a pending disk commit on %s before renaming it', async (action) => {
    stubSite()
    const service = new EchoFlowApiService()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const accountPath = path.join(temporaryConfigDir, 'echoflow-code', 'echoflow-account.json')
    const writeFile = fs.writeFile
    let gated = false
    const write = spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
      await writeFile(...args)
      if (!gated && String(args[0]).startsWith(`${accountPath}.tmp.`)) {
        gated = true
        started.resolve()
        await release.promise
      }
    })
    const rename = spyOn(fs, 'rename')
    const restoring = service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    let disconnecting: Promise<void> | undefined
    try {
      await started.promise
      if (action === 'clear') service.clearCredential('main')
      else disconnecting = service.disconnectAccount('main')
      release.resolve()

      await expect(restoring).rejects.toMatchObject({ code: 'token_invalid' })
      await disconnecting
      // A stale identity must never be renamed into the account file, even
      // temporarily; disconnect may only commit its own null account.
      expect(rename.mock.calls.filter(([, target]) => target === accountPath)).toHaveLength(action === 'clear' ? 0 : 1)
      await expect(service.getAccount('main')).resolves.toBeNull()
      expect((await fs.readdir(path.join(temporaryConfigDir, 'echoflow-code'))).some(name => name.includes('.tmp.'))).toBe(false)
    } finally {
      release.resolve()
      await Promise.allSettled([restoring, disconnecting])
      write.mockRestore()
      rename.mockRestore()
    }
  })

  test('does not publish a credential on disk failure and allows the next commit', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    const accountPath = path.join(temporaryConfigDir, 'echoflow-code', 'echoflow-account.json')
    const renameFile = fs.rename
    let failed = false
    const rename = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (!failed && to === accountPath) {
        failed = true
        throw new Error('fixture disk failure')
      }
      await renameFile(from, to)
    })
    try {
      await expect(service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' }))
        .rejects.toThrow('fixture disk failure')
      await expect(service.listTokensWithCredential('main')).rejects.toMatchObject({ code: 'token_invalid' })
      await expect(service.getAccount('main')).resolves.toBeNull()

      await expect(service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=retry-fixture' }))
        .resolves.toMatchObject({ userId: '851842', live: true })
    } finally {
      rename.mockRestore()
    }
  })

  test('retains both endpoints when their account writes overlap', async () => {
    const mainVerification = Promise.withResolvers<Response>()
    const dedicatedVerification = Promise.withResolvers<Response>()
    globalThis.fetch = mock(async (input: string | URL | Request) => String(input).includes('expapi.')
      ? dedicatedVerification.promise
      : mainVerification.promise) as typeof fetch
    const service = new EchoFlowApiService()
    const main = service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    const dedicated = service.setCredential('dedicated', { kind: 'bearer', userId: '7', accessToken: 'bearer-fixture' })
    mainVerification.resolve(Response.json({ success: true, data: { id: 851842 } }))
    dedicatedVerification.resolve(Response.json({ data: { id: 7 } }))
    await Promise.all([main, dedicated])

    await expect(service.getAccounts()).resolves.toMatchObject({
      main: { userId: '851842', live: true },
      dedicated: { userId: '7', live: true },
    })
    await expect(new EchoFlowApiService().getAccounts()).resolves.toMatchObject({
      main: { userId: '851842', live: false },
      dedicated: { userId: '7', live: false },
    })
    const raw = await readAccountFile()
    expect(raw).not.toContain('session=fixture')
    expect(raw).not.toContain('bearer-fixture')
  })

  test('does not bind a management-token account whose list finishes after sign-out', async () => {
    const listing = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      if (String(input).endsWith('/api/user/self')) return Response.json({ success: true, data: { id: 7 } })
      started.resolve()
      return listing.promise
    }) as typeof fetch
    const service = new EchoFlowApiService()
    const binding = service.bindAccount('7', 'management-fixture')
    await started.promise
    await service.disconnectAccount('main')
    listing.resolve(Response.json({ success: true, data: { items: [] } }))

    await expect(binding).rejects.toMatchObject({ code: 'token_invalid' })
    await expect(new EchoFlowApiService().getAccount('main')).resolves.toBeNull()
    expect(await readAccountFile()).not.toContain('management-fixture')
  })

  test('uses the bound management token instead of the previous live session', async () => {
    const calls = stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=fixture' })
    await service.bindAccount(' 8 ', ' management-fixture ')
    await service.refreshAccount('main')

    expect(calls.at(-1)?.headers.get('authorization')).toBe('management-fixture')
    expect(calls.at(-1)?.headers.get('cookie')).toBeNull()
    await expect(new EchoFlowApiService().getAccount('main')).resolves.toMatchObject({ userId: '8', live: true })
  })

  test('does not attach a late created key to a newer login', async () => {
    stubSite()
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=old-fixture' })
    const creation = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    globalThis.fetch = mock(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') {
        started.resolve()
        return creation.promise
      }
      return Response.json({ success: true, data: { id: 8 } })
    }) as typeof fetch
    const creating = service.createAccountToken('main')
    await started.promise
    await service.setCredential('main', { kind: 'session', userId: '8', cookie: 'session=new-fixture' })
    creation.resolve(Response.json({ success: true, data: 'sk-old-created-fixture' }))

    await expect(creating).rejects.toMatchObject({ code: 'token_invalid' })
    await expect(service.getAccount('main')).resolves.toMatchObject({ userId: '8', live: true })
    expect(await readAccountFile()).not.toContain('sk-old-created-fixture')
  })

  test('rejects a restored session whose cookie belongs to another user', async () => {
    stubSite()
    const service = new EchoFlowApiService()

    const error = await service
      .setCredential('main', { kind: 'session', userId: '999', cookie: 'session=other-user' })
      .catch((thrown: unknown) => thrown)

    expect(error).toMatchObject({ code: 'token_invalid' })
    await expect(service.getAccount('main')).resolves.toBeNull()
  })

  test('keeps the last known balance when the same site session is restored', async () => {
    stubSite(1_000_000)
    const first = new EchoFlowApiService()
    await first.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })
    await first.refreshAccount('main')

    // A restart holds no credential until the restore replays it; the record
    // it walks past still owns the balance the UI showed before the restart.
    await new EchoFlowApiService()
      .setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })

    await expect(new EchoFlowApiService().getAccount('main')).resolves.toMatchObject({ balance: 2 })
  })

  test('drops the saved balance when a different site user is restored', async () => {
    stubSite(1_000_000)
    const first = new EchoFlowApiService()
    await first.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })
    await first.refreshAccount('main')

    globalThis.fetch = mock(async (input: string | URL | Request) => {
      if (String(input).endsWith('/api/user/self')) {
        return Response.json({ success: true, data: { id: 8, username: 'other', quota: 500_000, group: 'default' } })
      }
      return Response.json({ success: true, data: { items: [] } })
    }) as typeof fetch
    await new EchoFlowApiService()
      .setCredential('main', { kind: 'session', userId: '8', cookie: 'session=other-user' })

    const account = await new EchoFlowApiService().getAccount('main')
    expect(account?.balance).toBeUndefined()
  })

  test('rejects a session the gateway cannot attribute to an account', async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      if (String(input).endsWith('/api/user/self')) {
        return Response.json({ success: true, data: { quota: 500_000, group: 'default', username: 'no-id' } })
      }
      return Response.json({ success: true, data: { items: [] } })
    }) as typeof fetch
    const service = new EchoFlowApiService()

    const error = await service
      .setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })
      .catch((thrown: unknown) => thrown)

    expect(error).toMatchObject({ code: 'token_invalid' })
  })

  test('accepts the site user id under either field name', async () => {
    globalThis.fetch = mock(async () => Response.json({
      success: true,
      data: { user_id: 851842, quota: 500_000, group: 'default', username: 'echo' },
    })) as typeof fetch
    const service = new EchoFlowApiService()

    await expect(service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' }))
      .resolves.toMatchObject({ userId: '851842' })
  })

  test('sends the tenant headers the site console sends with a session credential', async () => {
    const calls = stubSite()
    const service = new EchoFlowApiService()

    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })

    const self = calls.find((call) => call.url.endsWith('/api/user/self'))
    expect(self?.headers.get('x-forwarded-host')).toBe('api.echoflowai.cc')
    expect(self?.headers.get('cache-control')).toBe('no-store')
  })

  test('replays the sign-in window fingerprint so the gateway recognises the session', async () => {
    const calls = stubSite()
    const service = new EchoFlowApiService()
    const userAgent = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/134.0.0.0 Safari/537.36 EchoFlow Code/0.7.2'

    await service.setCredential('main', {
      kind: 'session',
      userId: '851842',
      cookie: 'session=live',
      browser: { userAgent, acceptLanguage: 'zh-CN' },
    })

    const self = calls.find((call) => call.url.endsWith('/api/user/self'))
    // Without these the gateway answers "Session network fingerprint changed".
    expect(self?.headers.get('user-agent')).toBe(userAgent)
    expect(self?.headers.get('accept-language')).toBe('zh-CN')
    expect(self?.headers.get('origin')).toBe('https://api.echoflowai.cc')
    expect(self?.headers.get('sec-fetch-site')).toBe('same-origin')
    // The cookie is still the credential; the browser identity rides along.
    expect(self?.headers.get('cookie')).toBe('session=live')
  })

  test('keeps the upstream rejection message instead of throwing it away', async () => {
    globalThis.fetch = mock(async () => Response.json(
      { success: false, message: '无权进行此操作，未登录且未提供 access token' },
      { status: 401 },
    )) as typeof fetch
    const service = new EchoFlowApiService()

    await expect(
      service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' }),
    ).rejects.toMatchObject({
      code: 'token_invalid',
      status: 401,
      detail: '无权进行此操作，未登录且未提供 access token',
    })
  })

  test('records typed gateway failure metadata without response content', async () => {
    const record = spyOn(diagnosticsService, 'recordEvent').mockResolvedValue({ ok: true })
    let selfCalls = 0
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      if (String(input).endsWith('/api/user/self') && selfCalls++ === 0) {
        return Response.json({ success: true, data: { id: '851842', quota: 1_000_000 } })
      }
      return new Response('<html>PRIVATE_GATEWAY_BODY</html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      })
    }) as typeof fetch
    const service = new EchoFlowApiService()

    try {
      await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=private' })
      await expect(service.refreshAccount('main')).rejects.toMatchObject({
        code: 'service_unavailable',
        status: 502,
      })
      expect(record).toHaveBeenCalledWith(expect.objectContaining({
        type: 'echoflow_gateway_request_failed',
        severity: 'warn',
        details: expect.objectContaining({
          endpoint: 'main',
          credentialKind: 'session',
          method: 'GET',
          transport: 'direct',
          errorCode: 'service_unavailable',
          status: 502,
        }),
      }))
      expect(JSON.stringify(record.mock.calls)).not.toContain('PRIVATE_GATEWAY_BODY')
    } finally {
      record.mockRestore()
    }
  })

  test('creates a call token with the site defaults and lists it afterwards', async () => {
    const calls: { url: string; body: string | undefined }[] = []
    let created = false
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined })
      if (url.endsWith('/api/user/self')) {
        return Response.json({ success: true, data: { id: 851842, username: 'zhijun2003', quota: 1_000_000 } })
      }
      if (url.endsWith('/api/token/') && init?.method === 'POST') {
        created = true
        return Response.json({ success: true, message: '', data: 'sk-created' })
      }
      return Response.json({
        success: true,
        data: { items: created ? [{ id: 9, name: 'echoflow-code', key: 'sk-created', status: 'enabled' }] : [] },
      })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })

    const account = await service.createAccountToken('main', 'echoflow-code')

    const post = calls.find((call) => call.url.endsWith('/api/token/') && call.body)
    expect(post && JSON.parse(post.body!)).toEqual({
      name: 'echoflow-code',
      expired_time: -1,
      remain_quota: 0,
      unlimited_quota: true,
      model_limits_enabled: false,
      model_limits: '',
      // The gateway rejects a create with "At least one group must be
      // selected when smart routing is disabled"; the site console's own
      // default form answers with smart routing on.
      routing_priority: 'auto',
    })
    expect(account.tokens?.map((token) => token.name)).toEqual(['echoflow-code'])
  })

  test('surfaces the gateway refusal message instead of a bare invalid_response', async () => {
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/user/self')) {
        return Response.json({ success: true, data: { id: 851842, username: 'zhijun2003', quota: 1_000_000 } })
      }
      if (url.endsWith('/api/token/') && init?.method === 'POST') {
        return Response.json({
          success: false,
          message: 'At least one group must be selected when smart routing is disabled',
        })
      }
      return Response.json({ success: true, data: { items: [] } })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })

    await expect(service.createAccountToken('main', 'echoflow-code')).rejects.toMatchObject({
      code: 'invalid_response',
      detail: 'At least one group must be selected when smart routing is disabled',
    })
  })

  test('rejects a session credential for the dedicated gateway', async () => {
    stubSite()
    const service = new EchoFlowApiService()

    await expect(
      service.setCredential('dedicated', { kind: 'session', userId: '851842', cookie: 'session=live' }),
    ).rejects.toMatchObject({ code: 'token_invalid' })
  })
})

describe('EchoFlowApiService site network bridge', () => {
  const previousUrl = process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_URL
  const previousToken = process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_TOKEN

  beforeEach(() => {
    process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_URL = 'http://127.0.0.1:4567'
    process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_TOKEN = 'bridge-token'
  })

  afterEach(() => {
    if (previousUrl === undefined) delete process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_URL
    else process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_URL = previousUrl
    if (previousToken === undefined) delete process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_TOKEN
    else process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_TOKEN = previousToken
  })

  function stubBridge(relay: { status: number; body: string }) {
    const calls: { url: string; authorization: string | null; payload: Record<string, unknown> }[] = []
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/fetch')) {
        calls.push({
          url,
          authorization: new Headers(init?.headers).get('x-echoflow-site-bridge'),
          payload: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {},
        })
      }
      return url.endsWith('/fetch') ? Response.json(relay) : new Response(relay.body, { status: relay.status })
    }) as typeof fetch
    return calls
  }

  test('relays a session call through Chromium instead of calling the gateway from Bun', async () => {
    const calls = stubBridge({ status: 200, body: '{"success":true,"data":{"id":851842,"username":"zhijun2003"}}' })
    const service = new EchoFlowApiService()

    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('http://127.0.0.1:4567/fetch')
    expect(calls[0]?.authorization).toBe('bridge-token')
    expect(calls[0]?.payload).toEqual({
      url: 'https://api.echoflowai.cc/api/user/self',
      method: 'GET',
      headers: { 'New-Api-User': '851842', 'X-Forwarded-Host': 'api.echoflowai.cc', 'Cache-Control': 'no-store' },
    })
    // The partition's cookie jar is the credential; sending it here would
    // override the browser's own cookies.
    expect(JSON.stringify(calls[0]?.payload)).not.toContain('session=live')
  })

  test.each([408, 429, 0])('retains the session when the relay reports status %i', async (status) => {
    stubBridge({ status: 200, body: '{"success":true,"data":{"id":7}}' })
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '7', cookie: 'session=fixture' })
    stubBridge({ status, body: '' })
    await expect(service.refreshAccount()).rejects.toMatchObject({ code: 'service_unavailable' })
    expect((await service.getAccount())?.live).toBe(true)
  })

  test('keeps the gateway reason when the relayed call is refused', async () => {
    stubBridge({ status: 401, body: '{"error":{"message":"Session network fingerprint changed, please login again"}}' })
    const service = new EchoFlowApiService()

    await expect(
      service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' }),
    ).rejects.toMatchObject({
      code: 'token_invalid',
      status: 401,
      detail: 'Session network fingerprint changed, please login again',
    })
  })

  test('relays the dedicated bearer through Chromium just like the sign-in page', async () => {
    const calls = stubBridge({ status: 200, body: '{"data":{"id":7,"username":"gateway-user","quota":500000}}' })
    const service = new EchoFlowApiService()

    await service.setCredential('dedicated', {
      kind: 'bearer',
      userId: '7',
      accessToken: 'eyJhbGciOi.dedicated-token.sig',
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('http://127.0.0.1:4567/fetch')
    expect(calls[0]?.payload).toMatchObject({
      url: 'https://expapi.echoflowai.cc/api/v1/auth/me',
      method: 'GET',
    })
  })

  test('leaves management-token credentials on the direct path', async () => {
    stubBridge({ status: 200, body: '{"success":true,"data":{"items":[]}}' })
    const direct: { url: string; authorization: string | null }[] = []
    const inner = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).endsWith('/fetch')) {
        direct.push({ url: String(input), authorization: new Headers(init?.headers).get('authorization') })
        return Response.json({ success: true, data: { items: [] } })
      }
      return inner(input, init)
    }) as typeof fetch
    const service = new EchoFlowApiService()

    await service.listTokens('851842', 'management-token')

    expect(direct).toEqual([{ url: 'https://api.echoflowai.cc/api/token/?page=1&page_size=100', authorization: 'management-token' }])
  })
})

function stubGateway() {
  const calls: { url: string; headers: Headers }[] = []
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, headers: new Headers(init?.headers) })
    if (url.endsWith('/api/v1/auth/me')) {
      return Response.json({
        data: { id: 7, username: 'gateway-user', quota: 500_000, group: 'default' },
      })
    }
    return Response.json({ success: true, data: { items: [] } })
  }) as typeof fetch
  return calls
}

describe('EchoFlowApiService dedicated bearer accounts', () => {
  test('reads the dedicated account from the gateway with the bearer token', async () => {
    const calls = stubGateway()
    const service = new EchoFlowApiService()

    const account = await service.setCredential('dedicated', {
      kind: 'bearer',
      userId: '7',
      accessToken: 'eyJhbGciOi.dedicated-token.sig',
    })

    expect(account).toMatchObject({ userId: '7', username: 'gateway-user', endpoint: 'dedicated', live: true })
    expect(calls.map(call => call.url).sort()).toEqual(['https://expapi.echoflowai.cc/api/status', 'https://expapi.echoflowai.cc/api/v1/auth/me'])
    expect(calls.find(call => call.url.endsWith('/auth/me'))?.headers.get('authorization')).toBe('Bearer eyJhbGciOi.dedicated-token.sig')

    const raw = await readAccountFile()
    expect(raw).toContain('"credential": "bearer"')
    expect(raw).not.toContain('dedicated-token')
  })

  test('lists call tokens from the dedicated keys endpoint on refresh', async () => {
    // The dedicated gateway does have a call-token list — under /api/v1/keys,
    // not the main site's /api/token/. This test replaces the old one that
    // asserted "no token list", which is what made create look successful
    // while the UI showed an empty token list.
    const calls = stubGateway()
    const service = new EchoFlowApiService()
    await service.setCredential('dedicated', {
      kind: 'bearer',
      userId: '7',
      accessToken: 'eyJhbGciOi.dedicated-token.sig',
    })
    calls.length = 0

    const account = await service.refreshAccount('dedicated')

    expect(account).toMatchObject({ userId: '7', endpoint: 'dedicated', live: true })
    expect(calls.map(call => call.url)).toEqual([
      'https://expapi.echoflowai.cc/api/v1/auth/me',
      'https://expapi.echoflowai.cc/api/v1/keys?page=1&page_size=100',
    ])
  })

  test('keeps the dedicated create key when the list omits it', async () => {
    let created = false
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.endsWith('/api/v1/auth/me')) return Response.json({ data: { id: 7, username: 'gateway-user', quota: 500_000 } })
      if (url.endsWith('/api/v1/groups/available')) return Response.json({ data: [{ id: 3, name: 'default' }] })
      if (url.endsWith('/api/v1/keys') && method === 'POST') {
        created = true
        return Response.json({ data: { id: 11, name: 'echoflow-code', key: 'sk-dedicated-created' } })
      }
      if (url.includes('/api/v1/keys?')) return Response.json({ data: { items: created ? [{ id: 11, name: 'echoflow-code' }] : [] } })
      return Response.json({ data: {} })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('dedicated', { kind: 'bearer', userId: '7', accessToken: 'dedicated-token' })

    await service.createAccountToken('dedicated')

    await expect(service.selectAccountToken('dedicated', '11')).resolves.toMatchObject({
      key: 'sk-dedicated-created',
    })
  })

  test('creates a dedicated call token at the keys endpoint with a group', async () => {
    // sub2api's key resource lives at /api/v1/keys and rejects a create
    // without a group_id; /api/token/ is a 404 there.
    const calls: { url: string; method: string; body: unknown }[] = []
    let created = false
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
      if (url.endsWith('/api/v1/auth/me')) {
        return Response.json({ data: { id: 7, username: 'gateway-user', quota: 500_000 } })
      }
      if (url.endsWith('/api/v1/groups/available')) {
        return Response.json({ data: [{ id: 3, name: 'default' }] })
      }
      if (url.endsWith('/api/v1/keys') && method === 'POST') {
        created = true
        return Response.json({ data: { id: 11, name: 'echoflow-code', key: 'sk-dedicated' } })
      }
      if (url.includes('/api/v1/keys?')) {
        return Response.json({
          data: {
            items: created ? [{ id: 11, name: 'echoflow-code', key: 'sk-dedicated', status: 'active' }] : [],
            total: created ? 1 : 0,
            pages: 1,
          },
        })
      }
      return Response.json({ data: {} })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('dedicated', {
      kind: 'bearer',
      userId: '7',
      accessToken: 'eyJhbGciOi.dedicated-token.sig',
    })

    const account = await service.createAccountToken('dedicated', 'echoflow-code')

    const post = calls.find((call) => call.url.endsWith('/api/v1/keys') && call.method === 'POST')
    expect(post && post.body).toEqual({ name: 'echoflow-code', group_id: 3 })
    expect(account.tokens?.map((token) => token.name)).toEqual(['echoflow-code'])
  })

  test('rejects a bearer credential for the main site', async () => {
    stubSite()
    const service = new EchoFlowApiService()

    await expect(
      service.setCredential('main', { kind: 'bearer', userId: '7', accessToken: 'gateway-token' }),
    ).rejects.toMatchObject({ code: 'token_invalid' })
  })

  test('rejects a dedicated 200 refusal envelope instead of creating a live account', async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      if (String(input).endsWith('/api/v1/auth/me')) {
        return Response.json({ success: false, message: 'sign-in required' })
      }
      return Response.json({ data: { items: [] } })
    }) as typeof fetch
    const service = new EchoFlowApiService()

    await expect(service.setCredential('dedicated', {
      kind: 'bearer',
      userId: '7',
      accessToken: 'eyJhbGciOi.dedicated-token.sig',
    })).rejects.toMatchObject({
      code: 'service_unavailable',
      detail: 'sign-in required',
    })
  })
})

describe('EchoFlowApiService route selection', () => {
  // A route belongs to the gateway, not to the credential. Keying the paths on
  // `credential.kind` sent a management token bound to the dedicated gateway to
  // `/api/user/self` and `/api/token/`, which 404 there.
  test('sends a dedicated management token down the dedicated account routes', async () => {
    // Accepts either gateway's envelope so this test asserts routing only.
    const calls: string[] = []
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${String(input)}`)
      return Response.json({ success: true, data: { id: 7, username: 'gateway-user', quota: 500_000, items: [] } })
    }) as typeof fetch
    const service = new EchoFlowApiService()

    await service.setCredential('dedicated', {
      kind: 'token',
      userId: '7',
      managementToken: 'eyJhbGciOi.dedicated-token.sig',
    })

    expect(calls).toHaveLength(3)
    expect(calls).toContain('GET https://expapi.echoflowai.cc/api/v1/auth/me')
    expect(calls).toContain('GET https://expapi.echoflowai.cc/api/v1/keys?page=1&page_size=100')
    expect(calls).toContain('GET https://expapi.echoflowai.cc/api/status')
  })

  test('creates a dedicated call token for a management-token credential too', async () => {
    const calls: string[] = []
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push(`${method} ${String(input)}`)
      if (String(input).endsWith('/api/v1/auth/me')) {
        return Response.json({ data: { id: 7, username: 'gateway-user', quota: 500_000 } })
      }
      if (String(input).endsWith('/api/v1/groups/available')) {
        return Response.json({ data: [{ id: 3, name: 'default' }] })
      }
      return Response.json({ data: { items: [] } })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('dedicated', {
      kind: 'token',
      userId: '7',
      managementToken: 'eyJhbGciOi.dedicated-token.sig',
    })
    calls.length = 0

    await service.createAccountToken('dedicated').catch(() => {})

    expect(calls.some((call) => call.includes('/api/token/'))).toBe(false)
    expect(calls).toContain('POST https://expapi.echoflowai.cc/api/v1/keys')
  })

  test('keeps the gateway reason when the group list is refused', async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/v1/auth/me')) {
        return Response.json({ data: { id: 7, username: 'gateway-user', quota: 500_000 } })
      }
      if (url.endsWith('/api/v1/groups/available')) {
        return Response.json({ success: false, message: 'sign-in required' })
      }
      return Response.json({ data: { items: [] } })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('dedicated', {
      kind: 'bearer',
      userId: '7',
      accessToken: 'eyJhbGciOi.dedicated-token.sig',
    })

    await expect(service.createAccountToken('dedicated')).rejects.toMatchObject({
      code: 'invalid_response',
      detail: 'sign-in required',
    })
  })

  test('says the created token never showed up in the gateway list', async () => {
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.endsWith('/api/v1/auth/me')) {
        return Response.json({ data: { id: 7, username: 'gateway-user', quota: 500_000 } })
      }
      if (url.endsWith('/api/v1/groups/available')) {
        return Response.json({ data: [{ id: 3, name: 'default' }] })
      }
      if (url.endsWith('/api/v1/keys') && method === 'POST') {
        return Response.json({ data: { id: 11, name: 'echoflow-code' } })
      }
      return Response.json({ data: { items: [] } })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('dedicated', {
      kind: 'bearer',
      userId: '7',
      accessToken: 'eyJhbGciOi.dedicated-token.sig',
    })

    const error = await service.createAccountToken('dedicated').catch((thrown: unknown) => thrown)
    expect(error).toMatchObject({ code: 'invalid_response' })
    expect(String((error as { detail?: string }).detail)).toContain('not present')
  })

  test('surfaces the gateway refusal when the token list is refused', async () => {
    globalThis.fetch = mock(async () => Response.json({ success: false, message: 'sign-in required' })) as typeof fetch
    const service = new EchoFlowApiService()

    await expect(service.listTokens('7', 'eyJhbGciOi.dedicated-token.sig')).rejects.toMatchObject({
      code: 'invalid_response',
      detail: 'sign-in required',
    })
  })
})

describe('EchoFlowApiService list pagination', () => {
  // Both gateways number list pages from one using `page` and `page_size`.
  test('reads the main call-token list starting at page one', async () => {
    const urls: string[] = []
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      urls.push(String(input))
      return Response.json({ success: true, data: { items: [] } })
    }) as typeof fetch

    await new EchoFlowApiService().listTokens('7', 'eyJhbGciOi.dedicated-token.sig')

    expect(urls[0]).toBe('https://api.echoflowai.cc/api/token/?page=1&page_size=100')
  })

  test('reads the dedicated call-token list starting at page one', async () => {
    const urls: string[] = []
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      urls.push(String(input))
      return Response.json({ success: true, data: { items: [] } })
    }) as typeof fetch

    await new EchoFlowApiService().listTokens('7', 'eyJhbGciOi.dedicated-token.sig', 'dedicated')

    expect(urls[0]).toBe('https://expapi.echoflowai.cc/api/v1/keys?page=1&page_size=100')
  })

  // A refused page with no reason is still a refusal, not an empty list.
  test('throws when a list page is refused without a reason', async () => {
    globalThis.fetch = mock(async () => Response.json({ success: false })) as typeof fetch

    await expect(new EchoFlowApiService().listTokens('7', 'eyJhbGciOi.dedicated-token.sig')).rejects.toMatchObject({
      code: 'invalid_response',
    })
  })
})

describe('EchoFlowApiService call token visibility', () => {
  test('masks legacy ids and names independently and rejects stored placeholder keys', async () => {
    const file = path.join(temporaryConfigDir, 'echoflow-code', 'echoflow-account.json')
    await fs.mkdir(path.dirname(file))
    const secret = 'sk-private-legacy-9876'
    const tokens = [
      { id: secret.slice(3), name: secret, key: secret },
      { id: '7', name: 'sk-secret-name', key: 'secret-name' },
      { id: 'sk-keyless-old', name: 'old' },
      { id: '8', name: 'masked', key: 'sk-abcd****1234' },
      { id: '9', name: 'empty', key: 'sk-' },
    ]
    await fs.writeFile(file, JSON.stringify({ userId: '1', managementToken: 'fixture', tokens }))
    const service = new EchoFlowApiService()
    const account = await service.getAccount()
    for (const value of [secret.slice(3), 'secret-name', 'sk-keyless-old']) {
      expect(JSON.stringify(account)).not.toContain(value)
    }
    const id = account!.tokens![0]!.id
    expect(id).toMatch(/^local-/)
    await expect(service.selectAccountToken('main', id, '1')).resolves.toMatchObject({ id, name: id, key: secret })
    for (const token of account!.tokens!.slice(2)) {
      expect(token.keyPreview).toBe('')
      await expect(service.selectAccountToken('main', token.id)).rejects.toMatchObject({
        code: 'token_invalid', detail: expect.stringContaining('no stored key'),
      })
    }
    globalThis.fetch = (async url => Response.json({
      success: true, data: String(url).endsWith('/self') ? { id: 1 } : [{ key: secret }],
    })) as typeof fetch
    expect((await service.refreshAccount()).tokens?.[0]?.id).toBe(id)
  })

  test('rejects a management credential for a different reported account before listing tokens', async () => {
    const gateway = mock(async () => Response.json({ success: true, data: { id: 2, items: [] } }))
    globalThis.fetch = Object.assign(gateway, { preconnect: originalFetch.preconnect })
    const service = new EchoFlowApiService()
    await expect(service.bindAccount('1', 'credential')).rejects.toMatchObject({ code: 'token_invalid' })
    expect(gateway).toHaveBeenCalledTimes(1)
    expect(await service.getAccount()).toBeNull()
  })

  test('invalidates rejected management credentials on list failure without losing stored call keys', async () => {
    const service = new EchoFlowApiService()
    let rejected = false
    globalThis.fetch = (async url => {
      if (String(url).endsWith('/self')) return Response.json({ success: true, data: { id: 1 } })
      if (rejected) return Response.json({ success: false, message: 'expired token' })
      return Response.json({ success: true, data: [{ id: 5, name: 'desk', key: 'sk-remember-me' }] })
    }) as typeof fetch
    await service.bindAccount('1', 'credential')
    rejected = true
    await expect(service.refreshAccount()).rejects.toMatchObject({ code: 'token_invalid' })
    expect((await service.getAccount())?.live).toBe(false)
    await expect(service.selectAccountToken('main', '5', '1')).rejects.toMatchObject({ code: 'token_invalid' })
    await expect(service.createAccountToken()).rejects.toMatchObject({ code: 'token_invalid' })
    expect(await readAccountFile()).toContain('sk-remember-me')
    rejected = false
    expect((await service.bindAccount('1', 'renewed')).live).toBe(true)
  })

  test('preserves the last good token list when a refreshed response has no list', async () => {
    const service = new EchoFlowApiService()
    let listing: unknown = [{ id: 5, key: 'sk-remember-me' }]
    globalThis.fetch = (async url => Response.json({
      success: true, data: String(url).endsWith('/self') ? { id: 1 } : listing,
    })) as typeof fetch
    await service.bindAccount('1', 'credential')
    listing = { missing: true }
    await expect(service.refreshAccount()).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(service.selectAccountToken('main', '5', '1')).resolves.toMatchObject({ key: 'sk-remember-me' })
  })

  // The gateway hands the key out once, at create time. Its token list carries
  // the name and id but no key, so a list entry has to survive without one —
  // dropping it made every list look empty and the account read "no tokens".
  test('keeps a listed call token that carries no key', async () => {
    globalThis.fetch = mock(async () => Response.json({
      success: true,
      data: { items: [{ id: 11, name: 'echoflow-code' }] },
    })) as typeof fetch

    const tokens = await new EchoFlowApiService().listTokens('7', 'eyJhbGciOi.dedicated-token.sig')

    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toMatchObject({ id: '11', name: 'echoflow-code' })
    expect(tokens[0]?.key).toBeUndefined()
  })

  test('does not expose a fake preview for a keyless listed token', async () => {
    globalThis.fetch = mock(async () => Response.json({
      success: true,
      data: { items: [{ id: 11, name: 'echoflow-code' }] },
    })) as typeof fetch

    const service = new EchoFlowApiService()
    await service.setCredential('dedicated', {
      kind: 'token', userId: '7', managementToken: 'dedicated-token',
    })
    const account = await service.refreshAccount('dedicated')

    expect(account.tokens?.[0]?.keyPreview).toBe('')
  })

  test('keeps the key the gateway hands out at create time', async () => {
    const created = 'sk-live-key'
    let lastCreatedName = ''
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.endsWith('/api/user/self')) {
        return Response.json({ success: true, data: { quota: 500_000, group: 'default', username: 'echo' } })
      }
      if (url.endsWith('/api/token/') && method === 'POST') {
        lastCreatedName = typeof init?.body === 'string' ? (JSON.parse(init.body) as { name?: string }).name ?? '' : ''
        return Response.json({ success: true, data: created })
      }
      return Response.json({ success: true, data: { items: [{ id: 11, name: lastCreatedName }] } })
    }) as typeof fetch

    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'token', userId: '7', managementToken: 'eyJhbGciOi.dedicated-token.sig' })

    const account = await service.createAccountToken('main')
    const deviceName = account.tokens?.[0]?.name ?? ''

    // The key never leaves the server (the public account only carries a
    // preview), but it has to be stored so a provider can use the token.
    expect(deviceName).toMatch(/^echoflow-desktop-[0-9a-f]{6}$/)
    expect(account.tokens?.[0]).not.toHaveProperty('key')
    await expect(service.selectAccountToken('main', '11')).resolves.toMatchObject({ name: deviceName, key: created })
  })
})

describe('EchoFlowApiService token key lifecycle', () => {
  const credential = { kind: 'token' as const, userId: '7', managementToken: 'eyJhbGciOi.dedicated-token.sig' }

  function tokenGateway(listed: () => unknown[], created: () => string) {
    let lastName = 'echoflow-code'
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.endsWith('/api/user/self')) {
        const userId = new Headers(init?.headers).get('new-api-user')
        return Response.json({
          success: true,
          data: { ...(userId ? { id: userId } : {}), quota: 500_000, group: 'default', username: 'echo' },
        })
      }
      if (url.endsWith('/api/token/') && method === 'POST') {
        lastName = typeof init?.body === 'string' ? (JSON.parse(init.body) as { name?: string }).name ?? 'echoflow-code' : 'echoflow-code'
        return Response.json({ success: true, data: created() })
      }
      const items = listed().map((item) => item && typeof item === 'object' && (item as { name?: string }).name === 'echoflow-code'
        ? { ...(item as object), name: lastName } : item)
      return Response.json({ success: true, data: { items } })
    }) as typeof fetch
  }

  test('reports missing create keys and never attaches a known new id to an older namesake', async () => {
    const service = new EchoFlowApiService()
    let data: unknown = { id: 11, key: 'sk-***' }
    globalThis.fetch = (async (url, init) => {
      if (String(url).endsWith('/self')) return Response.json({ success: true, data: { id: 7 } })
      return Response.json({ success: true, data: init?.method === 'POST' ? data : [{ id: 11, name: 'desk' }] })
    }) as typeof fetch
    await service.setCredential('main', credential)
    await expect(service.createAccountToken('main', 'desk')).rejects.toMatchObject({
      code: 'invalid_response', detail: expect.stringContaining('key'),
    })
    data = { id: 12, key: 'sk-once' }
    await service.createAccountToken('main', 'desk')
    await expect(service.selectAccountToken('main', '11')).rejects.toMatchObject({ code: 'token_invalid' })
    await expect(service.selectAccountToken('main', '12')).resolves.toMatchObject({ key: 'sk-once' })
  })

  test('a refresh started before create cannot erase the new one-time key', async () => {
    const service = new EchoFlowApiService()
    tokenGateway(() => [], () => 'sk-once')
    await service.setCredential('main', credential)
    const started = Promise.withResolvers<void>()
    const delayed = Promise.withResolvers<Response>()
    let created = false
    globalThis.fetch = (async (url, init) => {
      if (String(url).endsWith('/self')) return Response.json({ success: true, data: { id: 7 } })
      if (init?.method === 'POST') {
        created = true
        return Response.json({ success: true, data: { id: 9, key: 'sk-once' } })
      }
      if (created) return Response.json({ success: true, data: [{ id: 9, name: 'desk' }] })
      started.resolve()
      return delayed.promise
    }) as typeof fetch
    const refreshing = service.refreshAccount()
    await started.promise
    try {
      await service.createAccountToken('main', 'desk')
    } finally {
      delayed.resolve(Response.json({ success: true, data: [] }))
    }
    expect((await refreshing).tokens?.[0]?.id).toBe('9')
    await expect(service.selectAccountToken('main', '9')).resolves.toMatchObject({ key: 'sk-once' })
  })

  test('a later refresh can still disable a token when the earlier refresh finishes first', async () => {
    tokenGateway(() => [], () => 'sk-unused')
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    const first = Promise.withResolvers<Response>()
    const second = Promise.withResolvers<Response>()
    const ready = Promise.withResolvers<void>()
    let lists = 0
    globalThis.fetch = (async url => {
      if (String(url).endsWith('/self')) return Response.json({ success: true, data: { id: 7 } })
      if (++lists === 1) return first.promise
      ready.resolve()
      return second.promise
    }) as typeof fetch
    const earlier = service.refreshAccount()
    const later = service.refreshAccount()
    await ready.promise
    first.resolve(Response.json({ success: true, data: [{ id: 9, key: 'sk-fixture', status: 1 }] }))
    await earlier
    second.resolve(Response.json({ success: true, data: [{ id: 9, status: 2 }] }))
    expect((await later).tokens?.[0]?.status).toBe('2')
    await expect(service.selectAccountToken('main', '9')).rejects.toMatchObject({ code: 'token_invalid' })
  })

  test('preserves the one-time key but marks the account offline on a rejected post-create list', async () => {
    const service = new EchoFlowApiService()
    tokenGateway(() => [], () => 'sk-once')
    await service.setCredential('main', credential)
    globalThis.fetch = (async (_url, init) => init?.method === 'POST'
      ? Response.json({ success: true, data: { id: 9, key: 'sk-once' } })
      : Response.json({ message: 'expired token' }, { status: 401 })) as typeof fetch
    const created = await service.createAccountToken('main', 'desk')
    expect(created.live).toBe(false)
    expect((await service.getAccount())?.live).toBe(false)
    expect(await readAccountFile()).toContain('sk-once')
    expect(JSON.stringify(created)).not.toContain('sk-once')
  })

  test('refuses a listed token the gateway never keyed instead of sending sk-', async () => {
    tokenGateway(() => [{ id: 11, name: 'echoflow-code' }], () => 'sk-unused')
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)

    const error = await service.selectAccountToken('main', '11').catch((thrown: unknown) => thrown)

    expect(error).toMatchObject({ code: 'token_invalid' })
    expect(String((error as { detail?: string }).detail)).toContain('create a new token')
  })

  test('keeps a stored key when re-signing in refreshes the keyless gateway list', async () => {
    tokenGateway(() => [{ id: 11, name: 'echoflow-code' }], () => 'sk-live-key')
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await service.createAccountToken('main')

    await service.setCredential('main', credential)

    await expect(service.selectAccountToken('main', '11')).resolves.toMatchObject({ key: 'sk-live-key' })
  })

  test('keeps a stored key when a management token is bound again', async () => {
    tokenGateway(() => [{ id: 11, name: 'echoflow-code' }], () => 'sk-live-key')
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await service.createAccountToken('main')

    await service.bindAccount('7', 'eyJhbGciOi.dedicated-token.sig', 'main')

    await expect(service.selectAccountToken('main', '11')).resolves.toMatchObject({ key: 'sk-live-key' })
  })

  test('does not carry one account user’s token key into another user’s list', async () => {
    tokenGateway(() => [{ id: 11, name: 'echoflow-code' }], () => 'sk-user-a')
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await service.createAccountToken('main')

    await service.setCredential('main', { ...credential, userId: '8' })

    await expect(service.selectAccountToken('main', '11')).rejects.toMatchObject({ code: 'token_invalid' })
  })

  test('keeps a stored key when the same site session is restored', async () => {
    tokenGateway(() => [{ id: 11, name: 'echoflow-code' }], () => 'sk-live-key')
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await service.createAccountToken('main')

    await service.setCredential('main', { kind: 'session', userId: '7', cookie: 'session=live' })

    await expect(service.selectAccountToken('main', '11')).resolves.toMatchObject({ key: 'sk-live-key' })
  })

  test('drops the saved key when a different site user is restored', async () => {
    tokenGateway(() => [{ id: 11, name: 'echoflow-code' }], () => 'sk-user-a')
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await service.createAccountToken('main')

    await service.setCredential('main', { kind: 'session', userId: '8', cookie: 'session=other' })

    await expect(service.selectAccountToken('main', '11')).rejects.toMatchObject({ code: 'token_invalid' })
  })

  test('creates a token from the stored management token after a restart', async () => {
    tokenGateway(() => [{ id: 11, name: 'echoflow-code' }], () => 'sk-after-restart')
    const before = new EchoFlowApiService()
    await before.setCredential('main', credential)

    const after = new EchoFlowApiService()

    const account = await after.createAccountToken('main')

    expect(account.tokens?.some((token) => /^echoflow-desktop-[0-9a-f]{6}$/.test(token.name))).toBe(true)
    await expect(after.selectAccountToken('main', '11')).resolves.toMatchObject({ key: 'sk-after-restart' })
  })

  test('keeps the created key when the token list fails right after create', async () => {
    let lists = 0
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/user/self')) {
        return Response.json({ success: true, data: { quota: 500_000, group: 'default', username: 'echo' } })
      }
      if (url.includes('/api/token/') && (init?.method ?? 'GET') === 'POST') {
        return Response.json({ success: true, data: 'sk-one-shot' })
      }
      if (url.endsWith('/api/status')) return Response.json({ success: true, data: {} })
      lists += 1
      if (lists === 1) return Response.json({ success: true, data: { items: [] } })
      return Response.json({ success: false, message: 'list unavailable' }, { status: 503 })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)

    const account = await service.createAccountToken('main')

    expect(account.tokens?.some((token) => /^echoflow-desktop-[0-9a-f]{6}$/.test(token.name))).toBe(true)
    const deviceName = account.tokens?.find((token) => /^echoflow-desktop-/.test(token.name))!.name
    await expect(service.selectAccountToken('main', `created:${deviceName}`)).resolves.toMatchObject({ key: 'sk-one-shot' })
  })

  test('reattaches a synthetic created token when its real id appears later', async () => {
    let listed: unknown[] = []
    tokenGateway(() => listed, () => 'sk-late-listed')
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await service.createAccountToken('main')

    listed = [{ id: 12, name: 'echoflow-code' }]
    await service.refreshAccount('main')

    await expect(service.selectAccountToken('main', '12')).resolves.toMatchObject({ key: 'sk-late-listed' })
  })

  test('does not move a newly created key onto an older same-named token', async () => {
    const listed = [{ id: 11, name: 'echoflow-code' }]
    let created = 'sk-first'
    tokenGateway(() => listed, () => created)
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await service.createAccountToken('main')

    // The gateway now has a second token, but its list still shows only the
    // older one — the new key must not overwrite the older token's key.
    created = 'sk-second'
    const account = await service.createAccountToken('main')

    await expect(service.selectAccountToken('main', '11')).resolves.toMatchObject({ key: 'sk-first' })
    expect(account.tokens?.some((token) => token.id.startsWith('created:echoflow-desktop-'))).toBe(true)
    const synthetic = account.tokens!.find((token) => token.id.startsWith('created:echoflow-desktop-'))!
    await expect(service.selectAccountToken('main', synthetic.id)).resolves.toMatchObject({ key: 'sk-second' })
  })

  test('does not overwrite an existing same-named token with a newly created key', async () => {
    let listed = [{ id: 11, name: 'echoflow-code' }]
    let created = 'sk-first'
    tokenGateway(() => listed, () => created)
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await service.createAccountToken('main')

    listed = [{ id: 11, name: 'echoflow-code' }, { id: 12, name: 'echoflow-code' }]
    created = 'sk-second'
    await service.createAccountToken('main')

    await expect(service.selectAccountToken('main', '11')).resolves.toMatchObject({ key: 'sk-first' })
    await expect(service.selectAccountToken('main', '12')).rejects.toMatchObject({ code: 'token_invalid' })
  })
})

describe('EchoFlowApiService currency and pagination alignment', () => {
  test('converts quota using /api/status currency_type and rate, and formats token remainQuotaText', async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/status')) {
        return Response.json({ success: true, data: { currency_type: 'CNY', quota_per_unit: 500000, usd_exchange_rate: 7.2 } })
      }
      if (url.endsWith('/api/user/self')) {
        return Response.json({ success: true, data: { id: 851842, username: 'u', quota: 500000, group: 'default' } })
      }
      return Response.json({ success: true, data: { items: [{ id: 9, name: 'k', remain_quota: 250000 }], total: 1 } })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=c' })
    const account = await service.refreshAccount('main')
    expect(account.balance).toBeCloseTo(7.2)
    expect(account.currencySymbol).toBe('¥')
    expect(account.currencyTokens).toBe(false)
    expect(account.tokens?.[0]?.remainQuotaText).toBe('¥3.60')
  })

  test('supports TOKENS currency without currency formatting and defaults to USD on status failure', async () => {
    let statusMode: 'tokens' | 'fail' = 'tokens'
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/status')) {
        if (statusMode === 'fail') throw new Error('network down')
        return Response.json({ success: true, data: { currency_type: 'TOKENS', quota_per_unit: 1000000 } })
      }
      if (url.endsWith('/api/user/self')) {
        return Response.json({ success: true, data: { id: 851842, username: 'u', quota: 2500000, group: 'default' } })
      }
      return Response.json({ success: true, data: { items: [] } })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=c' })
    const a1 = await service.refreshAccount('main')
    expect(a1.balance).toBe(2500000)
    expect(a1.currencyTokens).toBe(true)
    statusMode = 'fail'
    const s2 = new EchoFlowApiService()
    await s2.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=c' })
    const a2 = await s2.refreshAccount('main')
    expect(a2.currencySymbol).toBe('$')
    expect(a2.balance).toBe(5)
  })

  test('stops paginating when total is reached even if the page is full', async () => {
    const urls: string[] = []
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      urls.push(String(input))
      return Response.json({ success: true, data: { items: Array.from({ length: 100 }, (_, i) => ({ id: i + 1, name: 'k' })), total: 100 } })
    }) as typeof fetch
    const tokens = await new EchoFlowApiService().listTokens('1', 'mgmt')
    expect(tokens).toHaveLength(100)
    expect(urls).toEqual(['https://api.echoflowai.cc/api/token/?page=1&page_size=100'])
  })
})

describe('EchoFlowApiService stage 4B token binding, health and batch management', () => {
  const credential = { kind: 'token' as const, userId: '7', managementToken: 'mgmt-token-xyz' }

  function stubWithTokens(tokens: unknown[], overrides?: (url: string, init?: RequestInit) => Response | undefined) {
    const calls: { url: string; init?: RequestInit }[] = []
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      const custom = overrides?.(url, init)
      if (custom) return custom
      if (url.endsWith('/api/user/self')) return Response.json({ success: true, data: { id: 7, username: 'u', quota: 500_000 } })
      if (url.endsWith('/api/status')) return Response.json({ success: true, data: {} })
      if (url.endsWith('/api/token/') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { name: string }
        return Response.json({ success: true, data: { id: 99, name: body.name, key: 'sk-new-device-key-123456' } })
      }
      if (url.includes('/api/token/?')) {
        return Response.json({ success: true, data: { items: tokens, total: tokens.length } })
      }
      return Response.json({ success: true })
    }) as typeof fetch
    return calls
  }

  test('classifies token key health valid / invalid / unknown', async () => {
    let mode = 'valid'
    globalThis.fetch = mock(async () => {
      if (mode === 'valid') return Response.json({ success: true, data: { name: 'desk' } })
      if (mode === '401') return Response.json({ message: 'unauthorized' }, { status: 401 })
      if (mode === '403') return Response.json({ message: 'forbidden' }, { status: 403 })
      if (mode === '500') return Response.json({ message: 'boom' }, { status: 500 })
      if (mode === '429') return Response.json({ message: 'rate limit' }, { status: 429 })
      if (mode === 'network') throw new Error('offline')
      return Response.json({ success: false, message: 'token is invalid' })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    expect(await service.probeTokenKeyHealth('main', 'sk-abc')).toBe('valid')
    mode = '401'; expect(await service.probeTokenKeyHealth('main', 'sk-abc')).toBe('invalid')
    mode = '403'; expect(await service.probeTokenKeyHealth('main', 'sk-abc')).toBe('invalid')
    mode = '500'; expect(await service.probeTokenKeyHealth('main', 'sk-abc')).toBe('unknown')
    mode = '429'; expect(await service.probeTokenKeyHealth('main', 'sk-abc')).toBe('unknown')
    mode = 'network'; expect(await service.probeTokenKeyHealth('main', 'sk-abc')).toBe('unknown')
    mode = 'envelope'; expect(await service.probeTokenKeyHealth('main', 'sk-abc')).toBe('invalid')
  })

  test('reuses unknown health without creating or deleting', async () => {
    const tokens = [
      { id: 11, name: 'user-own-key', status: '1', key: 'sk-stored-user-key-123456' },
      { id: 12, name: 'echoflow-desktop-a1b2c3', status: '1', key: 'sk-stored-device-key-123456' },
    ]
    let unknownProbes = 0
    const calls = stubWithTokens(tokens, (url) => {
      if (url.endsWith('/api/usage/token/')) { unknownProbes++; return Response.json({ message: 'down' }, { status: 500 }) }
      return undefined
    })
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    const reused = await service.getOrPrepareDeviceToken('main', { createIfNeeded: true })
    expect(unknownProbes).toBe(1)
    expect(calls.filter(c => c.init?.method === 'POST')).toHaveLength(0)
    expect(calls.filter(c => c.init?.method === 'DELETE')).toHaveLength(0)
    expect(reused.id).toBe('12')
  })

  test('creates device-named key only when all known keys are invalid and never deletes current or non-prefix keys', async () => {
    const tokens = [
      { id: 11, name: 'user-key', status: '1' },
      { id: 12, name: `${'echoflow-desktop-'}${'a1b2c3'}-stale`, status: '2' },
    ]
    const devicePrefixName = (await import('./echoflowApiService.js')).deviceTokenName()
    tokens.push({ id: 13, name: devicePrefixName + '-old', status: '2' })
    const calls: { url: string; method: string }[] = []
    let createdDone = false
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push({ url, method })
      if (url.endsWith('/api/usage/token/')) return Response.json({ message: 'unauthorized' }, { status: 401 })
      if (url.endsWith('/api/token/') && method === 'POST') {
        createdDone = true
        return Response.json({ success: true, data: { id: 14, key: 'sk-fresh-device-key-abcdefgh' } })
      }
      if (url.endsWith('/api/token/13') && method === 'DELETE') return Response.json({ success: true })
      if (url.endsWith('/api/user/self')) return Response.json({ success: true, data: { id: 7 } })
      if (url.includes('/api/token/?')) {
        const items = createdDone
          ? [...tokens, { id: 14, name: devicePrefixName, key: '', status: '1' }]
          : tokens
        return Response.json({ success: true, data: { items, total: items.length } })
      }
      return Response.json({ success: true, data: {} })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    const created = await service.getOrPrepareDeviceToken('main', { createIfNeeded: true })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(created.key).toBe('sk-fresh-device-key-abcdefgh')
    const posts = calls.filter(c => c.method === 'POST' && c.url.endsWith('/api/token/'))
    expect(posts).toHaveLength(1)
    const deletes = calls.filter(c => c.method === 'DELETE')
    expect(deletes.every(d => d.url.endsWith('/api/token/13'))).toBe(true)
    expect(deletes.some(d => d.url.includes('/14') || d.url.includes('/11'))).toBe(false)
  })

  test('fails closed when device-token creation returns no usable key', async () => {
    const deviceName = (await import('./echoflowApiService.js')).deviceTokenName()
    let createdDone = false
    const calls: { url: string; method: string }[] = []
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push({ url, method })
      if (url.endsWith('/api/usage/token/')) return Response.json({ message: 'unauthorized' }, { status: 401 })
      if (url.endsWith('/api/token/') && method === 'POST') {
        createdDone = true
        return Response.json({ success: true, data: { id: 15, name: deviceName } })
      }
      if (url.endsWith('/api/user/self')) return Response.json({ success: true, data: { id: 7 } })
      if (url.includes('/api/token/?')) {
        const items = createdDone ? [{ id: 15, name: deviceName, key: '', status: '1' }] : []
        return Response.json({ success: true, data: { items, total: items.length } })
      }
      return Response.json({ success: true, data: {} })
    }) as typeof fetch

    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await expect(service.getOrPrepareDeviceToken('main', { createIfNeeded: true })).rejects.toMatchObject({
      code: 'invalid_response',
      detail: 'the gateway did not provide a usable new key; check the token list before retrying',
    })
    expect(calls.some(call => call.url.includes('/api/token/7'))).toBe(false)
  })

  test('does not delete an exact-name device token with unknown status', async () => {
    const deviceName = (await import('./echoflowApiService.js')).deviceTokenName()
    const calls: { url: string; method: string }[] = []
    let createdDone = false
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push({ url, method })
      if (url.endsWith('/api/usage/token/')) return Response.json({ message: 'unauthorized' }, { status: 401 })
      if (url.endsWith('/api/token/') && method === 'POST') {
        createdDone = true
        return Response.json({ success: true, data: { id: 16, name: deviceName, key: 'sk-new-device-key-abcdef' } })
      }
      if (url.endsWith('/api/user/self')) return Response.json({ success: true, data: { id: 7 } })
      if (url.includes('/api/token/?')) {
        const items = createdDone
          ? [{ id: 16, name: deviceName, key: '', status: '1' }, { id: 17, name: deviceName, key: '', status: '' }]
          : [{ id: 17, name: deviceName, key: 'sk-old-device-key-abcdef', status: '' }]
        return Response.json({ success: true, data: { items, total: items.length } })
      }
      return Response.json({ success: true, data: {} })
    }) as typeof fetch

    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await service.getOrPrepareDeviceToken('main', { createIfNeeded: true })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(calls.some(call => call.method === 'DELETE')).toBe(false)
  })

  test('bindAccountTokenKey validates format, sends X-Token-Search header without key in URL, and rejects mismatches', async () => {
    let searchItems: unknown[] = [{ id: 11, name: 'masked', key: '', key_tail: 'abcd' }]
    let searchStatus = 200
    const pasted = 'sk-AbCdEf1234567890_xyz-tailabcd'
    const cleanPasted = pasted.replace(/^sk-/, '')
    const calls: { url: string; headers: Headers }[] = []
    stubWithTokens([{ id: 11, name: 'masked', status: '1' }], (url) => {
      if (url.includes('/api/token/search')) {
        if (searchStatus !== 200) return Response.json({ message: 'down' }, { status: searchStatus })
        return Response.json({ success: true, data: searchItems })
      }
      return undefined
    })
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      calls.push({ url, headers })
      if (url.includes('/api/token/search')) {
        if (searchStatus !== 200) return Response.json({ message: 'down' }, { status: searchStatus })
        return Response.json({ success: true, data: searchItems })
      }
      if (url.endsWith('/api/user/self')) return Response.json({ success: true, data: { id: 7 } })
      return Response.json({ success: true, data: { items: [{ id: 11, name: 'masked', status: '1', key: '' }], total: 1 } })
    }) as typeof fetch
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    await service.refreshAccount('main')

    await expect(service.bindAccountTokenKey('main', '11', 'too-short')).rejects.toMatchObject({ code: 'invalid_key_format' })
    searchItems = [{ id: 11, name: 'masked', key_tail: 'tailabcd' }]
    const bound = await service.bindAccountTokenKey('main', '11', pasted)
    expect(bound.keyPreview).toBeTruthy()
    const searchCall = calls.find(c => c.url.includes('/api/token/search'))!
    expect(searchCall.headers.get('x-token-search')).toBe(pasted)
    expect(searchCall.url).not.toContain(cleanPasted)
    expect(searchCall.url).not.toContain(pasted)

    searchItems = [{ id: 22, name: 'other', key_tail: 'tailabcd' }]
    await expect(service.bindAccountTokenKey('main', '11', pasted)).rejects.toMatchObject({ code: 'token_key_mismatch' })
    searchItems = [{ id: 11, name: 'a' }, { id: 11, name: 'b' }]
    await expect(service.bindAccountTokenKey('main', '11', pasted)).rejects.toMatchObject({ code: 'token_key_mismatch' })
    searchStatus = 503
    await expect(service.bindAccountTokenKey('main', '11', pasted)).rejects.toMatchObject({ code: 'service_unavailable' })
  })

  test('updateAccountTokens uses PUT /api/token/batch with whitelist and never PUT /api/token/', async () => {
    const puts: { url: string; body: Record<string, unknown> }[] = []
    stubWithTokens([{ id: 11, name: 'renamed', status: '1' }], (url, init) => {
      if (init?.method === 'PUT') puts.push({ url, body: JSON.parse(String(init.body)) })
      return undefined
    })
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    const tokens = await service.updateAccountTokens('main', {
      ids: ['11', '12'],
      updateFields: ['name', 'routing_priority', 'group_ids'],
      fields: { name: 'renamed', routingPriority: 'speed', groupIds: [2, 3] },
    })
    expect(puts).toHaveLength(1)
    expect(puts[0]!.url).toBe('https://api.echoflowai.cc/api/token/batch')
    expect(puts[0]!.body).toEqual({ ids: [11, 12], update_fields: ['name', 'routing_priority', 'group_ids'], name: 'renamed', routing_priority: 'speed', group_ids: [2, 3] })
    expect(tokens).toBeArray()
    await expect(service.updateAccountTokens('main', { ids: ['11'], updateFields: ['remain_quota'], fields: {} })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.updateAccountTokens('main', { ids: ['11'], updateFields: ['name'], fields: { name: 'x'.repeat(31) } })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.updateAccountTokens('main', { ids: ['11'], updateFields: ['routing_priority'], fields: { routingPriority: 'bogus' } })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  test('lists groups and caches token usage with group_by=token', async () => {
    let usageCalls = 0
    stubWithTokens([], (url) => {
      if (url.endsWith('/api/user/self/groups')) {
        return Response.json({ success: true, group_ids: { default: 1, vip: 2 }, ratios: { default: 1, vip: 1.5 }, descriptions: { default: '标准' }, availability: { default: { status: 1 } }, data: { default: '默认分组', vip: '会员分组' } })
      }
      if (url.includes('/api/data/self')) {
        usageCalls++
        return Response.json({ success: true, data: [{ token_name: 'desk', quota: 100 }, { token_name: 'desk', quota: 50 }, { token_name: 'other', quota: 20 }] })
      }
      return undefined
    })
    const service = new EchoFlowApiService()
    await service.setCredential('main', credential)
    const groups = await service.listAccountGroups('main')
    expect(groups.groups.map(g => g.name).sort()).toEqual(['default', 'vip'])
    expect(groups.groups.find(g => g.name === 'default')).toMatchObject({ id: 1, ratio: 1 })
    const u1 = await service.getAccountTokenUsage('main')
    const u2 = await service.getAccountTokenUsage('main')
    expect(u1.usage.desk).toBe(150)
    expect(u2.usage).toEqual(u1.usage)
    expect(usageCalls).toBe(1)
  })
})
