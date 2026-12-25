import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { ECHOFLOW_BASE_URLS, echoFlowAccountService as service, EchoFlowApiError, maskKey, usableKey } from '../services/echoflowApiService.js'
import { ProviderService, toPublicProvider } from '../services/providerService.js'
import { EchoFlowMainFreeError, echoFlowMainFreeService } from '../services/echoFlowMainFreeService.js'
import { echoFlowDesktopAuthService } from '../services/echoFlowDesktopAuthService.js'
import { fetchProviderModels } from '../services/providerModelCatalog.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { ApiFormatSchema, CreateProviderSchema, TestProviderSchema, type CreateProviderInput } from '../types/provider.js'
import { applyMainStationPricingFilter } from '../services/mainStationExtensions/pricing.js'
import { applyMissingCapabilityLimits, fetchMainStationCapabilityMap } from '../services/mainStationExtensions/capabilities.js'
import { MainStationContentClient } from '../services/mainStationContent/contentClient.js'

const providerService = new ProviderService()
const ECHOFLOW_PRESET_ID = 'echoflowai'
const FreeProviderSchema = z.object({
  tokenId: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).max(120).optional(),
})

const headerString = (max: number) => z.string().max(max).regex(/^[\x20-\x7e]+$/).trim().min(1)
const userIdSchema = headerString(128)
const credentialHeaderSchema = headerString(8192)

const BindAccountSchema = z.object({
  userId: userIdSchema,
  managementToken: credentialHeaderSchema,
  endpoint: z.enum(['main', 'dedicated']).optional(),
})

const UpdateEndpointSchema = z.object({
  endpoint: z.enum(['main', 'dedicated']),
})

const SelectTokenSchema = z.object({
  endpoint: z.enum(['main', 'dedicated']).default('main'),
  tokenId: z.string().trim().min(1),
  providerId: z.string().trim().min(1).optional(),
})

// Token-backed routes supply the credential after validation. Reuse the field
// schemas without the cross-field credential checks for direct API callers.
const EchoFlowProviderSchema = z.object(CreateProviderSchema.shape).omit({ presetId: true, apiKey: true }).extend({
  userId: userIdSchema.optional(),
  endpoint: z.enum(['main', 'dedicated']),
  tokenId: z.string().trim().min(1),
})

const EchoFlowTestSchema = z.object(TestProviderSchema.shape).omit({ apiKey: true }).extend({
  userId: userIdSchema.optional(),
  endpoint: z.enum(['main', 'dedicated']),
  tokenId: z.string().trim().min(1),
})

const EchoFlowModelsSchema = z.object({
  userId: userIdSchema.optional(),
  endpoint: z.enum(['main', 'dedicated']),
  tokenId: z.string().trim().min(1),
  raw: z.boolean().optional(),
})

const EchoFlowTokenSchema = z.object({
  endpoint: z.enum(['main', 'dedicated']),
  tokenId: z.string().trim().min(1),
})

const CreateEchoFlowTokenSchema = z.object({
  endpoint: z.enum(['main', 'dedicated']).default('main'),
  name: z.string().trim().min(1).max(64).optional(),
})

const BindTokenKeySchema = z.object({
  endpoint: z.enum(['main', 'dedicated']).default('main'),
  tokenId: z.string().trim().min(1).max(128),
  key: z.string().trim().min(1).max(256),
})

const UpdateTokensSchema = z.object({
  endpoint: z.literal('main').default('main'),
  ids: z.array(z.string().trim().min(1)).min(1).max(100),
  updateFields: z.array(z.string().trim().min(1)).min(1).max(4),
  fields: z.object({
    name: z.string().optional(),
    groupIds: z.array(z.number().int().positive()).optional(),
    routingPriority: z.string().optional(),
    unlimitedQuota: z.boolean().optional(),
  }),
})

const REMOTE_BLOCKED_ACTIONS = new Set([
  'free-tier', 'account', 'accounts', 'balance', 'tokens', 'token-key', 'token',
  'groups', 'token-usage', 'desktop-auth', 'desktop-auth-status', 'desktop-auth-start', 'desktop-auth-cancel',
])

