import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleEchoFlowApi } from '../api/echoflow.js'
import { handleApiRequest } from '../router.js'
import { ProviderService } from '../services/providerService.js'
import { EchoFlowApiService } from '../services/echoflowApiService.js'

let temporaryConfigDir: string
let previousConfigDir: string | undefined

beforeEach(async () => {
  temporaryConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'echoflow-api-test-'))
  previousConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = temporaryConfigDir
})

afterEach(async () => {
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  await fs.rm(temporaryConfigDir, { recursive: true, force: true })
})

function makeApiRequest(
  pathname: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: Record<string, unknown>,
) {
  const req = new Request(`http://localhost:3456${pathname}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const url = new URL(req.url)
  return { req, url, segments: url.pathname.split('/').filter(Boolean) }
}

function makeRequest(body: Record<string, unknown>) {
  return makeApiRequest('/api/echoflow/account', 'POST', body)
}

async function readStoredJson<T>(relativePath: string): Promise<T> {
  return JSON.parse(await fs.readFile(path.join(temporaryConfigDir, 'echoflow-code', relativePath), 'utf-8')) as T
}

describe('EchoFlow channel commits', () => {
  let original: typeof fetch
  const key = 'sk-personal-fixture-1234'
  const model = 'Code'
  const service = new ProviderService()
  const catalog = { data: [{ id: model, protocol: 'openai_responses' }] }
  const accountSource = { kind: 'account', endpoint: 'main', userId: '42', id: '7' }

  beforeEach(() => {
    original = globalThis.fetch
    globalThis.fetch = (async (url, init) => {
      if (String(url).endsWith('/self')) {
        return Response.json({ success: true, data: { id: new Headers(init?.headers).get('new-api-user') } })
      }
      if (String(url).includes('/api/token/')) {
        return Response.json({ success: true, data: [{ id: 7, name: 'desk', key: 'sk-main-fixture' }] })
      }
      return Response.json(catalog)
    }) as typeof fetch
  })
  afterEach(() => { globalThis.fetch = original })

  async function call(action: string, body: Record<string, unknown>) {
    const { req, url, segments } = makeApiRequest('/api/echoflow/' + action, 'POST', body)
    const response = await handleEchoFlowApi(req, url, segments)
    expect(await response.clone().text()).not.toContain(key)
    return response
  }
  const bind = (userId = '42') => call('account', { userId, managementToken: 'fixture-' + userId })
  const personal = async () => {
    const result = await call('personal-keys', { action: 'add', name: 'desk', key })
    const entry = await result.json() as { key: { id: string } }
    return { kind: 'personal', id: entry.key.id }
  }

  test('reuses a managed channel on concurrent advanced saves and keeps other accounts separate', async () => {
    const save = (userId: string, main: string) => call('provider', {
      endpoint: 'main', tokenId: '7', userId, name: 'advanced', baseUrl: 'https://api.echoflowai.cc',
      apiFormat: 'anthropic', models: { main, haiku: 'small', sonnet: main, opus: main },
    })
    expect((await bind()).status).toBe(200)
    const responses = await Promise.all([save('42', model), save('42', model)])
    expect(responses[0].status).toBe(201)
    expect(await responses[1].json()).toEqual(await responses[0].json())
    expect((await save('42', 'New')).status).toBe(201)
    await bind('43')
    expect((await save('43', model)).status).toBe(201)
    const { providers } = await service.listProviders()
    expect(providers).toHaveLength(2)
    expect(providers[0]).toMatchObject({ models: { main: 'New', haiku: 'small' }, credentialSource: { accountId: '42' } })
    expect(providers[1]).toMatchObject({ credentialSource: { accountId: '43' } })
  })

  test('discards a delayed catalog and save after switching away and back to the same account', async () => {
    await bind()
    const gateway = globalThis.fetch
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let lookups = 0
    globalThis.fetch = (async (url, init) => {
      if (String(url).endsWith('/models')) {
        if (++lookups === 2) started.resolve()
        await release.promise
      }
      return gateway(url, init)
    }) as typeof fetch
    const requests = [call('channel', { source: accountSource }), call('channel', { source: accountSource, model })]
    try {
      await started.promise
      await bind('43')
      await bind()
    } finally {
      release.resolve()
    }
    expect((await Promise.all(requests)).map(response => response.status)).toEqual([400, 400])
    expect((await service.listProviders()).providers).toHaveLength(0)
  })

  test('reports safe catalog failures and rejects a refusal containing a model list', async () => {
    for (const [payload, code] of [
      [{ success: false, code: 401, message: key, ...catalog }, 'token_invalid'],
      [{ data: [] }, 'invalid_response'],
      [{ data: [...catalog.data, { id: model, protocol: 'anthropic_messages' }] }, 'invalid_response'],
    ] as const) {
      globalThis.fetch = (async _url => Response.json(payload)) as typeof fetch
      const response = await call('personal-keys', { action: 'add', name: 'desk', key })
      expect(await response.json()).toMatchObject({ error: code, detail: expect.any(String) })
    }
    expect(await new EchoFlowApiService().personalKeys()).toEqual([])
  })

  test('stops an in-flight provider write if a refresh disables its token', async () => {
    await bind()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const writeFile = fs.writeFile
    const write = spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
      await writeFile(...args)
      if (String(args[0]).includes('/providers.json.tmp.')) {
        started.resolve()
        await release.promise
      }
    })
    const save = call('channel', { source: accountSource, model })
    try {
      await started.promise
      globalThis.fetch = (async url => Response.json({
        success: true, data: String(url).endsWith('/self') ? { id: 42 } : [{ id: 7, status: 2 }],
      })) as typeof fetch
      const refresh = makeApiRequest('/api/echoflow/account', 'PUT', { endpoint: 'main' })
      expect((await handleEchoFlowApi(refresh.req, refresh.url, refresh.segments)).status).toBe(200)
    } finally {
      release.resolve()
      write.mockRestore()
    }
    expect((await save).status).toBe(400)
    expect((await service.listProviders()).providers).toHaveLength(0)
  })

  test('a personal key loses only the stale group when revalidation no longer reports it', async () => {
    const gateway = globalThis.fetch
    globalThis.fetch = (async _url => Response.json({ ...catalog, group_name: 'old' })) as typeof fetch
    const source = await personal()
    globalThis.fetch = gateway
    expect(await (await call('channel', { source })).json()).toEqual({ models: catalog.data })
    const entries = await new EchoFlowApiService().personalKeys()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.group).toBeUndefined()
    expect((await call('channel', { source, model, group: 'old' })).status).toBe(502)
  })

  test('removes only the local personal channel matching the actual credential and endpoint', async () => {
    const source = await personal()
    await call('channel', { source, model })
    const [linked] = (await service.listProviders()).providers
    const credentialSource = { kind: 'echoflow-token' as const, personal: true as const, tokenName: 'desk', tokenId: source.id, endpoint: 'dedicated' as const }
    const unrelated = [
      await service.addProvider({ ...linked!, credentialSource, apiKey: 'other-credential' }),
      await service.addProvider({ ...linked!, credentialSource: { ...credentialSource, accountId: 'other' } }),
      await service.addProvider({ ...linked!, credentialSource: { ...credentialSource, endpoint: 'main' } }),
      await service.addProvider({ ...linked!, credentialSource, presetId: 'custom' }),
      await service.addProvider({ ...linked!, credentialSource, baseUrl: 'https://custom.example' }),
    ]
    expect((await call('personal-keys', { action: 'remove', id: source.id })).status).toBe(200)
    expect((await service.listProviders()).providers.map(item => item.id)).toEqual(unrelated.map(item => item.id))
  })

  test('removes duplicate personal channels and their ordering in one provider index commit', async () => {
    const source = await personal()
    await call('channel', { source, model })
    const [first] = (await service.listProviders()).providers
    const second = await service.addProvider({ ...first!, credentialSource: {
      kind: 'echoflow-token', endpoint: 'dedicated', personal: true, tokenName: 'desk', tokenId: source.id,
    } })
    const rename = spyOn(fs, 'rename')
    try {
      expect((await call('personal-keys', { action: 'remove', id: source.id })).status).toBe(200)
      expect(rename.mock.calls.filter(([, to]) => String(to).endsWith('/providers.json'))).toHaveLength(1)
    } finally {
      rename.mockRestore()
    }
    const index = await service.listProviders()
    expect(index.providers).toHaveLength(0)
    expect(index.providerOrder).not.toContain(first!.id)
    expect(index.providerOrder).not.toContain(second.id)
    expect(await new EchoFlowApiService().personalKeys()).toHaveLength(0)
  })

  test('preserves every channel if a later matching channel is active', async () => {
    const source = await personal()
    await call('channel', { source, model })
    const [first] = (await service.listProviders()).providers
    const active = await service.addProvider({ ...first!, credentialSource: {
      kind: 'echoflow-token', endpoint: 'dedicated', personal: true, tokenName: 'desk', tokenId: source.id,
    } })
    const file = path.join(temporaryConfigDir, 'echoflow-code', 'providers.json')
    const index = await readStoredJson<object>('providers.json')
    await fs.writeFile(file, JSON.stringify({ ...index, activeId: active.id }))
    const before = await service.listProviders()
    expect((await call('personal-keys', { action: 'remove', id: source.id })).status).toBe(409)
    expect(await service.listProviders()).toEqual(before)
    expect(await new EchoFlowApiService().personalKeys()).toHaveLength(1)
  })

  test('restores the active model and settings if a channel update fails, then applies a successful retry', async () => {
    const source = await personal()
    const { id } = await (await call('channel', { source, model })).json() as { id: string }
    await service.activateProvider(id)
    await service.updateManagedSettings({ model, modelContext: '1m', other: { keep: true } })
    const before = await service.getManagedSettings()
    const index = await service.listProviders()
    const next = 'OtherModel'
    globalThis.fetch = (async _url => Response.json({ data: [{ id: next, protocol: 'anthropic_messages' }] })) as typeof fetch
    const renameFile = fs.rename
    const rename = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('/providers.json')) throw new Error('fixture disk failure')
      await renameFile(from, to)
    })
    try {
      expect((await call('channel', { source, model: next })).status).toBe(500)
      expect(await service.getManagedSettings()).toEqual(before)
      expect(await service.listProviders()).toEqual(index)
    } finally {
      rename.mockRestore()
    }
    expect((await call('channel', { source, model: next })).status).toBe(200)
    const reopened = new ProviderService()
    expect((await reopened.listProviders()).activeId).toBe(id)
    expect(await reopened.getProvider(id)).toMatchObject({ models: { main: next }, apiFormat: 'anthropic' })
    const settings = await reopened.getManagedSettings()
    expect(settings).toMatchObject({ model: next, other: { keep: true } })
    expect(settings.modelContext).toBeUndefined()
  })

  test('rolls back the key and group when the channel index cannot be written', async () => {
    const source = await personal()
    await call('channel', { source, model })
    const account = new EchoFlowApiService()
    const before = await account.personalKeys()
    const providers = await service.listProviders()
    globalThis.fetch = (async _url => Response.json({ ...catalog, group_name: 'new' })) as typeof fetch
    const renameFile = fs.rename
    const rename = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('/providers.json')) throw new Error('fixture disk failure')
      await renameFile(from, to)
    })
    try {
      expect((await call('channel', { source, model, group: 'new' })).status).toBe(500)
      expect(await account.personalKeys()).toEqual(before)
      expect((await call('personal-keys', { action: 'remove', id: source.id })).status).toBe(500)
      expect(await account.personalKeys()).toEqual(before)
      expect(await service.listProviders()).toEqual(providers)
    } finally {
      rename.mockRestore()
    }
  })
})

describe('EchoFlow account API', () => {
  test('configures personal keys independently and verifies the group again before an idempotent save', async () => {
    const original = globalThis.fetch
    let group = 'standard'
    const key = 'sk-personal-fixture-8765'
    globalThis.fetch = (async (url, init) => {
      expect(String(url)).toBe('https://expapi.echoflowai.cc/v1/models')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + key)
      expect(init?.redirect).toBe('error')
      return Response.json({ group_name: group, data: [
        { id: 'CaseSensitive', protocol: 'anthropic_messages' },
        { id: 'Code', protocol: 'openai_responses' },
      ] })
    }) as typeof fetch
    const call = async (action: string, body?: Record<string, unknown>, remoteBrowser = false) => {
      const { req, url, segments } = makeApiRequest('/api/echoflow/' + action, body ? 'POST' : 'GET', body)
      const response = await handleEchoFlowApi(req, url, segments, { remoteBrowser })
      expect(await response.clone().text()).not.toContain(key)
      return response
    }
    try {
      const add = { action: 'add', name: 'desk', key }
      expect((await call('personal-keys', add, true)).status).toBe(403)
      const { key: entry } = await (await call('personal-keys', add)).json() as { key: { id: string } }
      expect(await (await call('personal-keys', add)).json()).toEqual({ key: entry })
      const source = { kind: 'personal', id: entry.id }
      expect(await (await call('channel', { source })).json()).toMatchObject({ group: 'standard' })
      expect((await call('channel', { source, model: 'casesensitive', group })).status).toBe(502)
      const save = () => call('channel', { source, model: 'Code', group: 'standard' })
      const [first, second] = await Promise.all([save(), save()])
      expect(first.status).toBe(200)
      expect(await first.json()).toEqual(await second.json())
      const service = new ProviderService()
      const { providers, activeId } = await service.listProviders()
      expect(providers).toHaveLength(1)
      expect(activeId).toBeNull()
      expect(providers[0]).toMatchObject({ apiFormat: 'openai_responses', models: { main: 'Code' } })
      group = 'changed'
      expect((await save()).status).toBe(502)
      expect((await call('channel', { source, group, model: 'CaseSensitive' })).status).toBe(200)
      expect((await service.listProviders()).providers[0]).toMatchObject({ id: providers[0]!.id, apiFormat: 'anthropic' })
      await call('personal-keys', { action: 'rename', id: entry.id, name: 'updated' })
      expect(await (await call('personal-keys')).json()).toMatchObject({ keys: [{ name: 'updated', group }] })
      await call('personal-keys', { action: 'remove', id: entry.id })
      expect(await (await call('personal-keys')).json()).toEqual({ keys: [] })
      expect((await service.listProviders()).providers).toHaveLength(0)
      expect((await save()).status).toBe(400)
    } finally {
      globalThis.fetch = original
    }
  })

  test('scopes managed token catalogs to the account, masks missing ids and rejects disabled tokens', async () => {
    const original = globalThis.fetch
    globalThis.fetch = (async input => {
      if (String(input).endsWith('/api/user/self')) return Response.json({ success: true, data: { id: 42 } })
      if (String(input).includes('/api/token/')) return Response.json({ success: true, data: [
        { key: 'sk-private-no-id', group: 'code' },
        { id: 4, name: 'restricted', key: 'sk-disabled', status: 2 },
        { id: 5, name: 'smart', key: 'sk-masked****', routing_priority: 'auto' },
      ] })
      return Response.json({ data: [{ id: 'model' }] })
    }) as typeof fetch
    try {
      const binding = makeRequest({ userId: '42', managementToken: 'fixture' })
      const result = await handleEchoFlowApi(binding.req, binding.url, binding.segments)
      expect(await result.clone().text()).not.toContain('sk-private-no-id')
      const { account } = await result.json() as { account: { tokens: { id: string }[] } }
      expect(account.tokens[0]).toMatchObject({ group: 'code' })
      expect(account.tokens[2]).toMatchObject({ automatic: true, keyPreview: '' })
      const channel = async (userId: string, id: string) => {
        const { req, url, segments } = makeApiRequest('/api/echoflow/channel', 'POST', {
          source: { kind: 'account', endpoint: 'main', userId, id }, model: 'model', group: 'code', apiFormat: 'openai_chat',
        })
        return handleEchoFlowApi(req, url, segments)
      }
      expect((await channel('other', account.tokens[0]!.id)).status).toBe(400)
      expect((await channel('42', '4')).status).toBe(400)
      expect((await channel('42', '5')).status).toBe(400)
      expect((await channel('42', account.tokens[0]!.id)).status).toBe(200)
    } finally {
      globalThis.fetch = original
    }
  })

  test('preserves boolean token quota flags while binding an account', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/user/self')) {
        return new Response(JSON.stringify({
          success: true,
          data: { quota: 500_000, group: 'default', username: 'echo' },
        }), { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        success: true,
        data: [{ id: 'token-1', key: 'sk-test', unlimited_quota: true }],
      }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
      const { req, url, segments } = makeRequest({ userId: '106452', managementToken: 'token' })
      const response = await handleEchoFlowApi(req, url, segments)
      const body = await response.json() as { account: { tokens: Array<{ key?: string; keyPreview?: string; unlimitedQuota?: boolean }> } }

      expect(response.status).toBe(200)
      expect(body.account.tokens).toEqual([expect.objectContaining({ keyPreview: 'sk-••••', unlimitedQuota: true })])
      expect(body.account.tokens[0]?.key).toBeUndefined()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('loads all token pages and removes duplicate ids', async () => {
    const originalFetch = globalThis.fetch
    const requested: string[] = []
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      requested.push(url)
      const page = new URL(url).searchParams.get('page')
      const data = page === '1'
        ? Array.from({ length: 100 }, (_, index) => ({ id: 'token-' + index, key: 'key-' + index }))
        : [{ id: 'token-99', key: 'duplicate-key' }, { id: 'token-100', key: 'key-100' }]
      return new Response(JSON.stringify({ success: true, data }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch
    try {
      const tokens = await new EchoFlowApiService().listTokens('user', 'management')
      expect(tokens).toHaveLength(101)
      expect(tokens.at(-1)?.id).toBe('token-100')
      expect(requested).toEqual([
        'https://api.echoflowai.cc/api/token/?page=1&page_size=100',
        'https://api.echoflowai.cc/api/token/?page=2&page_size=100',
      ])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('classifies management-token auth failures as token_invalid', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = mock(async () => new Response(JSON.stringify({
      success: false,
      message: '无权进行此操作',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch

    try {
      const { req, url, segments } = makeRequest({
        userId: '106452',
        managementToken: 'bad-management-token',
      })
      const response = await handleEchoFlowApi(req, url, segments)
      const body = await response.json() as { error: string }

      expect(response.status).toBe(400)
      expect(body).toEqual({ error: 'token_invalid' })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('keeps main and dedicated credentials, balances, and token namespaces isolated', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      const userId = headers.get('new-api-user')
      const managementToken = headers.get('authorization')
      // The account route belongs to the gateway: New API serves /api/user/self,
      // the dedicated (sub2api) gateway serves /api/v1/auth/me.
      if (url.endsWith('/api/user/self') || url.endsWith('/api/v1/auth/me')) {
        const isDedicated = userId === 'dedicated-user'
        return new Response(JSON.stringify({
          success: true,
          data: {
            quota: isDedicated ? 1_000_000 : 500_000,
            group: isDedicated ? 'dedicated' : 'main',
            username: isDedicated ? 'dedicated-name' : 'main-name',
          },
        }), { headers: { 'Content-Type': 'application/json' } })
      }
      const isDedicated = managementToken === 'dedicated-management-token'
      return new Response(JSON.stringify({
        success: true,
        data: [{
          id: 'shared-token-id',
          name: isDedicated ? 'Dedicated key' : 'Main key',
          key: isDedicated ? 'dedicated-api-key' : 'main-api-key',
        }],
      }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
      for (const account of [
        { endpoint: 'main', userId: 'main-user', managementToken: 'main-management-token' },
        { endpoint: 'dedicated', userId: 'dedicated-user', managementToken: 'dedicated-management-token' },
      ]) {
        const { req, url, segments } = makeRequest(account)
        const response = await handleEchoFlowApi(req, url, segments)
        expect(response.status).toBe(200)
      }

      const loaded = makeApiRequest('/api/echoflow', 'GET')
      const loadedResponse = await handleEchoFlowApi(loaded.req, loaded.url, loaded.segments)
      const loadedBody = await loadedResponse.json() as {
        accounts: Record<'main' | 'dedicated', { userId: string; balance?: number; userGroup?: string; tokens?: Array<{ id: string; name: string; key?: string; keyPreview?: string }> } | null>
      }
      expect(loadedBody.accounts.main).toMatchObject({ userId: 'main-user', balance: 1, userGroup: 'main' })
      expect(loadedBody.accounts.dedicated).toMatchObject({ userId: 'dedicated-user', balance: 2, userGroup: 'dedicated' })
      expect(loadedBody.accounts.main?.tokens).toEqual([expect.objectContaining({ id: 'shared-token-id', name: 'Main key', keyPreview: expect.any(String) })])
      expect(loadedBody.accounts.dedicated?.tokens).toEqual([expect.objectContaining({ id: 'shared-token-id', name: 'Dedicated key', keyPreview: expect.any(String) })])
      expect(loadedBody.accounts.main?.tokens?.[0]?.key).toBeUndefined()
      expect(loadedBody.accounts.dedicated?.tokens?.[0]?.key).toBeUndefined()
      expect(JSON.stringify(loadedBody)).not.toContain('main-management-token')
      expect(JSON.stringify(loadedBody)).not.toContain('dedicated-management-token')

      const dedicatedSelection = makeApiRequest('/api/echoflow/select-token', 'POST', {
        endpoint: 'dedicated',
        tokenId: 'shared-token-id',
      })
      const dedicatedSelectionResponse = await handleEchoFlowApi(dedicatedSelection.req, dedicatedSelection.url, dedicatedSelection.segments)
      expect(await dedicatedSelectionResponse.json()).toEqual({
        token: expect.objectContaining({ id: 'shared-token-id', name: 'Dedicated key' }),
      })

      const mainDisconnect = makeApiRequest('/api/echoflow/account', 'DELETE', { endpoint: 'main' })
      const mainDisconnectResponse = await handleEchoFlowApi(mainDisconnect.req, mainDisconnect.url, mainDisconnect.segments)
      expect(mainDisconnectResponse.status).toBe(200)
      const afterDisconnect = makeApiRequest('/api/echoflow', 'GET')
      const afterDisconnectResponse = await handleEchoFlowApi(afterDisconnect.req, afterDisconnect.url, afterDisconnect.segments)
      const afterDisconnectBody = await afterDisconnectResponse.json() as { accounts: Record<'main' | 'dedicated', unknown> }
      expect(afterDisconnectBody.accounts.main).toBeNull()
      expect(afterDisconnectBody.accounts.dedicated).toMatchObject({ userId: 'dedicated-user' })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('migrates both legacy endpoint account shapes before returning public data', async () => {
    const service = new EchoFlowApiService()
    const accountPath = path.join(temporaryConfigDir, 'echoflow-code', 'echoflow-account.json')

    for (const endpoint of ['main', 'dedicated'] as const) {
      await fs.mkdir(path.dirname(accountPath), { recursive: true })
      await fs.writeFile(accountPath, JSON.stringify({
        userId: `legacy-${endpoint}`,
        managementToken: `legacy-management-${endpoint}`,
        balance: endpoint === 'main' ? 3 : 4,
        userGroup: endpoint,
        tokens: [{ id: 'legacy-token', name: 'Legacy key', key: `legacy-api-${endpoint}` }],
        endpoint,
      }))

      const accounts = await service.getAccounts()
      expect(accounts[endpoint]).toMatchObject({ userId: `legacy-${endpoint}`, endpoint })
      expect(accounts[endpoint]?.tokens).toEqual([expect.objectContaining({ keyPreview: expect.any(String) })])
      expect(JSON.stringify(accounts)).not.toContain('legacy-management-')

      const stored = await readStoredJson<{ schemaVersion: number; accounts: Record<'main' | 'dedicated', { userId: string; managementToken: string; endpoint?: string } | null> }>('echoflow-account.json')
      expect(stored.schemaVersion).toBe(3)
      expect(stored.accounts[endpoint]).toMatchObject({ userId: `legacy-${endpoint}`, managementToken: `legacy-management-${endpoint}`, endpoint })
      expect(stored.accounts[endpoint === 'main' ? 'dedicated' : 'main']).toBeNull()
    }
  })

  test('does not import or delete the retired qingyun account file', async () => {
    const internalDir = path.join(temporaryConfigDir, 'echoflow-code')
    const legacyPath = path.join(internalDir, 'qingyun-account.json')
    const currentPath = path.join(internalDir, 'echoflow-account.json')
    const legacyContents = JSON.stringify({
      userId: 'legacy-user',
      managementToken: 'legacy-management-token',
      username: 'legacy-name',
    })
    await fs.mkdir(internalDir, { recursive: true })
    await fs.writeFile(legacyPath, legacyContents)

    const request = makeApiRequest('/api/echoflow', 'GET')
    const response = await handleEchoFlowApi(request.req, request.url, request.segments)
    const body = await response.json() as { account: unknown }

    expect(response.status).toBe(200)
    expect(body.account).toBeNull()
    expect(await fs.readFile(legacyPath, 'utf8')).toBe(legacyContents)
    await expect(fs.access(currentPath)).rejects.toThrow()
  })

  test('select-token only returns metadata without providerId and rejects non-EchoFlow updates', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/user/self')) {
        return new Response(JSON.stringify({
          success: true,
          data: { quota: 500_000, group: 'dedicated', username: 'dedicated-user' },
        }), { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        success: true,
        data: [{ id: 'dedicated-token', name: 'Dedicated key', key: 'sk-test' }],
      }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
      const bind = makeRequest({
        endpoint: 'dedicated',
        userId: 'dedicated-user',
        managementToken: 'dedicated-management-token',
      })
      const bindResponse = await handleEchoFlowApi(bind.req, bind.url, bind.segments)
      expect(bindResponse.status).toBe(200)

      const selection = makeApiRequest('/api/echoflow/select-token', 'POST', {
        endpoint: 'dedicated',
        tokenId: 'dedicated-token',
      })
      const selectionResponse = await handleEchoFlowApi(selection.req, selection.url, selection.segments)
      const selectionBody = await selectionResponse.json() as { token: Record<string, unknown> }

      expect(selectionResponse.status).toBe(200)
      expect(selectionBody).toEqual({
        token: expect.objectContaining({ id: 'dedicated-token', name: 'Dedicated key', keyPreview: 'sk-••••' }),
      })
      expect(selectionBody).not.toHaveProperty('providerId')
      expect(selectionBody.token).not.toHaveProperty('key')

      const reveal = makeApiRequest('/api/echoflow/token', 'POST', {
        endpoint: 'dedicated',
        tokenId: 'dedicated-token',
      })
      const revealResponse = await handleEchoFlowApi(reveal.req, reveal.url, reveal.segments)
      const revealBody = await revealResponse.json() as { token: Record<string, unknown> }
      expect(revealResponse.status).toBe(200)
      expect(revealBody.token).toEqual({ id: 'dedicated-token', name: 'Dedicated key', key: 'sk-test' })

      const ordinaryProvider = await new ProviderService().addProvider({
        presetId: 'custom',
        name: 'Ordinary provider',
        apiKey: 'ordinary-api-key',
        baseUrl: 'https://ordinary.example.test',
        apiFormat: 'anthropic',
        authStrategy: 'api_key',
        models: {
          main: 'ordinary-model',
          haiku: 'ordinary-model',
          sonnet: 'ordinary-model',
          opus: 'ordinary-model',
        },
      })
      const invalidUpdate = makeApiRequest('/api/echoflow/select-token', 'POST', {
        endpoint: 'dedicated',
        tokenId: 'dedicated-token',
        providerId: ordinaryProvider.id,
      })
      const invalidUpdateResponse = await handleEchoFlowApi(invalidUpdate.req, invalidUpdate.url, invalidUpdate.segments)

      expect(invalidUpdateResponse.status).toBe(400)
      expect(await invalidUpdateResponse.json()).toEqual({ error: 'invalid_provider' })
      await expect(new ProviderService().getProvider(ordinaryProvider.id)).resolves.toMatchObject({
        apiKey: 'ordinary-api-key',
        baseUrl: 'https://ordinary.example.test',
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('creates a provider with the server-resolved endpoint token', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      if (url.endsWith('/api/user/self')) {
        return new Response(JSON.stringify({ success: true, data: { quota: 500_000, group: 'default', username: 'echo' } }), { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        success: true,
        data: [{ id: 'same-token', name: 'Dedicated key', key: 'server-dedicated-key' }],
      }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
      const bind = makeRequest({ endpoint: 'dedicated', userId: 'dedicated-user', managementToken: 'dedicated-management-token' })
      await handleEchoFlowApi(bind.req, bind.url, bind.segments)

      const create = makeApiRequest('/api/echoflow/provider', 'POST', {
        endpoint: 'dedicated',
        tokenId: 'same-token',
        apiKey: 'client-forged-key',
        presetId: 'client-forged-preset',
        name: 'Dedicated channel',
        baseUrl: 'https://api.echoflowai.cc',
        apiFormat: 'anthropic',
        authStrategy: 'auth_token',
        models: { main: 'model-main', haiku: 'model-haiku', sonnet: 'model-sonnet', opus: 'model-opus' },
        imageGeneration: { model: 'image-model', apiKey: 'client-image-secret' },
      })
      const response = await handleEchoFlowApi(create.req, create.url, create.segments)
      const body = await response.json() as { provider: { id: string; presetId: string; baseUrl: string; apiKey: string } }
      expect(response.status).toBe(201)
      expect(body.provider).toMatchObject({
        presetId: 'echoflowai',
        baseUrl: 'https://expapi.echoflowai.cc',
      })
      expect(body.provider.apiKey).not.toBe('server-dedicated-key')
      expect(body.provider.apiKey).not.toBe('client-forged-key')
      expect(JSON.stringify(body)).not.toContain('client-image-secret')
      expect(JSON.stringify(body)).not.toContain('server-dedicated-key')
      expect(body.provider).toMatchObject({
        credentialSource: {
          kind: 'echoflow-token',
          endpoint: 'dedicated',
          tokenId: 'same-token',
          tokenName: 'Dedicated key',
        },
      })

      const stored = await readStoredJson<{ providers: Array<{ presetId: string; baseUrl: string; apiKey: string; credentialSource: unknown }> }>('providers.json')
      expect(stored.providers).toEqual([expect.objectContaining({
        presetId: 'echoflowai',
        baseUrl: 'https://expapi.echoflowai.cc',
        apiKey: 'sk-server-dedicated-key',
        credentialSource: { kind: 'echoflow-token', endpoint: 'dedicated', tokenId: 'same-token', tokenName: 'Dedicated key' },
      })])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('fetches models with the endpoint-scoped server token', async () => {
    const originalFetch = globalThis.fetch
    const requests: Array<{ url: string; authorization: string | null }> = []
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      requests.push({ url, authorization: headers.get('authorization') })
      if (url.endsWith('/api/user/self') || url.endsWith('/api/v1/auth/me')) {
        return new Response(JSON.stringify({ success: true, data: { quota: 500_000, group: 'default', username: 'echo' } }), { headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/api/token/?page=1&page_size=100') || url.endsWith('/api/v1/keys?page=1&page_size=100')) {
        return new Response(JSON.stringify({ success: true, data: [{ id: 'model-token', name: 'Model key', key: 'server-model-key' }] }), { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ data: [{ id: 'echo-model', owned_by: 'echo' }] }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
      const bind = makeRequest({ endpoint: 'dedicated', userId: 'user', managementToken: 'management' })
      await handleEchoFlowApi(bind.req, bind.url, bind.segments)
      const models = makeApiRequest('/api/echoflow/models', 'POST', { endpoint: 'dedicated', tokenId: 'model-token' })
      const response = await handleEchoFlowApi(models.req, models.url, models.segments)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        ok: true,
        models: [{ id: 'echo-model', ownedBy: 'echo' }],
        endpoint: 'https://expapi.echoflowai.cc/v1/models',
      })
      expect(requests).toContainEqual({
        url: 'https://expapi.echoflowai.cc/v1/models',
        authorization: 'Bearer sk-server-model-key',
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('does not resolve a token from another endpoint namespace', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      if (url.endsWith('/api/user/self')) {
        return new Response(JSON.stringify({
          success: true,
          data: { quota: 500_000, group: 'default', username: headers.get('new-api-user') ?? '' },
        }), { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        success: true,
        data: [{ id: 'shared-token-id', name: 'Endpoint key', key: `${headers.get('authorization')}-api-key` }],
      }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
      const bind = makeRequest({ endpoint: 'main', userId: 'main-user', managementToken: 'main-management-token' })
      const bindResponse = await handleEchoFlowApi(bind.req, bind.url, bind.segments)
      expect(bindResponse.status).toBe(200)

      const create = makeApiRequest('/api/echoflow/provider', 'POST', {
        endpoint: 'dedicated',
        tokenId: 'shared-token-id',
        name: 'Cross-endpoint channel',
        baseUrl: 'https://api.echoflowai.cc',
        apiFormat: 'anthropic',
        authStrategy: 'auth_token',
        models: { main: 'model-main', haiku: 'model-haiku', sonnet: 'model-sonnet', opus: 'model-opus' },
      })
      const response = await handleEchoFlowApi(create.req, create.url, create.segments)

      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'token_invalid' })
      await expect(new ProviderService().listProviders()).resolves.toMatchObject({ providers: [] })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('rejects cross-endpoint model discovery and connection tests', async () => {
    const originalFetch = globalThis.fetch
    let upstreamCalls = 0
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/status')) {
        return new Response(JSON.stringify({ success: true, data: {} }), { headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/api/user/self')) {
        return new Response(JSON.stringify({ success: true, data: { quota: 500_000, group: 'main', username: 'main-user' } }), { headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/api/token/?page=1&page_size=100')) {
        return new Response(JSON.stringify({ success: true, data: [{ id: 'main-token', name: 'Main key', key: 'main-api-key' }] }), { headers: { 'Content-Type': 'application/json' } })
      }
      upstreamCalls += 1
      return new Response(JSON.stringify({ data: [] }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
      const bind = makeRequest({ endpoint: 'main', userId: 'main-user', managementToken: 'main-management-token' })
      await handleEchoFlowApi(bind.req, bind.url, bind.segments)

      const models = makeApiRequest('/api/echoflow/models', 'POST', { endpoint: 'dedicated', tokenId: 'main-token' })
      const modelsResponse = await handleEchoFlowApi(models.req, models.url, models.segments)
      expect(modelsResponse.status).toBe(400)
      expect(await modelsResponse.json()).toEqual({ error: 'token_invalid' })

      const testProvider = makeApiRequest('/api/echoflow/test-provider', 'POST', {
        endpoint: 'dedicated',
        tokenId: 'main-token',
        baseUrl: 'https://api.echoflowai.cc',
        modelId: 'main-model',
        apiFormat: 'anthropic',
        authStrategy: 'auth_token',
      })
      const testResponse = await handleEchoFlowApi(testProvider.req, testProvider.url, testProvider.segments)
      expect(testResponse.status).toBe(400)
      expect(await testResponse.json()).toEqual({ error: 'token_invalid' })
      expect(upstreamCalls).toBe(0)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('tests OpenAI Responses with the server token and forced endpoint URL', async () => {
    const originalFetch = globalThis.fetch
    const requests: Array<{ url: string; authorization: string | null }> = []
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      if (url.endsWith('/api/user/self') || url.endsWith('/api/v1/auth/me')) {
        return new Response(JSON.stringify({ success: true, data: { quota: 500_000, group: 'dedicated', username: 'dedicated-user' } }), { headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/api/token/?page=1&page_size=100') || url.endsWith('/api/v1/keys?page=1&page_size=100')) {
        return new Response(JSON.stringify({ success: true, data: [{ id: 'responses-token', name: 'Responses key', key: 'server-responses-key' }] }), { headers: { 'Content-Type': 'application/json' } })
      }
      requests.push({ url, authorization: headers.get('authorization') })
      return new Response(JSON.stringify({ output: [], model: 'responses-model' }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
      const bind = makeRequest({ endpoint: 'dedicated', userId: 'dedicated-user', managementToken: 'dedicated-management-token' })
      await handleEchoFlowApi(bind.req, bind.url, bind.segments)

      const testProvider = makeApiRequest('/api/echoflow/test-provider', 'POST', {
        endpoint: 'dedicated',
        tokenId: 'responses-token',
        baseUrl: 'https://api.echoflowai.cc',
        modelId: 'responses-model',
        apiFormat: 'openai_responses',
        authStrategy: 'api_key',
      })
      const response = await handleEchoFlowApi(testProvider.req, testProvider.url, testProvider.segments)
      const body = await response.json() as { result: { connectivity: { success: boolean } } }

      expect(response.status).toBe(200)
      expect(body.result.connectivity.success).toBe(true)
      expect(requests.length).toBeGreaterThan(0)
      expect(requests.every(({ url, authorization }) => url === 'https://expapi.echoflowai.cc/v1/responses' && authorization === 'Bearer sk-server-responses-key')).toBe(true)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('updates an EchoFlow provider to the selected endpoint without exposing its key', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/user/self')) {
        return new Response(JSON.stringify({ success: true, data: { quota: 500_000, group: 'dedicated', username: 'dedicated-user' } }), { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ success: true, data: [{ id: 'dedicated-token', name: 'Dedicated key', key: 'dedicated-api-key' }] }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
      const bind = makeRequest({ endpoint: 'dedicated', userId: 'dedicated-user', managementToken: 'dedicated-management-token' })
      await handleEchoFlowApi(bind.req, bind.url, bind.segments)
      const provider = await new ProviderService().addProvider({
        presetId: 'echoflowai',
        name: 'EchoFlow channel',
        apiKey: 'old-api-key',
        baseUrl: 'https://api.echoflowai.cc',
        apiFormat: 'anthropic',
        authStrategy: 'auth_token',
        models: { main: 'model-main', haiku: 'model-haiku', sonnet: 'model-sonnet', opus: 'model-opus' },
      })

      const selection = makeApiRequest('/api/echoflow/select-token', 'POST', {
        endpoint: 'dedicated',
        tokenId: 'dedicated-token',
        providerId: provider.id,
      })
      const response = await handleEchoFlowApi(selection.req, selection.url, selection.segments)
      const body = await response.json() as { provider: Record<string, unknown> }

      expect(response.status).toBe(200)
      expect(body).toEqual({ provider: { id: provider.id } })
      await expect(new ProviderService().getProvider(provider.id)).resolves.toMatchObject({
        apiKey: 'sk-dedicated-api-key',
        baseUrl: 'https://expapi.echoflowai.cc',
        presetId: 'echoflowai',
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('tests a provider with the server-resolved endpoint token and base URL', async () => {
    const originalFetch = globalThis.fetch
    const requests: Array<{ url: string; headers: Headers }> = []
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      requests.push({ url, headers })
      if (url.endsWith('/api/user/self') || url.endsWith('/api/v1/auth/me')) {
        return new Response(JSON.stringify({ success: true, data: { quota: 500_000, group: 'default', username: 'echo' } }), { headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/api/token/?page=1&page_size=100') || url.endsWith('/api/v1/keys?page=1&page_size=100')) {
        return new Response(JSON.stringify({ success: true, data: [{ id: 'test-token', name: 'Test key', key: 'server-test-key' }] }), { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ type: 'message', model: 'test-model', content: [] }), { headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
      const bind = makeRequest({ endpoint: 'dedicated', userId: 'dedicated-user', managementToken: 'dedicated-management-token' })
      await handleEchoFlowApi(bind.req, bind.url, bind.segments)

      const testProvider = makeApiRequest('/api/echoflow/test-provider', 'POST', {
        endpoint: 'dedicated',
        tokenId: 'test-token',
        baseUrl: 'https://api.echoflowai.cc',
        modelId: 'test-model',
        apiFormat: 'anthropic',
        authStrategy: 'auth_token',
      })
      const response = await handleEchoFlowApi(testProvider.req, testProvider.url, testProvider.segments)
      const body = await response.json() as { result: { connectivity: { success: boolean } } }

      expect(response.status).toBe(200)
      expect(body.result.connectivity.success).toBe(true)
      expect(requests).toContainEqual(expect.objectContaining({
        url: 'https://expapi.echoflowai.cc/v1/messages',
      }))
      expect(requests.find((request) => request.url.endsWith('/v1/messages'))?.headers.get('authorization')).toBe('Bearer sk-server-test-key')
      expect(requests.some((request) => request.url.startsWith('https://api.echoflowai.cc/'))).toBe(false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('sets a dedicated gateway bearer credential only through the Electron bridge', async () => {
    const originalFetch = globalThis.fetch
    const oldBridge = process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN
    process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = 'electron-only-bridge-secret'
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe('https://expapi.echoflowai.cc/api/v1/auth/me')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer gateway-token')
      return Response.json({ data: { id: 7, username: 'gateway-user' } })
    }) as typeof fetch

    const makeBearerRequest = (headers: Record<string, string>) => {
      const req = new Request('http://localhost:3456/api/echoflow/account/credential', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ endpoint: 'dedicated', kind: 'bearer', accessToken: 'gateway-token', userId: '7' }),
      })
      const url = new URL(req.url)
      return { req, url, segments: url.pathname.split('/').filter(Boolean) }
    }

    try {
      const unauthorized = makeBearerRequest({})
      expect((await handleEchoFlowApi(unauthorized.req, unauthorized.url, unauthorized.segments)).status).toBe(403)

      const authorized = makeBearerRequest({ 'x-echoflow-site-session-bridge': 'electron-only-bridge-secret' })
      const response = await handleEchoFlowApi(authorized.req, authorized.url, authorized.segments)
      const body = await response.json() as { account: Record<string, unknown> }

      expect(response.status).toBe(200)
      expect(body.account).toMatchObject({ userId: '7', username: 'gateway-user', endpoint: 'dedicated' })
      expect(JSON.stringify(body)).not.toContain('gateway-token')
    } finally {
      globalThis.fetch = originalFetch
      if (oldBridge === undefined) delete process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN
      else process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = oldBridge
    }
  })

  test('sets a main-site session credential only through the Electron bridge', async () => {
    const originalFetch = globalThis.fetch
    const oldBridge = process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN
    process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = 'electron-only-bridge-secret'
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      expect(String(input)).toBe('https://api.echoflowai.cc/api/user/self')
      return Response.json({ success: true, data: { id: 851842, username: 'zhijun2003', quota: 1_000_000 } })
    }) as typeof fetch

    const makeSessionRequest = (headers: Record<string, string>) => {
      const req = new Request('http://localhost:3456/api/echoflow/account/credential', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ endpoint: 'main', kind: 'session', cookie: 'session=live', userId: '851842' }),
      })
      const url = new URL(req.url)
      return { req, url, segments: url.pathname.split('/').filter(Boolean) }
    }

    try {
      const unauthorized = makeSessionRequest({})
      expect((await handleEchoFlowApi(unauthorized.req, unauthorized.url, unauthorized.segments)).status).toBe(403)

      const authorized = makeSessionRequest({ 'x-echoflow-site-session-bridge': 'electron-only-bridge-secret' })
      const response = await handleEchoFlowApi(authorized.req, authorized.url, authorized.segments)
      const body = await response.json() as { account: Record<string, unknown> }

      expect(response.status).toBe(200)
      expect(body.account).toMatchObject({ userId: '851842', username: 'zhijun2003' })
      expect(JSON.stringify(body)).not.toContain('session=live')
    } finally {
      globalThis.fetch = originalFetch
      if (oldBridge === undefined) delete process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN
      else process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = oldBridge
    }
  })
})

describe('EchoFlow credential bridge', () => {
  test('drops a credential the site rejects so the account stops looking live', async () => {
    const originalFetch = globalThis.fetch
    let rejected = false
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      expect(String(input)).toBe('https://api.echoflowai.cc/api/user/self')
      return Response.json(rejected
        ? { success: false, message: 'invalid session' }
        : { success: true, data: { id: 851842, username: 'zhijun2003', quota: 1_000_000 } })
    }) as typeof fetch

    try {
      const service = new EchoFlowApiService()
      await service.setCredential('main', { kind: 'session', userId: '851842', cookie: 'session=live' })
      expect((await service.getAccounts()).main?.live).toBe(true)

      rejected = true
      await expect(service.refreshAccount('main')).rejects.toMatchObject({ code: 'token_invalid' })
      // The UI offers sign-in again only when the account is not live, so a
      // credential the site rejected must not stay in the memory map.
      expect((await service.getAccounts()).main?.live).toBe(false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('no longer serves a separate site-session route', async () => {
    const url = new URL('http://localhost:3456/api/echoflow/site-session')
    const response = await handleEchoFlowApi(
      new Request(url),
      url,
      url.pathname.split('/').filter(Boolean),
    )

    expect(response.status).toBe(404)
  })

  test.each(['GET', 'POST'] as const)('%s no longer exposes the manual legacy migration route', async (method) => {
    const url = new URL('http://localhost:3456/api/echoflow/migration')
    const req = new Request(url, {
      method,
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: method === 'POST' ? JSON.stringify({ confirmed: true }) : undefined,
    })
    const response = await handleEchoFlowApi(req, url, url.pathname.split('/').filter(Boolean))

    expect(response.status).toBe(404)
  })
})

describe('EchoFlow credential bridge through the router', () => {
  test('blocks remote browsers before any credential side effect', async () => {
    const originalFetch = globalThis.fetch
    let fetchCalls = 0
    globalThis.fetch = mock(async () => {
      fetchCalls += 1
      return Response.json({ success: true, data: { id: 106452, username: 'site-user' } })
    }) as typeof fetch

    try {
      const url = new URL('http://localhost:3456/api/echoflow/account/credential')
      const req = new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-echoflow-site-session-bridge': 'bridge-token' },
        body: JSON.stringify({ endpoint: 'main', kind: 'session', cookie: 'session=private-site-cookie', userId: '106452' }),
      })
      const response = await handleApiRequest(req, url, { remoteBrowser: true })

      expect(response.status).toBe(403)
      expect(fetchCalls).toBe(0)
      expect((await new EchoFlowApiService().getAccounts()).main).toBeNull()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  // The desktop posts credentials through the real router, not straight into
  // the handler: routeApiRequest used to lose `context` on the way in and every
  // EchoFlow request answered 500 instead of reaching this handler.
  test('sets the main-site session credential through the router', async () => {
    const originalFetch = globalThis.fetch
    const oldBridge = process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN
    process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = 'electron-only-bridge-secret'
    globalThis.fetch = mock(async () => new Response(JSON.stringify({
      success: true,
      data: { id: 106452, username: 'site-user', quota: 1_000_000 },
    }), { headers: { 'Content-Type': 'application/json' } })) as typeof fetch

    try {
      const url = new URL('http://localhost:3456/api/echoflow/account/credential')
      const req = new Request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-echoflow-site-session-bridge': 'electron-only-bridge-secret',
        },
        body: JSON.stringify({ endpoint: 'main', kind: 'session', cookie: 'session=private-site-cookie', userId: '106452' }),
      })
      const response = await handleApiRequest(req, url)
      const body = await response.json() as { account: { userId: string } }

      expect(response.status).toBe(200)
      expect(body.account.userId).toBe('106452')
      expect(JSON.stringify(body)).not.toContain('private-site-cookie')
    } finally {
      globalThis.fetch = originalFetch
      if (oldBridge === undefined) delete process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN
      else process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = oldBridge
    }
  })
})
