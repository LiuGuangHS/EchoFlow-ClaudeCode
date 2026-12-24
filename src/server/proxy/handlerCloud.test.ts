import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { EventStreamCodec } from '@smithy/eventstream-codec'
import { fromUtf8, toUtf8 } from '@smithy/util-utf8'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProviderService } from '../services/providerService.js'
import { resetPersistentStorageMigrationsForTests } from '../services/persistentStorageMigrations.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import type { ApiFormat } from '../types/provider.js'
import { handleProxyRequest } from './handler.js'
import type { AnthropicRequest } from './transform/types.js'

const model = 'gemini-fixture'
const tools = [{ name: 'Lookup', input_schema: { type: 'object', properties: { id: { type: 'integer' } } } }]
const geminiReply = {
  candidates: [{ content: { parts: [{ functionCall: { name: 'Lookup', args: { id: 34 } } }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 33, cachedContentTokenCount: 9, candidatesTokenCount: 6, thoughtsTokenCount: 2 },
}

type Call = { url: string; headers: Headers; body: Record<string, unknown>; redirect?: RequestRedirect; signal?: AbortSignal | null }
const calls: Call[] = []
let respond: (call: Call) => Response | Promise<Response>

function frame(name: string, data: unknown, exception = false) {
  return new EventStreamCodec(toUtf8, fromUtf8).encode({
    headers: {
      ':message-type': { type: 'string', value: exception ? 'exception' : 'event' },
      [exception ? ':exception-type' : ':event-type']: { type: 'string', value: name },
    },
    body: fromUtf8(JSON.stringify(data)),
  })
}

function binary(...frames: Uint8Array[]) {
  const bytes = Buffer.concat(frames)
  return new Response(new ReadableStream({
    start(controller) {
      let cursor = 0
      for (const end of [1, 6, 29, 113, bytes.length]) {
        if (cursor >= bytes.length) break
        controller.enqueue(bytes.subarray(cursor, end))
        cursor = end
      }
      controller.close()
    },
  }), { headers: { 'content-type': 'application/vnd.amazon.eventstream' } })
}

function sse(...data: unknown[]) {
  return new Response(data.map(item => 'data: ' + JSON.stringify(item) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } })
}

async function events(response: Response) {
  expect(response.headers.get('content-type')).toContain('text/event-stream')
  return (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
}

async function request(
  format: string,
  baseUrl: string,
  fields: Partial<AnthropicRequest> = {},
  apiKey = 'mock-cloud-key',
  signal?: AbortSignal,
) {
  const service = new ProviderService()
  const provider = await service.addProvider({
    presetId: 'custom', name: 'Cloud fixture', runtimeKind: 'anthropic_compatible', apiFormat: format as ApiFormat, baseUrl, apiKey,
    models: { main: fields.model ?? model, haiku: '', sonnet: '', opus: '' },
    requestCompatibility: { outputTokenLimit: 256, serviceTier: 'flex' },
  })
  const env = await service.getProviderRuntimeEnv(provider.id)
  expect(env.ANTHROPIC_API_KEY).toBe('proxy-managed')
  expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES).toContain('thinking')
  const req = new Request(env.ANTHROPIC_BASE_URL + '/v1/messages', {
    method: 'POST', signal,
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hello' }], max_tokens: 1024, tools, ...fields }),
  })
  return handleProxyRequest(req, new URL(req.url))
}

describe('cloud requests through the saved-provider proxy', () => {
  let dir: string
  let previous: string | undefined
  let restoreFetch: () => void
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'provider-cloud-'))
    previous = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = dir
    resetSettingsCache()
    resetPersistentStorageMigrationsForTests()
    calls.length = 0
    respond = () => Response.json(geminiReply)
    const mock = spyOn(globalThis, 'fetch').mockImplementation((async (input, init) => {
      const call = {
        url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)),
        redirect: init?.redirect, signal: init?.signal,
      }
      calls.push(call)
      return respond(call)
    }) as typeof fetch)
    restoreFetch = () => mock.mockRestore()
  })
  afterEach(async () => {
    restoreFetch()
    resetPersistentStorageMigrationsForTests()
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    resetSettingsCache()
    await rm(dir, { recursive: true, force: true })
  })

  test('retargets Gemini action URLs, drops stale SSE settings and keeps the gateway route', async () => {
    const response = await request('gemini', 'https://gw.invalid/v1beta/models/old:streamGenerateContent?route=test&alt=SSE#fragment', {
      model: 'models/team/new+model',
    })
    expect(calls[0]?.url).toBe('https://gw.invalid/v1beta/models/team/new%2Bmodel:generateContent?route=test')
    expect(calls[0]?.redirect).toBe('error')
    expect(calls[0]?.headers.get('x-goog-api-key')).toBe('mock-cloud-key')
    expect(await response.json()).toMatchObject({
      stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Lookup', input: { id: 34 } }],
      usage: { input_tokens: 24, cache_read_input_tokens: 9, output_tokens: 8 },
    })
  })

  test('Vertex uses the project publisher route and the configured identity on continuations', async () => {
    const base = 'https://aiplatform.googleapis.com/v1/projects/p/locations/global'
    respond = () => calls.length === 1
      ? Response.json({ candidates: [{ finishReason: 'CONTINUATION', continuationToken: 'more' }] })
      : Response.json(geminiReply)
    const response = await request('google_vertex', base, { model: 'publishers/google/models/gemini-fixture' }, 'Bearer mock-vertex')
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(call.url).toBe(base + '/publishers/google/models/gemini-fixture:generateContent')
      expect(call.headers.get('authorization')).toBe('Bearer mock-vertex')
      expect(call.headers.has('x-goog-api-key')).toBe(false)
      expect(call.headers.get('x-vertex-ai-llm-shared-request-type')).toBe('flex')
      expect(call.redirect).toBe('error')
      expect(call.body).toMatchObject({
        generationConfig: { maxOutputTokens: 256 },
        tools: [{ functionDeclarations: [{ name: 'Lookup', parametersJsonSchema: { type: 'object' } }] }],
      })
    }
    expect(calls[1]?.body.continuationToken).toBe('more')
    expect(await response.json()).toMatchObject({ stop_reason: 'tool_use' })
  })

  test('Azure deployment uses the API key header and Chat contract with a hard cap', async () => {
    respond = () => Response.json({
      id: 'a', choices: [{ message: { content: null, tool_calls: [
        { id: 'az1', type: 'function', function: { name: 'Lookup', arguments: '{"id":34}' } },
      ] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 15, completion_tokens: 7 },
    })
    const response = await request('azure_openai', 'https://gateway.invalid/openai/deployments/team?api-version=2025-01-01-preview', { model: 'gpt-5' })
    expect(calls[0]?.url).toBe('https://gateway.invalid/openai/deployments/team/chat/completions?api-version=2025-01-01-preview')
    expect(calls[0]?.headers.get('api-key')).toBe('mock-cloud-key')
    expect(calls[0]?.headers.has('authorization')).toBe(false)
    expect(calls[0]?.redirect).toBe('error')
    expect(calls[0]?.body).toMatchObject({
      max_completion_tokens: 256, tools: [{ function: { name: 'Lookup', parameters: tools[0]!.input_schema } }],
    })
    expect(await response.json()).toMatchObject({
      stop_reason: 'tool_use', content: [{ id: 'az1', input: { id: 34 } }],
      usage: { input_tokens: 15, output_tokens: 7 },
    })
  })

  test('Bedrock uses Converse with an encoded model and normalizes usage and tool calls', async () => {
    respond = () => Response.json({
      output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: 'b1', name: 'Lookup', input: { id: 34 } } }] } },
      stopReason: 'tool_use', usage: { inputTokens: 10, outputTokens: 4, cacheReadInputTokens: 5, cacheWriteInputTokens: 8 },
    }, { headers: { 'x-amzn-requestid': 'fixture-id' } })
    const response = await request('bedrock_converse', 'https://bedrock-runtime.us-west-2.amazonaws.com', { model: 'us.anthropic.claude-fixture:0' })
    expect(calls[0]?.url).toBe('https://bedrock-runtime.us-west-2.amazonaws.com/model/us.anthropic.claude-fixture%3A0/converse')
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer mock-cloud-key')
    expect(calls[0]?.redirect).toBe('error')
    expect(calls[0]?.body).toMatchObject({
      inferenceConfig: { maxTokens: 256 }, serviceTier: { type: 'flex' },
      toolConfig: { tools: [{ toolSpec: { name: 'Lookup', inputSchema: { json: tools[0]!.input_schema } } }] },
    })
    expect(await response.json()).toMatchObject({
      id: 'msg_fixture-id', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'b1', name: 'Lookup', input: { id: 34 } }],
      usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 5, cache_creation_input_tokens: 8 },
    })
  })

  test('Bedrock streams signed reasoning, split tool input and usage after messageStop via SigV4', async () => {
    const base = 'https://bedrock-runtime.ca-central-1.amazonaws.com'
    respond = () => binary(
      frame('messageStart', { role: 'assistant' }),
      frame('contentBlockDelta', { contentBlockIndex: 0, delta: { reasoningContent: { text: '想', signature: 'signed' } } }),
      frame('contentBlockStop', { contentBlockIndex: 0 }),
      frame('contentBlockStart', { contentBlockIndex: 1, start: { toolUse: { toolUseId: 'tool-1', name: 'Lookup' } } }),
      frame('contentBlockDelta', { contentBlockIndex: 1, delta: { toolUse: { input: '{"id":' } } }),
      frame('contentBlockDelta', { contentBlockIndex: 1, delta: { toolUse: { input: '42}' } } }),
      frame('contentBlockStop', { contentBlockIndex: 1 }),
      frame('messageStop', { stopReason: 'tool_use' }),
      frame('metadata', { usage: { inputTokens: 12, outputTokens: 7, cacheReadInputTokens: 6, cacheWriteInputTokens: 3 } }),
    )
    const response = await request('bedrock_converse', base, {
      model: 'arn:aws:bedrock:ca-central-1:000000000000:inference-profile/fixture:0', stream: true,
    }, 'ASIAEXAMPLE0000000000:mock-secret:mock:session')
    expect(calls[0]?.url).toBe(base + '/model/arn%3Aaws%3Abedrock%3Aca-central-1%3A000000000000%3Ainference-profile%2Ffixture%3A0/converse-stream')
    expect(calls[0]?.headers.get('authorization')).toContain('/ca-central-1/bedrock/aws4_request')
    expect(calls[0]?.headers.get('x-amz-security-token')).toBe('mock:session')
    const output = await events(response)
    expect(output.map(event => event.type)).toEqual([
      'message_start', 'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop',
      'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop',
    ])
    expect(output[2].delta.thinking).toBe('想')
    expect(output[3].delta.signature).toBe('signed')
    expect(output[5].content_block).toEqual({ type: 'tool_use', id: 'tool-1', name: 'Lookup', input: {} })
    expect(output[6].delta.partial_json + output[7].delta.partial_json).toBe('{"id":42}')
    expect(output[9]).toMatchObject({
      delta: { stop_reason: 'tool_use' },
      usage: { input_tokens: 12, output_tokens: 7, cache_read_input_tokens: 6, cache_creation_input_tokens: 3 },
    })
  })

  test('Bedrock never releases a tool call before the terminal reason and final metadata are known', async () => {
    for (const [reason, input, expected] of [
      ['max_tokens', '{"id":', 'max_tokens'],
      ['guardrail_intervened', '{"id":1}', 'refusal'],
      ['model_context_window_exceeded', '{"id":1}', 'model_context_window_exceeded'],
      ['tool_use', '{"id":1}', 'error'],
      ['tool_use', '{"id":', 'error'],
    ] as const) {
      respond = () => binary(
        frame('messageStart', { role: 'assistant' }),
        frame('contentBlockStart', { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'tool-1', name: 'Lookup' } } }),
        frame('contentBlockDelta', { contentBlockIndex: 0, delta: { toolUse: { input } } }),
        frame('contentBlockStop', { contentBlockIndex: 0 }),
        frame('contentBlockDelta', { contentBlockIndex: 1, delta: { text: 'remaining text' } }),
        frame('contentBlockStop', { contentBlockIndex: 1 }),
        frame('messageStop', { stopReason: reason }),
        reason === 'tool_use' && input.endsWith('}')
          ? frame('throttlingException', { message: 'slow down' }, true)
          : frame('metadata', { usage: { inputTokens: 11, outputTokens: 5 } }),
      )
      const output = await events(await request('bedrock_converse', 'https://gw.invalid', { stream: true }))
      expect(output.some(event => event.content_block?.type === 'tool_use' || event.delta?.type === 'input_json_delta')).toBe(false)
      if (expected === 'error') {
        expect(output.at(-1)?.type).toBe('error')
      } else {
        expect(output.at(-2)).toMatchObject({ delta: { stop_reason: expected }, usage: { input_tokens: 11, output_tokens: 5 } })
        expect(output.find(event => event.delta?.text === 'remaining text')?.index).toBe(0)
      }
    }
  })

  test('a damaged frame, early EOF or late exception cannot complete a Bedrock tool turn', async () => {
    const start = frame('messageStart', { role: 'assistant' })
    const stop = frame('messageStop', { stopReason: 'end_turn' })
    const damaged = stop.slice()
    damaged[damaged.length - 1] ^= 1
    for (const frames of [
      [start], [start, damaged], [start, stop.slice(0, -1)],
      [start, stop, frame('throttlingException', { message: 'Slow down mock-cloud-key' }, true)],
    ]) {
      respond = () => binary(...frames)
      const output = await events(await request('bedrock_converse', 'https://gw.invalid', { stream: true }))
      expect(output.at(-1)?.type).toBe('error')
      expect(output.some(event => event.type === 'message_stop' || event.type === 'message_delta')).toBe(false)
      if (frames.length === 3) {
        expect(output.at(-1)?.error).toEqual({ type: 'rate_limit_error', message: 'Slow down [redacted]' })
      }
    }
  })

  for (const format of ['gemini', 'google_vertex']) {
    test(format + ' streams tool calls and cache-aware usage with a single credential', async () => {
      respond = () => sse(geminiReply)
      const vertex = format === 'google_vertex'
      const base = vertex ? 'https://aiplatform.googleapis.com' : 'https://gateway.invalid'
      const output = await events(await request(format, base, { stream: true }))
      const prefix = vertex ? '/v1/publishers/google' : '/v1beta'
      expect(calls[0]?.url).toBe(base + prefix + '/models/gemini-fixture:streamGenerateContent?alt=sse')
      expect(calls[0]?.headers.get('x-goog-api-key')).toBe('mock-cloud-key')
      expect(calls[0]?.headers.has('authorization')).toBe(false)
      expect(output.some(event => event.content_block?.name === 'Lookup')).toBe(true)
      expect(output.at(-2)).toMatchObject({
        delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 24, cache_read_input_tokens: 9, output_tokens: 8 },
      })
      expect(output.at(-1).type).toBe('message_stop')
    })
  }

  test('Vertex Claude honors an explicit publisher, removes model and uses rawPredict', async () => {
    const base = 'https://gw.invalid/v1/projects/p/locations/us-east5/publishers/anthropic'
    const answer = { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'yes' }], stop_reason: 'end_turn' }
    respond = () => Response.json(answer)
    const reply = await request('google_vertex', base + '?route=beta', { model: 'custom@1' }, 'ya29.mock')
    expect(await reply.json()).toEqual(answer)
    expect(calls[0]?.url).toBe(base + '/models/custom%401:rawPredict?route=beta')
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer ya29.mock')
    expect(calls[0]?.body).toMatchObject({ anthropic_version: 'vertex-2023-10-16', max_tokens: 256 })
    expect(calls[0]?.body).not.toHaveProperty('model')
    respond = () => new Response('event: message_stop\ndata: {"type":"message_stop"}\n\n')
    const stream = await request('google_vertex', base, { stream: true, model: 'custom' }, 'ya29.mock')
    expect(await events(stream)).toEqual([{ type: 'message_stop' }])
    expect(calls[1]?.url).toBe(base + '/models/custom:streamRawPredict')
  })

  test('Azure Entra v1 streaming preserves tool deltas and usage tails', async () => {
    respond = () => sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'az', function: { name: 'Lookup', arguments: '{"id":7}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 19, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 5 } } },
    )
    const output = await events(await request('azure_openai', 'https://east.services.ai.azure.com', { stream: true, model: 'prod' }, 'Bearer entra'))
    expect(calls[0]?.url).toBe('https://east.services.ai.azure.com/openai/v1/chat/completions')
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer entra')
    expect(calls[0]?.headers.has('api-key')).toBe(false)
    expect(calls[0]?.body.stream_options).toEqual({ include_usage: true })
    expect(output.some(event => event.delta?.partial_json === '{"id":7}')).toBe(true)
    expect(output.at(-2)).toMatchObject({
      delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 14, cache_read_input_tokens: 5, output_tokens: 9 },
    })
    expect(output.at(-1).type).toBe('message_stop')
  })

  test('Azure and Vertex raw streams redact upstream errors without rewriting normal output', async () => {
    const error = { type: 'error', error: { type: 'authentication_error', message: 'Rejected mock-credential' } }
    for (const [format, base] of [
      ['azure_openai', 'https://gateway.invalid'],
      ['google_vertex', 'https://gateway.invalid/v1/publishers/anthropic'],
    ] as const) {
      respond = () => new Response('event: error\ndata: ' + JSON.stringify(error) + '\n\n')
      const response = await request(format, base, { stream: true }, 'Bearer mock-credential')
      const output = await events(response)
      expect(output.at(-1)?.type).toBe('error')
      expect(output.at(-1)?.error.message).toBe('Rejected [redacted]')
    }
  })

  test('invalid output limits and unknown cloud formats fail before forwarding', async () => {
    const invalid = await request('bedrock_converse', 'https://gw.invalid', {
      model: 'anthropic.claude-fixture', thinking: { type: 'enabled', budget_tokens: 1024 },
    })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ error: { type: 'invalid_request_error' } })
    const unknown = await request('future_cloud_protocol', 'https://gw.invalid')
    expect(unknown.status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  test('cancelling while a Gemini continuation awaits headers stops the in-flight fetch', async () => {
    const started = Promise.withResolvers<void>()
    respond = call => {
      if (calls.length === 1) return sse({ candidates: [{ finishReason: 'CONTINUATION', continuationToken: 'next' }] })
      started.resolve()
      return new Promise((_, reject) => call.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    }
    const stream = await request('google_vertex', 'https://gateway.invalid', { stream: true })
    await started.promise
    await stream.body?.cancel()
    expect(calls[1]?.signal?.aborted).toBe(true)
    expect(calls).toHaveLength(2)
  })

  for (const format of ['gemini', 'google_vertex', 'azure_openai', 'bedrock_converse']) {
    test(format + ' cancels the upstream reader and a pending inference without replay', async () => {
      let cancelled = false
      respond = () => new Response(new ReadableStream({ cancel() { cancelled = true } }))
      const response = await request(format, 'https://gw.invalid', { stream: true })
      await response.body!.cancel()
      expect(cancelled).toBe(true)
      const controller = new AbortController()
      respond = async call => {
        controller.abort()
        call.signal?.throwIfAborted()
        throw new Error('Request signal did not propagate')
      }
      const aborted = await request(format, 'https://gw.invalid', {}, 'mock-cloud-key', controller.signal)
      expect(aborted.ok).toBe(false)
      expect(calls[1]?.signal?.aborted).toBe(true)
      expect(calls).toHaveLength(2)
    })

    test(format + ' preserves status and redacts credentials on HTTP and network errors', async () => {
      for (const [status, type] of [[401, 'authentication_error'], [403, 'permission_error'], [429, 'rate_limit_error'], [502, 'api_error']] as const) {
        respond = () => {
          if (status === 502) throw new Error('connection closed mock-cloud-key')
          return Response.json({ message: 'provider detail mock-cloud-key' }, { status })
        }
        const result = await request(format, 'https://gw.invalid', {})
        expect(result.status).toBe(status)
        const body = await result.json()
        expect(body.error.type).toBe(type)
        expect(body.error.message).toContain(status === 502 ? 'connection closed' : 'provider detail')
        expect(body.error.message).not.toContain('mock-cloud-key')
      }
      expect(calls).toHaveLength(4)
    })
  }
})