const keyName = z.string().trim().min(1).max(64)
const keyChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), name: keyName, key: credentialHeaderSchema }),
  z.strictObject({ action: z.literal('rename'), id: z.uuid(), name: keyName }),
  z.strictObject({ action: z.literal('remove'), id: z.uuid() }),
])
const channelSelection = z.strictObject({
  source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('personal'), id: z.uuid() }),
    z.strictObject({ kind: z.literal('account'), endpoint: z.enum(['main', 'dedicated']), userId: userIdSchema, id: z.string().min(1) }),
  ]),
  model: z.string().trim().min(1).optional(),
  apiFormat: ApiFormatSchema.optional(),
  group: z.string().optional(),
})

async function catalog(endpoint: 'main' | 'dedicated', key: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!usableKey(key)) throw new EchoFlowApiError('token_invalid', undefined, 'enter a complete key')
  const result = await fetchProviderModels({
    baseUrl: ECHOFLOW_BASE_URLS[endpoint], apiKey: key, echoFlowCatalog: true, signal,
  })
  signal.throwIfAborted()
  if (result.ok === false) {
    if (result.errorCode === 'auth-failed') {
      throw new EchoFlowApiError('token_invalid', result.httpStatus, 'the key was rejected; check its status and permissions')
    }
    if (result.errorCode === 'network' || result.errorCode === 'timeout' || (result.httpStatus ?? 0) >= 500) {
      throw new EchoFlowApiError('service_unavailable', result.httpStatus, 'the model catalog is unavailable; retry later')
    }
    throw new EchoFlowApiError('invalid_response', result.httpStatus, 'the model catalog or its protocols are invalid; refresh the catalog')
  }
  if (!result.models.length) {
    throw new EchoFlowApiError('invalid_response', undefined, 'no models are available; check the key group and permissions')
  }
  return result
}

// Serialize only the local commit. Network reads may complete in either order.
let channelWrites = Promise.resolve()
export function commitChannel<T>(work: () => Promise<T>) {
  const result = channelWrites.then(work)
  channelWrites = result.then(() => {}, () => {})
  return result
}

async function changePersonalKey(input: z.infer<typeof keyChange>, signal: AbortSignal) {
  if (input.action === 'add') {
    const { group } = await catalog('dedicated', input.key, signal)
    return commitChannel(() => {
      signal.throwIfAborted()
      return service.updatePersonalKey({ name: input.name, key: input.key, group })
    })
  }
  return commitChannel(async () => {
    signal.throwIfAborted()
    if (input.action === 'rename') return service.updatePersonalKey({ id: input.id, name: input.name })
    const key = await service.personalKey(input.id)
    const { providers, activeId } = await providerService.listProviders()
    const linked = providers.filter(provider => {
      const source = provider.credentialSource
      return provider.presetId === ECHOFLOW_PRESET_ID && provider.baseUrl === ECHOFLOW_BASE_URLS.dedicated &&
        provider.apiKey === key.key && source?.kind === 'echoflow-token' && source.endpoint === 'dedicated' &&
        source.personal === true && source.accountId === undefined && source.tokenId === input.id
    })
    if (linked.some(provider => provider.id === activeId)) {
      throw ApiError.conflict('Switch the active provider before removing this key.')
    }
    return service.commitPersonalKey({ id: input.id }, async summary => {
      signal.throwIfAborted()
      await providerService.deleteProviders(linked.map(provider => provider.id), signal)
      return summary
    })
  })
}

type ChannelSelection = z.infer<typeof channelSelection>

async function saveKeyProvider(config: CreateProviderInput, signal: AbortSignal) {
  try {
    return await providerService.configureEchoFlowKey(config, signal)
  } catch (error) {
    // The index writer can wrap a cancelled write in a storage error.
    signal.throwIfAborted()
    throw error
  }
}

// Order saves for the same credential from the start of catalog validation.
// A slow model lookup on one line should not block the other line.
const pendingSaves = new Map<string, Promise<void>>()
async function configureChannel(input: ChannelSelection, request: AbortSignal) {
  const { source } = input
  const signal = source.kind === 'account'
    ? AbortSignal.any([request, service.accountSignal(source.endpoint)])
    : request
  if (!input.model) return verifyChannel(input, signal)
  const key = JSON.stringify(source)
  const previous = pendingSaves.get(key) ?? Promise.resolve()
  const result = previous.then(() => verifyChannel(input, signal))
  const tracked = result.then(() => {}, () => {})
  pendingSaves.set(key, tracked)
  try {
    return await result
  } finally {
    if (pendingSaves.get(key) === tracked) pendingSaves.delete(key)
  }
}

