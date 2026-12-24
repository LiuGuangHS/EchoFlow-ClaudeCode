import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleApiRequest } from '../router.js'
import { diagnosticsService } from '../services/diagnosticsService.js'
import { ProviderService } from '../services/providerService.js'
import { buildModelsUrlCandidates } from '../services/providerModelCatalog.js'

let home: string
let original: Record<string, string | undefined>
const fixtureEnv = ['HOME', 'CLAUDE_CONFIG_DIR', 'AWS_BEARER_TOKEN_BEDROCK']
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'cloud-provider-'))
  original = Object.fromEntries(fixtureEnv.map(name => [name, process.env[name]]))
  process.env.HOME = process.env.CLAUDE_CONFIG_DIR = home
  process.env.AWS_BEARER_TOKEN_BEDROCK = 'fixture-ambient-aws'
})

afterEach(async () => {
  await diagnosticsService.drainForMigration()
  for (const [name, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  await rm(home, { recursive: true, force: true })
})

async function route(path: string, body?: unknown, method = body ? 'POST' : 'GET') {
  const url = new URL('/api/providers' + path, 'http://localhost')
  const response = await handleApiRequest(new Request(url, { method, body: JSON.stringify(body) }), url)
  return { status: response.status, ...await response.json() }
}

const google = { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }
const bedrock = { output: { message: { content: [{ text: 'ok' }] } }, stopReason: 'end_turn' }
const aws = 'https://bedrock-runtime.us-east-1.amazonaws.com'
const azure = 'https://fixture.openai.azure.com'
const vertex = 'https://us-east5-aiplatform.googleapis.com/v1/projects/p/locations/us-east5'
const gemini = 'https://generativelanguage.googleapis.com'
const models = { main: 'fixture', opus: 'one', sonnet: 'two', haiku: 'three' }

describe('cloud provider API contract', () => {
  test('an empty Vertex key resolves ADC for both saved probes and discovery, even after switching presets', async () => {
    const { GoogleAuth } = await import('google-auth-library')
    const adc = spyOn(GoogleAuth.prototype, 'getAccessToken').mockResolvedValue('fixture-vertex-ambient')
    const calls: Array<[string, string | null]> = []
    const upstream = spyOn(globalThis, 'fetch').mockImplementation((async (url, init) => {
      const headers = new Headers(init?.headers)
      calls.push([String(url), headers.get('authorization')])
      return Response.json(init?.method === 'POST' ? google : { publisherModels: [{ name: 'publishers/google/models/fixture' }] })
    }) as typeof fetch)
    try {
      const config = {
        name: 'Migrated', presetId: 'custom', apiFormat: 'google_vertex', baseUrl: vertex,
        apiKey: '', authStrategy: 'dual_dummy', models,
      }
      const { provider } = await route('', config)
      expect(await route('/models', config)).toMatchObject({ ok: true, models: [{ id: 'fixture' }] })
      const success = { result: { connectivity: { success: true }, proxy: { success: true } } }
      expect(await route('/test', { ...config, modelId: 'fixture' })).toMatchObject(success)
      expect(await route('/' + provider.id + '/test', {})).toMatchObject(success)
      expect(calls).toHaveLength(5)
      expect(calls.every(([url, header]) => url.startsWith('https://us-east5-aiplatform.googleapis.com/') &&
        header === 'Bearer fixture-vertex-ambient')).toBe(true)
      expect(adc).toHaveBeenCalledTimes(5)
    } finally {
      upstream.mockRestore()
      adc.mockRestore()
    }
  })

  test('ambient credentials stay on the matching HTTPS cloud service for both catalog and probes', async () => {
    const { GoogleAuth } = await import('google-auth-library')
    const adc = spyOn(GoogleAuth.prototype, 'getAccessToken').mockResolvedValue('fixture-vertex-ambient')
    const upstream = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}))
    try {
      for (const [apiFormat, baseUrl, apiKey] of [
        ['google_vertex', 'https://gateway.invalid', 'gcloud-adc'],
        ['google_vertex', vertex.replace('https:', 'http:'), ''],
        ['bedrock_converse', 'https://gateway.invalid', 'aws-env'],
        ['bedrock_converse', aws.replace('https:', 'http:'), ''],
      ]) {
        const config = { apiFormat, baseUrl, apiKey, modelId: 'fixture' }
        expect(await route('/models', config)).toMatchObject({ ok: false, errorCode: 'auth-failed' })
        expect(await route('/test', config)).toMatchObject({ result: { connectivity: { success: false, httpStatus: 401 } } })
      }
      expect(upstream).not.toHaveBeenCalled()
      expect(adc).not.toHaveBeenCalled()
    } finally {
      upstream.mockRestore()
      adc.mockRestore()
    }
  })

  test('a legacy preset token is not used for a provider switched to Bedrock environment auth', async () => {
    const service = new ProviderService()
    const provider = await service.addProvider({
      name: 'Changed', presetId: 'magpie', apiFormat: 'bedrock_converse', apiKey: '', baseUrl: aws, models,
    })
    expect((await service.getProviderForProxy(provider.id))?.apiKey).toBe('')
  })

  for (const [apiFormat, baseUrl, apiKey, path, auth, response] of [
    ['gemini', gemini, 'fixture-google', '/v1beta/models/fixture:generateContent', 'x-goog-api-key', google],
    ['google_vertex', vertex, 'Bearer fixture-vertex', '/v1/projects/p/locations/us-east5/publishers/google/models/fixture:generateContent', 'authorization', google],
    ['azure_openai', azure + '?api-version=2024-10-21', 'fixture-azure', '/openai/deployments/fixture/chat/completions', 'api-key',
      { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }],
    ['bedrock_converse', aws, '', '/model/fixture/converse', 'authorization', bedrock],
  ] as const) {
    test(apiFormat + ' persists, reloads, probes draft and saved config using the same endpoint', async () => {
      const config = {
        presetId: 'custom', name: 'Cloud', baseUrl, apiKey, apiFormat, models,
        requestCompatibility: { serviceTier: 'flex', future: { version: 1 }, maxOutputTokens: 8000 },
      }
      const result = await route('', config)
      expect(result.status).toBe(201)
      const id = result.provider.id
      const svc = new ProviderService()
      expect(await svc.getProviderForProxy(id)).toMatchObject({ apiFormat, apiKey, baseUrl })
      expect(await svc.getProviderRuntimeEnv(id)).toMatchObject({ ANTHROPIC_API_KEY: 'proxy-managed' })
      expect(await route('/' + id, { name: 'Edited' }, 'PUT')).toMatchObject({ status: 200 })
      expect((await route('/' + id)).provider).toMatchObject({ ...config, name: 'Edited' })
      const budgets: number[] = []
      const mock = spyOn(globalThis, 'fetch').mockImplementation((async (url, init) => {
        expect(new URL(String(url)).pathname).toEqual(path)
        const headers = new Headers(init?.headers)
        expect(headers.get(auth)).toBe(apiKey || 'Bearer fixture-ambient-aws')
        expect(init?.redirect).toBe('error')
        const body = JSON.parse(String(init?.body))
        if (apiFormat === 'google_vertex') {
          expect(headers.get('x-vertex-ai-llm-shared-request-type')).toBe('flex')
          expect(body).not.toHaveProperty('serviceTier')
        }
        if (apiFormat === 'gemini') expect(body.serviceTier).toBe('flex')
        if (apiFormat === 'azure_openai') expect(body.service_tier).toBe('flex')
        if (apiFormat === 'bedrock_converse') expect(body.serviceTier).toEqual({ type: 'flex' })
        budgets.push(body.inferenceConfig?.maxTokens ?? body.generationConfig?.maxOutputTokens ?? body.max_tokens)
        return Response.json(response)
      }) as typeof fetch)
      try {
        const success = { result: { connectivity: { success: true }, proxy: { success: true } } }
        expect(await route('/test', { ...config, modelId: 'fixture[1m]' })).toMatchObject(success)
        expect(await route('/' + id + '/test', {})).toMatchObject(success)
        expect(budgets).toEqual([16, 64, 16, 64])
      } finally {
        mock.mockRestore()
      }
    })
  }

  test('editing a legacy record keeps unknown settings and lets the user opt into native cloud auth', async () => {
    const { provider } = await route('', { name: 'old', presetId: 'custom', models, baseUrl: aws, apiKey: 'old-key' })
    const file = join(home, 'echoflow-code', 'providers.json')
    const index = JSON.parse(await readFile(file, 'utf8'))
    delete index.providers[0].apiFormat
    index.providers[0].future = { preserved: true }
    index.extra = 42
    await writeFile(file, JSON.stringify(index))
    expect((await route('/' + provider.id)).provider.apiFormat).toBe('anthropic')
    const result = await route('/' + provider.id, { apiFormat: 'bedrock_converse', apiKey: '' }, 'PUT')
    expect(result.status).toBe(200)
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
      extra: 42, providers: [{ future: { preserved: true }, apiKey: '', apiFormat: 'bedrock_converse' }],
    })
  })

  test('an unrecognized persisted protocol keeps its fields but never probes a guessed endpoint', async () => {
    const { provider } = await route('', { name: 'old', presetId: 'custom', models, baseUrl: aws, apiKey: 'fixture-secret' })
    const file = join(home, 'echoflow-code', 'providers.json')
    const index = JSON.parse(await readFile(file, 'utf8'))
    index.providers[0].apiFormat = 'future-cloud'
    await writeFile(file, JSON.stringify(index))
    const upstream = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ output: [] }))
    try {
      const { result } = await route('/' + provider.id + '/test', {})
      expect(upstream).not.toHaveBeenCalled()
      expect(result.connectivity).toMatchObject({ success: false, error: 'Unknown provider protocol' })
      expect((await route('/' + provider.id)).provider.apiFormat).toBe('future-cloud')
    } finally {
      upstream.mockRestore()
    }
  })

  test('auth and quota rejection stop before the second probe and redact ambient credentials', async () => {
    const mock = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ message: 'quota fixture-ambient-aws' }, { status: 429 }))
    try {
      const input = { baseUrl: aws, apiKey: '', modelId: 'fixture' }
      expect((await route('/test', input)).status).toBe(400)
      expect((await route('/test', { ...input, apiFormat: 'gemini' })).status).toBe(400)
      const { result } = await route('/test', { ...input, apiFormat: 'bedrock_converse' })
      expect(result.connectivity).toMatchObject({ success: false, httpStatus: 429 })
      expect(result.connectivity.error).toContain('quota')
      expect(JSON.stringify(result)).not.toContain('fixture-ambient-aws')
      expect(result.proxy).toBeUndefined()
      expect(mock).toHaveBeenCalledTimes(1)
    } finally {
      mock.mockRestore()
    }
  })

  test('cloud catalog roots preserve the publisher, gateway prefix and explicit Azure API version', () => {
    expect(buildModelsUrlCandidates(vertex + '/publishers/anthropic/models/m:rawPredict', { apiFormat: 'google_vertex' })).toEqual([
      'https://us-east5-aiplatform.googleapis.com/v1beta1/publishers/anthropic/models', vertex + '/publishers/anthropic/models',
    ])
    expect(buildModelsUrlCandidates(azure + '/openai/deployments/name?api-version=2025-01-01-preview', { apiFormat: 'azure_openai' }))
      .toEqual([azure + '/openai/models?api-version=2025-01-01-preview'])
    expect(buildModelsUrlCandidates('https://fixture.invalid/bedrock', { apiFormat: 'bedrock_converse' }))
      .toEqual(['https://fixture.invalid/bedrock/foundation-models', 'https://fixture.invalid/bedrock/v1/models'])
  })

  for (const [apiFormat, baseUrl, apiKey, endpoint, auth, payload, id] of [
    ['gemini', gemini, 'fixture-google', gemini + '/v1beta/models', 'x-goog-api-key', { models: [
      { name: 'models/fixture/flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/vector', supportedGenerationMethods: ['embedContent'] },
    ] }, 'fixture/flash'],
    ['google_vertex', vertex, 'Bearer fixture-vertex', 'https://us-east5-aiplatform.googleapis.com/v1beta1/publishers/google/models', 'authorization',
      { publisherModels: [{ name: 'publishers/google/models/gemini-fast' }] }, 'gemini-fast'],
    ['bedrock_converse', aws, '', 'https://bedrock.us-east-1.amazonaws.com/foundation-models', 'authorization',
      { modelSummaries: [{ modelId: 'amazon.nova', providerName: 'Amazon' }] }, 'amazon.nova'],
    ['azure_openai', azure, 'fixture-azure', azure + '/openai/v1/models', 'api-key', { data: [{ id: 'gpt-fixture' }] }, 'gpt-fixture'],
  ] as const) {
    test(apiFormat + ' catalog uses the wire credential and only returns usable identifiers', async () => {
      const mock = spyOn(globalThis, 'fetch').mockImplementation((async (url, init) => {
        expect(String(url)).toBe(endpoint)
        expect(init?.redirect).toBe('error')
        expect(new Headers(init?.headers).get(auth)).toBe(apiKey || 'Bearer fixture-ambient-aws')
        return Response.json(payload)
      }) as typeof fetch)
      try {
        const result = await route('/models', { apiFormat, baseUrl, apiKey, modelsUrl: 'https://invalid.invalid' })
        expect(result).toMatchObject({ status: 200, ok: true, endpoint, models: [{ id }] })
        expect(result.models).toHaveLength(1)
      } finally {
        mock.mockRestore()
      }
    })
  }
})