async function verifyChannel(input: ChannelSelection, signal: AbortSignal) {
  const { source, model } = input
  signal.throwIfAborted()
  const endpoint = source.kind === 'personal' ? 'dedicated' : source.endpoint
  const readToken = () => source.kind === 'personal'
    ? service.personalKey(source.id)
    : service.selectAccountToken(source.endpoint, source.id, source.userId)
  const token = await readToken()
  const { models, group } = await catalog(endpoint, token.key, signal)
  const currentGroup = source.kind === 'personal' ? group : group ?? token.group
  return commitChannel(async () => {
    const current = await readToken()
    signal.throwIfAborted()
    if (token.key !== current.key || current.group !== token.group || current.automatic !== token.automatic) {
      throw new EchoFlowApiError('token_invalid', undefined, 'the token changed; refresh the catalog')
    }
    if (!model) {
      if (source.kind === 'personal' && currentGroup !== current.group) {
        await service.updatePersonalKey({ id: source.id, group: currentGroup })
      }
      return { models, group: currentGroup }
    }
    const selected = models.find(item => item.id === model)
    if (!selected || currentGroup !== input.group) {
      throw new EchoFlowApiError('invalid_response', undefined, 'the group or model changed; refresh and select a model again')
    }
    const protocol = selected.protocol === 'anthropic_messages' ? 'anthropic' : selected.protocol
    const format = ApiFormatSchema.safeParse(protocol ?? input.apiFormat)
    if (!format.success || (input.apiFormat && input.apiFormat !== format.data)) {
      throw new EchoFlowApiError('invalid_response', undefined, 'select a supported protocol for this model')
    }
    const save = () => saveKeyProvider({
      name: 'EchoFlow' + (endpoint === 'dedicated' ? ' SiHub' : '') + ' · ' + current.name,
      presetId: ECHOFLOW_PRESET_ID, baseUrl: ECHOFLOW_BASE_URLS[endpoint],
      credentialSource: {
        kind: 'echoflow-token', endpoint, tokenId: current.id, tokenName: current.name,
        ...(source.kind === 'personal' ? { personal: true as const } : { accountId: source.userId }),
      },
      apiKey: current.key, apiFormat: format.data, authStrategy: 'auth_token', runtimeKind: 'anthropic_compatible',
      models: { main: model, haiku: model, sonnet: model, opus: model },
    }, signal)
    const id = source.kind === 'personal'
      ? await service.commitPersonalKey({ id: source.id, group: currentGroup }, save)
      : await save()
    return { id, models, group: currentGroup }
  })
}

const EchoFlowHeaderValue = headerString(512)
const EchoFlowAccountCredentialSchema = z.discriminatedUnion('kind', [
  z.object({
    endpoint: z.enum(['main', 'dedicated']).default('main'),
    kind: z.literal('session'),
    cookie: headerString(16 * 1024),
    userId: userIdSchema,
    // The sign-in window's own client identity. The gateway binds the session
    // to it, so the server has to replay it on every later call.
    userAgent: EchoFlowHeaderValue.optional(),
    acceptLanguage: EchoFlowHeaderValue.optional(),
  }),
  z.object({
    endpoint: z.literal('dedicated'),
    kind: z.literal('bearer'),
    accessToken: credentialHeaderSchema,
    userId: userIdSchema,
  }),
])

export function hasSiteSessionBridgeToken(req: Request): boolean {
  const expected = process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN ?? ''
  const supplied = req.headers.get('x-echoflow-site-session-bridge') ?? ''
  const expectedBytes = Buffer.from(expected)
  const suppliedBytes = Buffer.from(supplied)
  return expectedBytes.length > 0
    && expectedBytes.length === suppliedBytes.length
    && timingSafeEqual(expectedBytes, suppliedBytes)
}

export async function handleEchoFlowApi(
  req: Request,
  _url: URL,
  segments: string[],
  context: { remoteBrowser?: boolean } = {},
): Promise<Response> {
  try {
    const action = segments[2]

    if (context.remoteBrowser && (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || REMOTE_BLOCKED_ACTIONS.has(action ?? ''))) {
      return Response.json({ error: 'desktop_only' }, { status: 403 })
    }

    if (action === 'personal-keys' || action === 'channel') {
      if (context.remoteBrowser) return Response.json({ error: 'desktop_only' }, { status: 403 })
      const headers = { 'Cache-Control': 'no-store' }
      if (action === 'personal-keys' && req.method === 'GET') {
        return Response.json({ keys: await service.personalKeys() }, { headers })
      }
      if (req.method !== 'POST') return Response.json({ error: 'invalid_request' }, { status: 405 })
      const body: unknown = await req.json().catch(() => null)
      const result = action === 'personal-keys'
        ? { key: await changePersonalKey(keyChange.parse(body), req.signal) }
        : await configureChannel(channelSelection.parse(body), req.signal)
      return Response.json(result, { headers })
    }

    if (!action && req.method === 'GET') {
      const accounts = await service.getAccounts()
      return Response.json({ account: accounts.main, accounts })
    }

    if (action === 'account' && segments[3] === 'credential' && req.method === 'POST') {
      if (context.remoteBrowser) return Response.json({ error: 'desktop_only' }, { status: 403 })
      if (!hasSiteSessionBridgeToken(req)) return Response.json({ error: 'desktop_bridge_required' }, { status: 403 })
      const input = EchoFlowAccountCredentialSchema.parse(await req.json())
      return Response.json({
        account: await service.setCredential(
          input.endpoint,
          input.kind === 'session'
            ? {
                kind: 'session',
                userId: input.userId,
                cookie: input.cookie,
                ...(input.userAgent
                  ? { browser: { userAgent: input.userAgent, ...(input.acceptLanguage ? { acceptLanguage: input.acceptLanguage } : {}) } }
                  : {}),
              }
            : { kind: 'bearer', userId: input.userId, accessToken: input.accessToken },
        ),
      })
    }

    if (action === 'account') {
      if (req.method === 'POST') {
        const input = BindAccountSchema.parse(await req.json())
        return Response.json({ account: await service.bindAccount(input.userId, input.managementToken, input.endpoint) })
      }
      if (req.method === 'PUT') {
        const input = z.object({ endpoint: z.enum(['main', 'dedicated']).default('main') }).parse(await req.json())
        return Response.json({ account: await service.refreshAccount(input.endpoint) })
      }
      if (req.method === 'DELETE') {
        const input = z.object({ endpoint: z.enum(['main', 'dedicated']).default('main') }).parse(await req.json().catch(() => ({})))
        if (input.endpoint === 'main') await echoFlowMainFreeService.revoke()
        await service.disconnectAccount(input.endpoint)
        return Response.json({ ok: true })
      }
      if (req.method === 'PATCH') {
        const input = UpdateEndpointSchema.parse(await req.json())
        return Response.json({ account: await service.updateEndpoint(input.endpoint) })
      }
    }

    if (action === 'provider' && req.method === 'POST') {
      const input = EchoFlowProviderSchema.parse(await req.json())
      const { endpoint, tokenId, userId, ...providerInput } = input
      const signal = AbortSignal.any([req.signal, service.accountSignal(endpoint)])
      const provider = await commitChannel(async () => {
        const token = await service.selectAccountToken(endpoint, tokenId, userId)
        signal.throwIfAborted()
        const config: CreateProviderInput = {
          ...providerInput,
          presetId: ECHOFLOW_PRESET_ID,
          apiKey: token.key,
          credentialSource: {
            kind: 'echoflow-token',
            ...(userId && { accountId: userId }),
            endpoint,
            tokenId: token.id,
            tokenName: token.name,
          },
          baseUrl: ECHOFLOW_BASE_URLS[endpoint],
        }
        if (!userId) return providerService.addProvider(config)
        const id = await saveKeyProvider(config, signal)
        return providerService.getProvider(id)
      })
      return Response.json({ provider: toPublicProvider(provider) }, { status: 201 })
    }

    if (action === 'free-tier' && req.method === 'GET') {
      return Response.json(
        { status: await echoFlowMainFreeService.status(_url.searchParams.get('refresh') === '1', req.signal) },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    }

    if (action === 'free-provider' && req.method === 'POST') {
      const input = FreeProviderSchema.parse(await req.json())
      const prepareSignal = AbortSignal.any([req.signal, service.accountCredentialSignal('main')])
      const prepared = await echoFlowMainFreeService.prepareProvider(input, prepareSignal)
      const signal = AbortSignal.any([req.signal, service.accountSignal('main')])
      signal.throwIfAborted()
      const account = await service.getAccount('main')
      if (!account || account.live === false || account.userId !== prepared.source.accountId) {
        throw new EchoFlowApiError('token_invalid', undefined, 'the signed-in account changed; refresh the account')
      }
      await service.selectAccountToken('main', prepared.source.tokenId, prepared.source.accountId)
      signal.throwIfAborted()
      const id = await commitChannel(() => providerService.configureEchoFlowMainFree(
        prepared.source,
        prepared.main,
        signal,
        input.name ?? `EchoFlow · ${prepared.source.tokenName}`,
      ))
      const provider = await providerService.getProvider(id)
      return Response.json({ provider: toPublicProvider(provider) }, { status: 201 })
    }

    if (action === 'reset-token-key' && req.method === 'POST') {
      const input = z.object({
        endpoint: z.literal('main').default('main'),
        tokenId: z.string().trim().min(1),
      }).parse(await req.json())
      const token = await service.resetAccountTokenKey(input.endpoint, input.tokenId)
      const account = await service.getAccount(input.endpoint)
      if (account) {
        await providerService.updateEchoFlowAccountTokenKey(input.endpoint, token.id, account.userId, token.key)
      }
      return Response.json({ token: { id: token.id, name: token.name, keyPreview: maskKey(token.key) } })
    }

    if (action === 'create-token' && req.method === 'POST') {
      const input = CreateEchoFlowTokenSchema.parse(await req.json())
      return Response.json({ account: await service.createAccountToken(input.endpoint, input.name) })
    }

    if (action === 'bind-token-key' && req.method === 'POST') {
      const input = BindTokenKeySchema.parse(await req.json())
      const token = await service.bindAccountTokenKey(input.endpoint, input.tokenId, input.key)
      const account = await service.getAccount(input.endpoint)
      if (account && token.keyPreview) {
        const full = await service.selectAccountToken(input.endpoint, token.id, account.userId).catch(() => null)
        if (full?.key) await providerService.updateEchoFlowAccountTokenKey(input.endpoint, token.id, account.userId, full.key)
      }
      return Response.json({ token })
    }

    if (action === 'update-tokens' && req.method === 'PUT') {
      const input = UpdateTokensSchema.parse(await req.json())
      const tokens = await service.updateAccountTokens(input.endpoint, input)
      return Response.json({ tokens })
    }

    if (action === 'groups' && req.method === 'GET') {
      const endpoint = z.enum(['main', 'dedicated']).default('main').parse(_url.searchParams.get('endpoint') ?? 'main')
      return Response.json(await service.listAccountGroups(endpoint), { headers: { 'Cache-Control': 'no-store' } })
    }

    if (action === 'token-usage' && req.method === 'GET') {
      const params = _url.searchParams
      const startRaw = params.get('startTimestamp')
      const endRaw = params.get('endTimestamp')
      const result = await service.getAccountTokenUsage('main', {
        ...(startRaw !== null ? { startTimestamp: Number(startRaw) } : {}),
        ...(endRaw !== null ? { endTimestamp: Number(endRaw) } : {}),
      })
      const account = await service.getAccount('main')
      const tokenUsage: Record<string, number> = {}
      for (const token of account?.tokens ?? []) {
        if (token.name in result.usage) tokenUsage[token.id] = result.usage[token.name]!
      }
      return Response.json({ ...result, tokenUsage }, { headers: { 'Cache-Control': 'no-store' } })
    }

    if (action === 'desktop-auth-start' && req.method === 'POST') {
      const result = await echoFlowDesktopAuthService.startDesktopAuth()
      return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
    }

    if (action === 'desktop-auth-status' && req.method === 'GET') {
      const attemptId = _url.searchParams.get('attemptId') ?? ''
      if (!attemptId || attemptId.length > 128) return Response.json({ error: 'invalid_request' }, { status: 400 })
      return Response.json(echoFlowDesktopAuthService.getDesktopAuthStatus(attemptId), { headers: { 'Cache-Control': 'no-store' } })
    }

    if (action === 'desktop-auth-cancel' && req.method === 'POST') {
      const input = z.object({ attemptId: z.string().trim().min(1).max(128) }).parse(await req.json())
      return Response.json(echoFlowDesktopAuthService.cancelDesktopAuth(input.attemptId), { headers: { 'Cache-Control': 'no-store' } })
    }

    if (action === 'token' && req.method === 'POST') {
      const input = EchoFlowTokenSchema.parse(await req.json())
      const token = await service.selectAccountToken(input.endpoint, input.tokenId)
      return Response.json({ token: { id: token.id, name: token.name, key: token.key } })
    }

    if (action === 'models' && req.method === 'POST') {
      const input = EchoFlowModelsSchema.parse(await req.json())
      const token = await service.selectAccountToken(input.endpoint, input.tokenId, input.userId)
      const result = await fetchProviderModels({
        baseUrl: ECHOFLOW_BASE_URLS[input.endpoint],
        apiKey: token.key,
      })
      if (input.endpoint !== 'main') return Response.json(result)
      const priced = await applyMainStationPricingFilter(result, ECHOFLOW_BASE_URLS.main, { enabled: !input.raw })
      if (priced.ok) {
        const capabilityMap = await fetchMainStationCapabilityMap(new MainStationContentClient(), { providerScope: 'echoflow' })
          .catch(() => new Map())
        if (capabilityMap.size > 0) {
          priced.models = applyMissingCapabilityLimits(priced.models, capabilityMap)
        }
      }
      return Response.json(priced)
    }

    if (action === 'test-provider' && req.method === 'POST') {
      const input = EchoFlowTestSchema.parse(await req.json())
      const token = await service.selectAccountToken(input.endpoint, input.tokenId, input.userId)
      const { endpoint: _endpoint, tokenId: _tokenId, ...testInput } = input
      return Response.json({
        result: await providerService.testProviderConfig({
          ...testInput,
          apiKey: token.key,
          baseUrl: ECHOFLOW_BASE_URLS[input.endpoint],
        }),
      })
    }

    if (action === 'select-token' && req.method === 'POST') {
      const input = SelectTokenSchema.parse(await req.json())
      const token = await service.selectAccountToken(input.endpoint, input.tokenId)
      if (!input.providerId) {
        return Response.json({
          token: {
            id: token.id,
            name: token.name,
            keyPreview: maskKey(token.key),
          },
        })
      }
      const provider = await providerService.getProvider(input.providerId)
      if (provider.presetId !== ECHOFLOW_PRESET_ID) return Response.json({ error: 'invalid_provider' }, { status: 400 })
      const updated = await providerService.updateProvider(input.providerId, {
        apiKey: token.key,
        baseUrl: ECHOFLOW_BASE_URLS[input.endpoint],
        credentialSource: {
          kind: 'echoflow-token',
          endpoint: input.endpoint,
          tokenId: token.id,
          tokenName: token.name,
        },
      })
      return Response.json({ provider: { id: updated.id } })
    }

    return Response.json({ error: 'not_found' }, { status: 404 })
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json({ error: 'invalid_request' }, { status: 400 })
    }
    if (error instanceof EchoFlowMainFreeError) {
      const httpStatus = error.code === 'model_not_free' ? 400
        : error.code === 'session_required' || error.code === 'token_unavailable' ? 400
          : 502
      return Response.json(
        { error: error.code, ...(error.detail ? { detail: error.detail } : {}) },
        { status: httpStatus },
      )
    }
    if (error instanceof EchoFlowApiError) {
      return Response.json(
        { error: error.code, ...(error.detail ? { detail: error.detail } : {}) },
        { status: ['token_invalid', 'invalid_request', 'invalid_key_format', 'token_key_mismatch'].includes(error.code) ? 400 : 502 },
      )
    }
    return errorResponse(error)
  }
}
