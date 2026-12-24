/**
 * Proxy Handler — protocol-translating reverse proxy for OpenAI-compatible APIs.
 *
 * Receives Anthropic Messages API requests from the CLI, transforms them to
 * OpenAI Chat Completions or Responses API format, forwards to the upstream
 * provider, and transforms the response back to Anthropic format.
 *
 * Derived from cc-switch (https://github.com/farion1231/cc-switch)
 * Original work by Jason Young, MIT License
 */

import { getOpenAIPolicyError } from '../../services/openaiAuth/policyError.js'
import { cloudResponseToAnthropic, openaiTarget, prepareCloudRequest, type CloudTarget } from './cloudProtocol.js'
import { cloudErrorRedactor, cloudErrorType, cloudFailure, redactCloudStreamErrors } from './cloudErrors.js'
import { isAzureOpenAIEndpoint } from './openaiEndpoint.js'
import { normalizeAnthropicBaseUrl } from '../../services/api/anthropicBaseUrl.js'
import { buildProviderMediaFetch } from '../../services/api/providerMedia/fetch.js'
import { createGunzip, createInflate } from 'node:zlib'

import { isProcessProxyReference, ProviderService } from '../services/providerService.js'
import { echoFlowSiHubOAuthService } from '../services/echoFlowSiHubOAuthService.js'
import { EchoFlowMainFreeError, echoFlowMainFreeService } from '../services/echoFlowMainFreeService.js'
import {
  ECHOFLOW_MAIN_FREE_STREAM_IDLE_TIMEOUT_MS,
  classifyEchoFlowMainFreeFailure,
  classifyEchoFlowMainFreeHttpFailure,
  echoFlowMainFreeRetryAfterMs,
  runEchoFlowMainFreeWithRetry,
  type EchoFlowMainFreeAttemptResult,
  type EchoFlowMainFreeFailure,
} from './echoFlowMainFreeRetry.js'
import { peekEchoFlowMainFreeStream } from './echoFlowMainFreeStream.js'
import { diagnosticsService } from '../services/diagnosticsService.js'
import type { ProviderAuthStrategy } from '../types/provider.js'
import { resolvePromptCacheKey } from './promptCacheKey.js'
import {
  getOpenAIChatImageContentMode,
  isOpenAIChatImageRejection,
  rememberOpenAIChatTextOnlyModel,
} from './openaiChatImageSupport.js'
import {
  findOpenAIChatReasoningFieldRejection,
  getOpenAIChatUnsupportedReasoningFields,
  rememberOpenAIChatUnsupportedReasoningField,
  type OpenAIChatReasoningField,
} from './openaiChatReasoningFieldSupport.js'
import { anthropicToOpenaiChat, type OpenAIChatImageContentMode } from './transform/anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from './transform/anthropicToOpenaiResponses.js'
import { RequestCompatibilityError, resolveRequestCompatibility, type RequestCompatibilityOptions } from './transform/requestCompatibility.js'
import { ProtocolTraceObserver, observeProtocolStream, type ProtocolTraceTransport } from './protocolTrace.js'
import { OUTPUT_BUDGET_SOURCE_HEADER } from '../../services/api/outputBudget.js'
import { hoistToolResultMediaForCompatibility, shouldHoistNestedToolResultMedia } from './transform/anthropicMediaHoist.js'
import { openaiChatToAnthropic } from './transform/openaiChatToAnthropic.js'
import { openaiResponsesToAnthropic } from './transform/openaiResponsesToAnthropic.js'
import { openaiChatStreamToAnthropic } from './streaming/openaiChatStreamToAnthropic.js'
import { openaiResponsesStreamToAnthropic } from './streaming/openaiResponsesStreamToAnthropic.js'
import { GeminiUpstreamError, geminiErrorMessage, geminiStreamToAnthropic } from './streaming/geminiStreamToAnthropic.js'
import { bedrockConverseStreamToAnthropic } from './streaming/bedrockConverseToAnthropic.js'
import type { AnthropicRequest } from './transform/types.js'
import { getProxyFetchOptions } from '../../utils/proxy.js'
import {
  getNetworkProxyFetchOptions,
  loadNetworkSettings,
  type NetworkSettings,
  resolveProviderNetworkSettings,
} from '../services/networkSettings.js'
import { normalizeModelStringForAPI } from '../../utils/model/model.js'
import {
  createTraceCallId,
  createTraceBodySnapshot,
  TRACE_STREAM_CAPTURE_BYTES,
  traceCaptureService,
  type TraceBodySnapshot,
  type TraceProviderInfo,
} from '../services/traceCaptureService.js'
import { resolveModelReasoningProfile } from '../../shared/modelReasoning.js'
import { resolveEchoFlowSiHubFormat, resolveModelApiBaseUrl, resolveModelApiRule } from '../../shared/modelApiFormats.js'
import { applyUpstreamHeaders, resolveUpstreamHeaders } from './upstreamHeaders.js'
import { randomBytes } from 'node:crypto'
import { redactJson, restoreText } from './redaction.js'
import { readLocalRedactionState, type LocalRedactionState } from '../../services/localRedactionGuard.js'
import { LEGACY_INTERNAL_HEADERS } from '../../shared/brandCompatibility.js'

const providerService = new ProviderService()

// Every restore target is JSON text (a JSON body or an SSE `data:` payload), so
// a restored value has to be escaped as a JSON string or it breaks the payload.
const escapeJsonString = (value: string) => JSON.stringify(value).slice(1, -1)

// Restore placeholders in a byte stream without ever emitting half a token.
// Works for both SSE streams and finite (non-streaming) bodies.
function restoreStream(
  stream: ReadableStream<Uint8Array>,
  values: Map<string, string>,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  const keep = Math.max(40, ...[...values.keys()].map(token => token.length))
  let pending = ''
  return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const text = pending + decoder.decode(chunk, { stream: true })
      let split = Math.max(0, text.length - keep)
      // Never emit half a placeholder: a partly cut token can never be restored.
      const cut = text.slice(0, split)
      if (cut.lastIndexOf('{{') > cut.lastIndexOf('}}')) split = cut.lastIndexOf('{{')
      // Never split a surrogate pair across chunks.
      if (split > 0 && split < text.length && /[\uD800-\uDBFF]/.test(text[split - 1]) && /[\uDC00-\uDFFF]/.test(text[split])) split -= 1
      controller.enqueue(encoder.encode(restoreText(text.slice(0, split), values, escapeJsonString)))
      pending = text.slice(split)
    },
    flush(controller) {
      pending += decoder.decode()
      controller.enqueue(encoder.encode(restoreText(pending, values, escapeJsonString)))
    },
  }))
}

function restoreResponse(response: Response, values: Map<string, string>): Response {
  if (!values.size || !response.body) return response
  const headers = new Headers(response.headers)
  // The restored body is plain UTF-8 text of a different length.
  headers.delete('content-encoding')
  headers.delete('content-length')
  headers.delete('etag')
  return new Response(restoreStream(response.body, values), {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

type ProxyFetchOptions = ReturnType<typeof getProxyFetchOptions>
type ProxyNetworkSettings = NetworkSettings & { bindingSignal?: AbortSignal }
// `decompress` is a Bun fetch option absent from the DOM RequestInit type.
type UpstreamRequestInit = RequestInit & ProxyFetchOptions & { decompress?: boolean }
type ProxyTraceContext = {
  sessionId: string
  provider: TraceProviderInfo
  anthropicRequest: AnthropicRequest
  protocolTrace?: ProtocolTraceObserver
}

const TRACE_RECORDED_ERROR_MARKER = Symbol('agentmates-trace-recorded-error')

// Per-context dedup for failures that rethrow a value that cannot carry a
// marker (stream errors may be any value, e.g. a string from
// `controller.error('...')`). The marker above still covers Error objects for
// paths that only see object throws.
const recordedTraceErrorContexts = new WeakSet<ProxyTraceContext>()

function markTraceErrorRecorded(error: unknown): void {
  if (error && typeof error === 'object') {
    try {
      Object.defineProperty(error, TRACE_RECORDED_ERROR_MARKER, {
        value: true,
        enumerable: false,
      })
    } catch {
      // Best effort only; proxy error handling must not depend on trace metadata.
    }
  }
}

function wasTraceErrorRecorded(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as Record<symbol, unknown>)[TRACE_RECORDED_ERROR_MARKER])
}

function createTimeoutController(timeoutMs: number): {
  signal: AbortSignal
  clear: () => void
} {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new DOMException('The operation timed out.', 'TimeoutError'))
  }, timeoutMs)

  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  }
}

async function fetchUpstreamWithTimeout(
  url: string,
  init: Omit<UpstreamRequestInit, 'signal'>,
  settings: ProxyNetworkSettings,
  isStream: boolean,
  onRequest?: (body: string, headers: Headers) => void,
): Promise<Response> {
  const { aiRequestTimeoutMs: timeoutMs, bindingSignal } = settings
  // Convert media only after the protocol transform and final authentication.
  // Observe inference sends (including recovery), never multipart uploads, so
  // completion traces describe the actual upstream request.
  const mediaFetch = buildProviderMediaFetch((async (input, requestInit) => {
    const requestUrl = input instanceof Request ? input.url : String(input)
    if (requestUrl === url && typeof requestInit?.body === 'string') {
      onRequest?.(requestInit.body, new Headers(requestInit.headers))
    }
    if (!bindingSignal) return fetch(input, requestInit)
    // Media uploads, compatibility retries and continuation requests share the process lifetime.
    bindingSignal.throwIfAborted()
    const signal = requestInit?.signal ? AbortSignal.any([bindingSignal, requestInit.signal]) : bindingSignal
    return fetch(input, { ...requestInit, signal })
  }) as typeof fetch)
  if (!isStream) {
    return mediaFetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    })
  }

  // For streaming requests, this timeout should only cover the connection and
  // response headers. Keeping the signal alive aborts long generations mid-body.
  const timeout = createTimeoutController(timeoutMs)
  try {
    return await mediaFetch(url, {
      ...init,
      signal: timeout.signal,
    })
  } finally {
    timeout.clear()
  }
}

export function withStreamIdleTimeout(
  upstream: ReadableStream<Uint8Array>,
  timeoutMs: number,
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearIdleTimer = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  return new ReadableStream({
    async start(controller) {
      reader = upstream.getReader()
      let timedOut = false

      const armIdleTimer = () => {
        clearIdleTimer()
        timer = setTimeout(() => {
          timedOut = true
          void reader?.cancel('stream idle timeout').catch(() => undefined)
          controller.error(new Error(`Upstream stream idle timeout after ${timeoutMs}ms`))
        }, timeoutMs)
      }

      try {
        armIdleTimer()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (timedOut) break

          controller.enqueue(value)
          armIdleTimer()
        }
        clearIdleTimer()
        if (!timedOut) controller.close()
      } catch (err) {
        clearIdleTimer()
        if (!timedOut) controller.error(err)
      } finally {
        reader?.releaseLock()
        reader = null
      }
    },
    cancel(reason) {
      clearIdleTimer()
      return reader?.cancel(reason)
    },
  })
}

export async function handleProxyRequest(
  req: Request,
  url: URL,
  // Internal auxiliary callers supply the local owner separately from the outbound identity.
  traceSessionId: string | null = req.headers.get('x-claude-code-session-id'),
): Promise<Response> {
  let state: LocalRedactionState
  try {
    state = readLocalRedactionState()
  } catch {
    // Fail closed: unreadable redaction settings must never produce a plaintext
    // request to an upstream provider.
    return Response.json(
      {
        type: 'error',
        error: { type: 'api_error', message: 'Local redaction settings could not be loaded' },
      },
      { status: 503 },
    )
  }

  if (!state.enabled) {
    return await handleProxyRequestInner(req, url, false, traceSessionId)
  }

  let redactedBody: AnthropicRequest
  let redactionValues: Map<string, string>
  try {
    const parsed: unknown = await req.clone().json()
    // A valid Anthropic Messages request is always a JSON object. Anything else
    // is unredactable: fail closed instead of forwarding it to the upstream.
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return Response.json(
        { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid JSON in request body' } },
        { status: 400 },
      )
    }
    const redacted = redactJson(parsed, state.settings, randomBytes(32).toString('hex'))
    redactedBody = JSON.parse(redacted.text) as AnthropicRequest
    redactionValues = redacted.values
  } catch {
    return Response.json(
      { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid JSON in request body' } },
      { status: 400 },
    )
  }

  const response = await handleProxyRequestInner(req, url, true, traceSessionId, redactedBody)
  return restoreResponse(response, redactionValues)
}

function expiredProviderResponse(): Response {
  return Response.json(
    { type: 'error', error: { type: 'invalid_request_error', message: 'Provider binding expired. Reopen the session.' } },
    { status: 410 },
  )
}

async function handleProxyRequestInner(
  req: Request,
  url: URL,
  redactionEnabled: boolean,
  traceSessionId: string | null,
  bodyOverride?: AnthropicRequest,
): Promise<Response> {
  const providerMatch = url.pathname.match(/^\/proxy\/providers\/([^/]+)\/v1\/messages$/)
  const providerId = providerMatch ? decodeURIComponent(providerMatch[1]!) : undefined
  const isActiveProxyPath = url.pathname === '/proxy/v1/messages'

  // Only handle POST /proxy/v1/messages or POST /proxy/providers/:providerId/v1/messages
  if (req.method !== 'POST' || (!isActiveProxyPath && !providerMatch)) {
    return Response.json(
      {
        error: 'Not Found',
        message: 'Proxy only handles POST /proxy/v1/messages and POST /proxy/providers/:providerId/v1/messages',
      },
      { status: 404 },
    )
  }

  // Read active/default provider config or an explicitly-scoped provider config.
  const config = await providerService.getProviderForProxy(providerId)
  if (!config) {
    if (isProcessProxyReference(providerId)) return expiredProviderResponse()
    return Response.json(
      {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: providerId
            ? `Provider "${providerId}" is not configured for proxy`
            : 'No active provider configured for proxy',
        },
      },
      { status: 400 },
    )
  }

  // Protocol handlers can turn an aborted fetch or body read into a retryable
  // response. A retired process must get the same terminal error on every path.
  const response = await forwardProxyRequest(req, providerId, config, redactionEnabled, traceSessionId, bodyOverride)
  if (!config.bindingSignal?.aborted) return response
  void response.body?.cancel().catch(() => {})
  return expiredProviderResponse()
}

async function forwardProxyRequest(
  req: Request,
  providerId: string | undefined,
  config: NonNullable<Awaited<ReturnType<ProviderService['getProviderForProxy']>>>,
  redactionEnabled: boolean,
  traceSessionId: string | null,
  bodyOverride?: AnthropicRequest,
): Promise<Response> {
  // Parse request body (needed by both the anthropic-compatible path and the
  // OpenAI-transforming paths).
  let body: AnthropicRequest
  if (bodyOverride !== undefined) {
    body = bodyOverride
  } else {
    try {
      body = (await req.json()) as AnthropicRequest
    } catch {
      return Response.json(
        { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid JSON in request body' } },
        { status: 400 },
      )
    }
  }

  body = {
    ...body,
    model: normalizeModelStringForAPI(body.model),
  }

  const isStream = body.stream === true
  const baseUrl = config.baseUrl.replace(/\/+$/, '')
  const networkSettings: ProxyNetworkSettings = {
    ...resolveProviderNetworkSettings(await loadNetworkSettings(), config.proxy),
    bindingSignal: config.bindingSignal,
  }
  const traceContext = buildProxyTraceContext(traceSessionId, config, body)
  const inboundSessionId = req.headers.get('x-claude-code-session-id')
  const promptCacheKey = resolvePromptCacheKey(body, inboundSessionId)
  const requestOptions: RequestCompatibilityOptions = {
    requestCompatibility: config.requestCompatibility,
    budgetSource: (req.headers.get(OUTPUT_BUDGET_SOURCE_HEADER) ?? req.headers.get(LEGACY_INTERNAL_HEADERS.outputBudgetSource)) === 'default' ? 'default' : 'explicit',
  }

  // Gateways that bind the wire format to the URL path announce their exceptions
  // on the preset; a model matching no rule keeps the provider's own format.
  // Resolved per request because one provider record can serve several formats.
  const modelApiRule = resolveModelApiRule(config.modelApiFormats, body.model)
  const modelApiFormat = modelApiRule?.apiFormat
  const apiFormat: string = modelApiFormat ?? config.apiFormat
  const upstreamBaseUrl = resolveModelApiBaseUrl(baseUrl, modelApiRule)
  const upstreamHeaders = resolveUpstreamHeaders(config.upstreamHeaders, { sessionId: inboundSessionId })
  const nativeCloud = apiFormat === 'gemini' || apiFormat === 'google_vertex' || apiFormat === 'bedrock_converse'
  const azure = apiFormat === 'azure_openai' ||
    ((apiFormat === 'openai_chat' || apiFormat === 'openai_responses') && URL.canParse(upstreamBaseUrl) && isAzureOpenAIEndpoint(upstreamBaseUrl))

  try {
    if (config.echoflowsihub) {
      const format = resolveEchoFlowSiHubFormat(config.echoflowsihub, body.model)
      if (!format) {
        return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'Unknown EchoFlow SiHub model' } }, { status: 400 })
      }
      const token = await echoFlowSiHubOAuthService.accessToken(config.echoflowsihub)
      if (!token) {
        return Response.json({ type: 'error', error: { type: 'authentication_error', message: 'Sign in to EchoFlow SiHub' } }, { status: 401 })
      }
      if (traceContext) traceContext.provider.format = format
      const response = format === 'anthropic'
        ? await handleAnthropicCompatible(body, baseUrl, token, 'auth_token', req.headers, isStream, networkSettings, traceContext, {}, false, 'error')
        : await handleOpenaiResponses(body, baseUrl, token, isStream, networkSettings, traceContext, promptCacheKey, requestOptions, {}, 'error')
      // A model restriction can also return 403. Only an invalid account or
      // binding invalidates the grant. Never replay an inference request.
      if ([401, 403, 409].includes(response.status)) await echoFlowSiHubOAuthService.status().catch(() => {})
      return response
    }
    if (config.echoflowMainFree) {
      if (traceContext) traceContext.provider.format = 'openai_chat'
      let resolved: Awaited<ReturnType<typeof echoFlowMainFreeService.resolveInference>>
      try {
        resolved = await echoFlowMainFreeService.resolveInference(config.echoflowMainFree, body.model)
      } catch (error) {
        if (error instanceof EchoFlowMainFreeError && error.code === 'model_not_free') {
          return Response.json(
            { type: 'error', error: { type: 'invalid_request_error', message: error.detail ?? error.code } },
            { status: 400 },
          )
        }
        if (error instanceof EchoFlowMainFreeError && (error.code === 'session_required' || error.code === 'token_unavailable')) {
          return Response.json(
            { type: 'error', error: { type: 'authentication_error', message: error.detail ?? error.code } },
            { status: 401 },
          )
        }
        throw error
      }
      // The free tier answers on OpenAI Chat Completions only and is never
      // retried on a paid endpoint. `networkSettings.bindingSignal` also
      // cancels in-flight work when the provider binding is revoked.
      networkSettings.bindingSignal = config.bindingSignal ? AbortSignal.any([req.signal, config.bindingSignal]) : req.signal
      return await handleEchoFlowMainFreeChat({
        body,
        baseUrl: resolved.baseUrl,
        apiKey: resolved.skKey,
        isStream,
        networkSettings,
        traceContext,
        requestOptions,
        upstreamHeaders: resolved.headers,
      })
    }
    if (apiFormat === 'anthropic') {
      // Anthropic-format providers normally connect directly to the upstream
      // endpoint (see providerRuntimeEnv). Only providers that explicitly opt out
      // of nested tool-result media (supportsNestedToolResultMedia=false) route
      // through the proxy so images/documents can be lifted out of tool_result
      // before the request reaches an endpoint that would drop them.
      //
      // That reasoning is about the provider's *own* format, so the guard only
      // applies without a per-model override: an OpenAI-format provider whose
      // model routes to anthropic still reaches the proxy, and its upstream is a
      // native Messages endpoint that accepts nested media unchanged.
      // A native anthropic endpoint normally bypasses the proxy. Local redaction
      // needs the request to stay here so its body can be redacted and restored.
      if (!redactionEnabled && modelApiFormat === undefined && config.supportsNestedToolResultMedia) {
        return Response.json(
          {
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: providerId
                ? `Provider "${config.id}" uses anthropic format — proxy not needed`
                : 'Active provider uses anthropic format — proxy not needed',
            },
          },
          { status: 400 },
        )
      }
      const hoistNestedMedia = shouldHoistNestedToolResultMedia({
        providerApiFormat: config.apiFormat,
        resolvedApiFormat: apiFormat,
        supportsNestedToolResultMedia: config.supportsNestedToolResultMedia,
      })
      return await handleAnthropicCompatible(body, upstreamBaseUrl, config.apiKey, config.authStrategy, req.headers, isStream, networkSettings, traceContext, upstreamHeaders, hoistNestedMedia)
    }
    if (nativeCloud || azure) {
      if (traceContext) traceContext.provider.format = apiFormat
      networkSettings.bindingSignal = config.bindingSignal ? AbortSignal.any([req.signal, config.bindingSignal]) : req.signal
      networkSettings.bindingSignal.throwIfAborted()
    }
    if (nativeCloud) {
      return await handleCloud(body, {
        base: upstreamBaseUrl, format: apiFormat, apiKey: config.apiKey, authStrategy: config.authStrategy,
        supportsNestedToolResultMedia: config.supportsNestedToolResultMedia,
        requestCompatibility: config.requestCompatibility, upstreamHeaders,
      }, networkSettings, traceContext, requestOptions.budgetSource)
    }
    if (apiFormat === 'openai_chat' || apiFormat === 'azure_openai') {
      return await handleOpenaiChat(body, upstreamBaseUrl, config.apiKey, isStream, networkSettings, traceContext,
        { ...requestOptions, forceAzure: azure }, upstreamHeaders)
    }
    if (apiFormat !== 'openai_responses') throw new RequestCompatibilityError('Unknown provider protocol')
    return await handleOpenaiResponses(body, upstreamBaseUrl, config.apiKey, isStream, networkSettings, traceContext, promptCacheKey, requestOptions, upstreamHeaders)
  } catch (err) {
    const failure = (nativeCloud || azure) && !config.echoflowsihub
      ? cloudFailure(err, cloudErrorRedactor(config.apiKey, {}))
      : undefined
    if (traceContext && !wasTraceErrorRecorded(err) && !recordedTraceErrorContexts.has(traceContext)) {
      void recordProxyTrace({
        context: traceContext,
        model: body.model,
        upstreamUrl: upstreamBaseUrl,
        upstreamRequest: null,
        startedAt: new Date().toISOString(),
        startedAtMs: Date.now(),
        error: failure ? new Error(failure.body.error.message) : err,
      }).catch(() => {})
    }
    if (failure) return Response.json(failure.body, { status: failure.status })
    if (!config.bindingSignal?.aborted) console.error('[Proxy] Upstream request failed:', err)
    const policyError = getOpenAIPolicyError(err)
    return Response.json(
      {
        type: 'error',
        error: policyError ? { type: 'permission_error', ...policyError } : {
          type: err instanceof RequestCompatibilityError ? 'invalid_request_error' : 'api_error',
          message: err instanceof Error ? err.message : String(err),
        },
      },
      { status: policyError ? 403 : err instanceof RequestCompatibilityError ? 400 : 502 },
    )
  }
}

/**
 * Build the upstream auth headers for an anthropic-format provider, matching
 * the strategy semantics that providerRuntimeEnv normally encodes into the
 * CLI environment (see buildProviderAuthEnv). An empty key omits the auth
 * header entirely, same as the direct path where the SDK sends no
 * credential rather than an empty one.
 */
function buildAnthropicAuthHeaders(
  apiKey: string,
  authStrategy: ProviderAuthStrategy,
): Record<string, string> {
  switch (authStrategy) {
    case 'auth_token':
    case 'auth_token_empty_api_key':
      return apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
    case 'dual_same_token':
      return apiKey ? { 'x-api-key': apiKey, Authorization: `Bearer ${apiKey}` } : {}
    case 'dual_dummy':
      return { 'x-api-key': 'dummy', Authorization: 'Bearer dummy' }
    case 'api_key':
    default:
      return apiKey ? { 'x-api-key': apiKey } : {}
  }
}

// Connection-management headers that must not be forwarded between hops (they
// describe the client↔proxy hop, not the proxy↔upstream hop). Per RFC 9110 the
// `Connection` header may also name additional connection-specific headers,
// which are added to the deny set dynamically.
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
])

const INTERNAL_CLIENT_HEADERS = new Set([
  OUTPUT_BUDGET_SOURCE_HEADER,
  'x-claude-code-session-id',
  'x-claude-remote-container-id',
  'x-claude-remote-session-id',
  'x-client-app',
])

function isInternalClientHeader(name: string, value: string): boolean {
  if (INTERNAL_CLIENT_HEADERS.has(name)) return true
  if (name === 'x-app') return value === 'cli'
  return name === 'user-agent' && /^claude-cli\/[^\s]+\s+\(/i.test(value)
}

function hopByHopDenySet(headers: Headers): Set<string> {
  const deny = new Set<string>(HOP_BY_HOP_HEADERS)
  const connection = headers.get('connection')
  if (connection) {
    for (const token of connection.split(',')) {
      const trimmed = token.trim().toLowerCase()
      if (trimmed) deny.add(trimmed)
    }
  }
  return deny
}

/**
 * Copy a response's entity headers minus hop-by-hop headers. The upstream's
 * `Connection`-scoped headers describe the proxy↔upstream hop and must not
 * leak into the proxy↔client hop.
 */
/**
 * Parse a `Content-Encoding` header into the codecs to unwind, in decoding
 * order. `Content-Encoding` lists encodings in application order, so decoding
 * unwinds them in reverse; `identity` is a no-op.
 */
function parseContentEncodings(contentEncoding: string | undefined): string[] {
  return (contentEncoding ?? '')
    .split(',')
    .map(encoding => encoding.trim().toLowerCase())
    .filter(encoding => encoding !== '' && encoding !== 'identity')
    .reverse()
}

/** Codecs the trace decoder can unwind. Anything else (br, zstd, stacked
 * combinations) is marked unavailable instead of decoding raw bytes as UTF-8. */
const SUPPORTED_TRACE_CODECS = new Set(['gzip', 'x-gzip', 'deflate'])

/**
 * Decode captured upstream bytes for trace storage. The passthrough keeps the
 * raw bytes (`decompress: false`) so Content-Encoding/Length stay valid for
 * the client, but the trace should store readable text — decompress a copy
 * when the upstream compressed the body.
 *
 * Unknown encodings (for example `br`) and failed decompression of a known
 * codec are both marked unavailable — trace capture must never fail the
 * request, but it must not store bytes decoded as UTF-8 either.
 */
function decodeTraceBytes(bytes: Uint8Array, contentEncoding: string | undefined): string {
  const encodings = parseContentEncodings(contentEncoding)
  // An unknown codec (br, zstd, …) or a stacked combination cannot be
  // unwound — mark the trace unavailable instead of storing compressed bytes
  // decoded as UTF-8, matching the streaming branch.
  if (encodings.some(codec => !SUPPORTED_TRACE_CODECS.has(codec))) {
    return '[trace body unavailable: unsupported content encoding]'
  }
  // Copy into an ArrayBuffer-backed view: Bun's sync decompressors require
  // Uint8Array<ArrayBuffer> (a view over a non-shared buffer).
  let data: Uint8Array<ArrayBuffer> = new Uint8Array(bytes)
  for (const encoding of encodings) {
    try {
      if (encoding === 'gzip' || encoding === 'x-gzip') {
        data = Bun.gunzipSync(data)
      } else if (encoding === 'deflate') {
        data = Bun.inflateSync(data)
      } else {
        return '[trace body unavailable: unsupported content encoding]'
      }
    } catch {
      // The header names a codec the decoder supports, but the body is not
      // valid for it (corrupt member, truncated stream). Decoding whatever
      // was unwound so far as UTF-8 would store binary garbage — mark the
      // trace unavailable instead.
      return '[trace body unavailable: decompression failed]'
    }
  }
  return new TextDecoder().decode(data)
}

function decodeTraceResponseBody(bytes: ArrayBuffer, headers: Headers | undefined): string {
  return decodeTraceBytes(new Uint8Array(bytes), headers?.get('content-encoding') ?? undefined)
}

function stripHopByHopHeaders(headers: Headers): Headers {
  const deny = hopByHopDenySet(headers)
  const stripped = new Headers()
  for (const [name, value] of headers.entries()) {
    if (!deny.has(name.toLowerCase())) stripped.set(name, value)
  }
  return stripped
}

/**
 * Forward an Anthropic Messages request to an anthropic-format upstream after
 * lifting media out of nested tool results (provider opted out of nested media).
 * The wire format stays Anthropic; only the media placement changes. Protocol
 * headers and error responses are passed through so SDK classification and
 * retry behavior are preserved.
 */
async function handleAnthropicCompatible(
  body: AnthropicRequest,
  baseUrl: string,
  apiKey: string,
  authStrategy: ProviderAuthStrategy,
  incomingHeaders: Headers,
  isStream: boolean,
  networkSettings: ProxyNetworkSettings,
  traceContext: ProxyTraceContext | null,
  upstreamHeaders: Record<string, string> = {},
  hoistNestedMedia = true,
  redirect?: RequestRedirect,
): Promise<Response> {
  // The media hoist is a compatibility rewrite for endpoints that drop media
  // nested in tool_result. A native Messages endpoint accepts it unchanged, so it
  // only runs when the provider actually asked for it.
  let transformed = hoistNestedMedia ? hoistToolResultMediaForCompatibility(body) : body
  const url = `${normalizeAnthropicBaseUrl(baseUrl)}/v1/messages`
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...buildAnthropicAuthHeaders(apiKey, authStrategy),
  }
  // Preserve protocol and custom headers from the incoming request
  // (anthropic-version is required; anthropic-beta and custom headers such as
  // those injected via ANTHROPIC_CUSTOM_HEADERS carry real semantics for the
  // upstream endpoint). Hop-by-hop and auth headers are not forwarded.
  const deny = hopByHopDenySet(incomingHeaders)
  for (const [name, value] of incomingHeaders.entries()) {
    const lower = name.toLowerCase()
    if (deny.has(lower) || isInternalClientHeader(lower, value)) continue
    // The local proxy's authority must not replace the upstream host.
    if (lower === 'host' || lower === 'content-type' || lower === 'content-length') continue
    if (lower === 'x-api-key' || lower === 'authorization') continue
    if (value) headers[name] = value
  }
  // Preset-declared headers go last so they win over the pass-through above —
  // notably the session id, which is internal-client-filtered on the way in and
  // would otherwise never reach a gateway that requires it. The resolver drops
  // anything that would shadow the request framing or its credential.
  applyUpstreamHeaders(headers, upstreamHeaders)

  const traceHeaders = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => {
      const lower = name.toLowerCase()
      return [
        name,
        lower === 'content-type' || lower === 'anthropic-version' || lower === 'anthropic-beta'
          ? value
          : '[redacted]',
      ]
    }),
  )

  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const traceCallId = traceContext
    ? startProxyTraceCall({
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: traceHeaders,
        startedAt,
      })
    : undefined

  // Close the pending trace started above when the upstream call fails, so the
  // caller's unified error handling does not record a second trace for the
  // same request.
  const recordTraceError = (err: unknown): void => {
    if (!traceContext) return
    recordProxyTraceInBackground({
      callId: traceCallId,
      context: traceContext,
      model: body.model,
      upstreamUrl: url,
      upstreamRequest: transformed,
      requestHeaders: traceHeaders,
      startedAt,
      startedAtMs,
      error: err,
    })
    markTraceErrorRecorded(err)
    recordedTraceErrorContexts.add(traceContext)
  }

  let upstream: Response
  try {
    const initialRequest = transformed
    const serialized = JSON.stringify(initialRequest)
    upstream = await fetchUpstreamWithTimeout(url, {
      method: 'POST',
      headers,
      body: serialized,
      // Keep the raw bytes: Bun decompresses by default, which would leave a
      // decompressed body behind the upstream Content-Encoding/Length headers
      // when forwarding the response unchanged.
      decompress: false,
      redirect,
      ...proxyOptions,
    }, networkSettings, isStream, (sentBody, sentHeaders) => {
      // Recovery can restore inline media after a file reference fails.
      transformed = sentBody === serialized ? initialRequest : JSON.parse(sentBody)
      const beta = sentHeaders.get('anthropic-beta')
      if (beta) traceHeaders['anthropic-beta'] = beta
      else delete traceHeaders['anthropic-beta']
    })
  } catch (err) {
    recordTraceError(err)
    if (!networkSettings.bindingSignal?.aborted) console.error('[Proxy] Upstream anthropic request failed:', err)
    return Response.json(
      {
        type: 'error',
        error: {
          type: 'api_error',
          message: err instanceof Error ? err.message : String(err),
        },
      },
      { status: 502 },
    )
  }

  try {
    if (!upstream.ok) {
      // Pass the upstream error body and headers through unchanged so the SDK
      // keeps error classification (authentication_error, rate_limit_error, …),
      // request_id, and retry-after semantics. A body read failure here closes
      // the pending trace and surfaces to the caller's unified error handling
      // (structured 502) like any other upstream failure.
      const errBody = await upstream.arrayBuffer()
      if (traceContext) {
        recordProxyTraceInBackground({
          callId: traceCallId,
          context: traceContext,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: traceHeaders,
          startedAt,
          startedAtMs,
          responseStatus: upstream.status,
          upstreamResponseBody: decodeTraceResponseBody(errBody, upstream.headers),
          responseHeaders: upstream.headers,
        })
      }
      return new Response(errBody, {
        status: upstream.status,
        headers: stripHopByHopHeaders(upstream.headers),
      })
    }

    if (isStream) {
      if (!upstream.body) {
        if (traceContext) {
          recordProxyTraceInBackground({
            callId: traceCallId,
            context: traceContext,
            model: body.model,
            upstreamUrl: url,
            upstreamRequest: transformed,
            requestHeaders: traceHeaders,
            startedAt,
            startedAtMs,
            error: new Error('Upstream returned no body for stream'),
          })
        }
        return Response.json(
          { type: 'error', error: { type: 'api_error', message: 'Upstream returned no body for stream' } },
          { status: 502 },
        )
      }
      // Keep SSE framing headers while passing through request/rate-limit
      // metadata from the upstream (request_id, ratelimit-*, custom headers).
      const responseHeaders = stripHopByHopHeaders(upstream.headers)
      responseHeaders.set('Content-Type', 'text/event-stream')
      responseHeaders.set('Cache-Control', 'no-cache')
      responseHeaders.set('Connection', 'keep-alive')
      const anthropicStream = withStreamIdleTimeout(upstream.body, networkSettings.aiRequestTimeoutMs)
      const tracedStream = traceContext
        ? captureTraceStream(anthropicStream, async (bodySnapshot, error, protocolTraceEnd) => {
            await recordProxyTrace({
              callId: traceCallId,
              context: traceContext,
              model: body.model,
              upstreamUrl: url,
              upstreamRequest: transformed,
              requestHeaders: traceHeaders,
              startedAt,
              startedAtMs,
              responseStatus: 200,
              responseBodySnapshot: bodySnapshot,
              protocolTraceEnd,
              responseHeaders: upstream.headers,
              ...(error ? { error } : {}),
            })
          }, upstream.headers.get('content-encoding') ?? undefined)
        : anthropicStream
      return new Response(tracedStream, {
        status: 200,
        headers: responseHeaders,
      })
    }

    // Byte-for-byte passthrough: re-serializing the body would invalidate
    // Content-Length/ETag entity headers from the upstream.
    const responseBody = await upstream.arrayBuffer()
    if (traceContext) {
      recordProxyTraceInBackground({
        callId: traceCallId,
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: traceHeaders,
        startedAt,
        startedAtMs,
        responseStatus: upstream.status,
        upstreamResponseBody: decodeTraceResponseBody(responseBody, upstream.headers),
        responseHeaders: upstream.headers,
      })
    }
    return new Response(responseBody, {
      status: upstream.status,
      headers: stripHopByHopHeaders(upstream.headers),
    })
  } catch (err) {
    // A body read failure closes the pending trace with the original call id
    // (so no trace stays pending and no second trace is created), then
    // rethrows so the caller returns the same structured 502 as any other
    // upstream failure.
    recordTraceError(err)
    throw err
  }
}

async function handleOpenaiChat(
  body: AnthropicRequest,
  baseUrl: string,
  apiKey: string,
  isStream: boolean,
  networkSettings: ProxyNetworkSettings,
  traceContext: ProxyTraceContext | null,
  requestOptions: RequestCompatibilityOptions & { forceAzure?: boolean } = {},
  upstreamHeaders: Record<string, string> = {},
  imageContentModeOverride?: OpenAIChatImageContentMode,
  rejectedReasoningFields: ReadonlySet<OpenAIChatReasoningField> = new Set(),
): Promise<Response> {
  const knownDeepSeekHost = shouldUseDeepSeekReasoningCompat(baseUrl)
  const reasoningProfile = resolveModelReasoningProfile(body.model, 'openai_chat')
  const { url, auth, azure } = openaiTarget(baseUrl, body.model, apiKey, 'chat/completions', requestOptions.forceAzure)
  const imageContentMode = imageContentModeOverride ?? getOpenAIChatImageContentMode(url, body.model)
  const unsupportedReasoningFields = new Set([
    ...getOpenAIChatUnsupportedReasoningFields(url, body.model),
    ...rejectedReasoningFields,
  ])
  let transformed = anthropicToOpenaiChat(body, {
    ...requestOptions,
    roundTripReasoningContent: knownDeepSeekHost || reasoningProfile?.family === 'deepseek-v4',
    passThinkingToggle: knownDeepSeekHost && !unsupportedReasoningFields.has('thinking'),
    passReasoningEffort: !unsupportedReasoningFields.has('reasoning_effort'),
    imageContentMode,
  })
  if (traceContext) {
    traceContext.protocolTrace = new ProtocolTraceObserver('openai_chat', transformed,
      resolveRequestCompatibility(body, { ...requestOptions, protocol: 'openai_chat' }).outputBudget)
  }
  // Preset-declared headers first: `Authorization` is applied last so a preset can
  // never shadow the credential, and the resolver already drops framing headers.
  const upstreamRequestHeaders: Record<string, string> = {}
  applyUpstreamHeaders(upstreamRequestHeaders, upstreamHeaders)
  upstreamRequestHeaders['Content-Type'] = 'application/json'
  Object.assign(upstreamRequestHeaders, auth)
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)
  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const traceCallId = traceContext
    ? startProxyTraceCall({
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
      })
    : undefined

  let upstream: Response
  try {
    const initialRequest = transformed
    const serialized = JSON.stringify(initialRequest)
    upstream = await fetchUpstreamWithTimeout(url, {
      method: 'POST',
      headers: upstreamRequestHeaders,
      body: serialized,
      ...(azure && { redirect: 'error' as const }),
      ...proxyOptions,
    }, networkSettings, isStream, sentBody => {
      transformed = sentBody === serialized ? initialRequest : JSON.parse(sentBody)
    })
  } catch (err) {
    if (traceContext) {
      recordProxyTraceInBackground({
        callId: traceCallId,
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
        startedAtMs,
        error: err,
      })
      markTraceErrorRecorded(err)
    }
    throw err
  }

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => '')
    const errText = azure ? cloudErrorRedactor(apiKey, auth)(detail) : detail
    if (imageContentMode === 'vision' && isOpenAIChatImageRejection(upstream.status, errText, transformed)) {
      // The upstream refused the request before generating anything, so the
      // client has seen no output and resending is safe. The model is only
      // remembered once the same request succeeds without images, so an
      // unrelated failure of the resend cannot disable images for good.
      if (traceContext) {
        recordProxyTraceInBackground({
          context: traceContext,
          callId: traceCallId,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: upstreamRequestHeaders,
          startedAt,
          startedAtMs,
          responseStatus: upstream.status,
          upstreamResponseBody: errText,
          responseHeaders: upstream.headers,
        })
      }
      const resent = await handleOpenaiChat(
        body, baseUrl, apiKey, isStream, networkSettings, traceContext, requestOptions, upstreamHeaders, 'text_only',
        unsupportedReasoningFields,
      )
      if (resent.ok) {
        rememberOpenAIChatTextOnlyModel(url, body.model)
        void diagnosticsService.recordEvent({
          type: 'openai_chat_image_input_disabled',
          severity: 'info',
          summary: `Upstream rejected image input for ${body.model}; images are omitted for this model for 30 minutes`,
          details: { model: body.model, upstreamUrl: url, httpStatus: upstream.status, upstreamError: errText.slice(0, 500) },
        })
      }
      return resent
    }
    const rejectedField = findOpenAIChatReasoningFieldRejection(upstream.status, errText, transformed)
    if (rejectedField && !unsupportedReasoningFields.has(rejectedField)) {
      // Same contract as the image fallback: the upstream refused the request
      // before generating anything, and the field is only remembered once the
      // resend without it succeeds.
      if (traceContext) {
        recordProxyTraceInBackground({
          context: traceContext,
          callId: traceCallId,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: upstreamRequestHeaders,
          startedAt,
          startedAtMs,
          responseStatus: upstream.status,
          upstreamResponseBody: errText,
          responseHeaders: upstream.headers,
        })
      }
      const resent = await handleOpenaiChat(
        body, baseUrl, apiKey, isStream, networkSettings, traceContext, requestOptions, upstreamHeaders,
        imageContentMode, new Set([...unsupportedReasoningFields, rejectedField]),
      )
      if (resent.ok) {
        rememberOpenAIChatUnsupportedReasoningField(url, body.model, rejectedField)
        void diagnosticsService.recordEvent({
          type: 'openai_chat_reasoning_field_disabled',
          severity: 'info',
          summary: `Upstream rejected ${rejectedField} for ${body.model}; it is omitted for this model for 30 minutes`,
          details: { model: body.model, field: rejectedField, upstreamUrl: url, httpStatus: upstream.status, upstreamError: errText.slice(0, 500) },
        })
      }
      return resent
    }
    let policyError = null
    try {
      policyError = getOpenAIPolicyError(JSON.parse(errText))
    } catch {
      // Unstructured upstream failures keep their existing error classification.
    }
    const errorBody = {
      type: 'error',
      error: policyError ? { type: 'permission_error', ...policyError } : {
        type: azure ? cloudErrorType(upstream.status) : 'api_error',
        message: `Upstream returned HTTP ${upstream.status}: ${errText.slice(0, 500)}`,
      },
    }
    if (traceContext) {
      recordProxyTraceInBackground({
        context: traceContext,
        callId: traceCallId,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
        startedAtMs,
        responseStatus: upstream.status,
        upstreamResponseBody: errText,
        anthropicResponseBody: errorBody,
        responseHeaders: upstream.headers,
      })
    }
    return Response.json(
      errorBody,
      { status: policyError ? 403 : upstream.status },
    )
  }

  if (isStream) {
    if (!upstream.body) {
      if (traceContext) {
        recordProxyTraceInBackground({
          callId: traceCallId,
          context: traceContext,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: upstreamRequestHeaders,
          startedAt,
          startedAtMs,
          error: new Error('Upstream returned no body for stream'),
        })
      }
      return Response.json(
        { type: 'error', error: { type: 'api_error', message: 'Upstream returned no body for stream' } },
        { status: 502 },
      )
    }
    const upstreamBody = withStreamIdleTimeout(upstream.body, networkSettings.aiRequestTimeoutMs)
    const observedBody = traceContext?.protocolTrace
      ? observeProtocolStream(upstreamBody, traceContext.protocolTrace) : upstreamBody
    const converted = openaiChatStreamToAnthropic(observedBody, body.model)
    const anthropicStream = azure ? redactCloudStreamErrors(converted, cloudErrorRedactor(apiKey, auth)) : converted
    const tracedStream = traceContext
      ? captureTraceStream(anthropicStream, async (bodySnapshot, error, protocolTraceEnd) => {
          await recordProxyTrace({
            callId: traceCallId,
            context: traceContext,
            model: body.model,
            upstreamUrl: url,
            upstreamRequest: transformed,
            requestHeaders: upstreamRequestHeaders,
            startedAt,
            startedAtMs,
            responseStatus: 200,
            responseBodySnapshot: bodySnapshot,
            protocolTraceEnd,
            responseHeaders: upstream.headers,
            ...(error ? { error } : {}),
          })
        })
      : anthropicStream
    return new Response(tracedStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    })
  }

  // Non-streaming
  const responseBody = await upstream.json()
  const policyError = getOpenAIPolicyError(responseBody)
  const anthropicResponse = policyError
    ? { type: 'error', error: { type: 'permission_error', ...policyError } }
    : openaiChatToAnthropic(responseBody, body.model)
  if (traceContext) {
    recordProxyTraceInBackground({
      callId: traceCallId,
      context: traceContext,
      model: body.model,
      upstreamUrl: url,
      upstreamRequest: transformed,
      requestHeaders: upstreamRequestHeaders,
      startedAt,
      startedAtMs,
      responseStatus: 200,
      upstreamResponseBody: responseBody,
      anthropicResponseBody: anthropicResponse,
      responseHeaders: upstream.headers,
    })
  }
  return Response.json(anthropicResponse, { status: policyError ? 403 : 200 })
}

type EchoFlowMainFreeChatInput = {
  body: AnthropicRequest
  baseUrl: string
  apiKey: string
  isStream: boolean
  networkSettings: ProxyNetworkSettings
  traceContext: ProxyTraceContext | null
  requestOptions: RequestCompatibilityOptions
  upstreamHeaders: Record<string, string>
}

/**
 * Run one free-tier inference with the station's own recovery budget.
 *
 * Every attempt targets the same free endpoint: a transient relay failure is
 * replayed there, never moved to a paid route. A streaming attempt is held
 * back until its first visible output, so a failure before that point can be
 * replayed without the caller seeing anything twice, and a failure after it
 * is never replayed at all.
 */
async function handleEchoFlowMainFreeChat(input: EchoFlowMainFreeChatInput): Promise<Response> {
  const signal = input.networkSettings.bindingSignal
  // Streaming relays are watched for a 90s idle gap between frames, so a
  // stalled stream reaches the retry policy while the user is still watching.
  // Non-streaming calls keep the user's own budget because a slow completed
  // answer is still a single body, not a stalled stream.
  const settings: ProxyNetworkSettings = input.isStream
    ? { ...input.networkSettings, aiRequestTimeoutMs: ECHOFLOW_MAIN_FREE_STREAM_IDLE_TIMEOUT_MS }
    : input.networkSettings
  let lastHttpFailure: Response | undefined
  try {
    return await runEchoFlowMainFreeWithRetry<Response>({
      signal,
      onRetry: ({ retry, delayMs, failure }) => {
        void diagnosticsService.recordEvent({
          type: 'echoflow_main_free_retry',
          severity: 'warn',
          summary: `Retrying the free-tier request after ${failure.code} (attempt ${retry})`,
          details: { retry, delayMs, code: failure.code, status: failure.status },
        })
      },
      attempt: async (): Promise<EchoFlowMainFreeAttemptResult<Response>> => {
        let response: Response
        try {
          response = await handleOpenaiChat(
            input.body, input.baseUrl, input.apiKey, input.isStream, settings,
            input.traceContext, input.requestOptions, input.upstreamHeaders,
          )
        } catch (error) {
          // A throw here happened before any body reached the caller: the
          // connection failed, or the completed response could not be
          // converted. Both are replayable while the free endpoint is the
          // only one this path ever targets.
          if (signal?.aborted) throw error
          const message = error instanceof Error ? error.message : String(error)
          return {
            outcome: 'failure',
            failure: { code: classifyEchoFlowMainFreeFailure(message), message: message.slice(0, 500) },
            outputStarted: false,
          }
        }
        if (!response.ok) {
          lastHttpFailure = response
          const detail = await response.clone().text().catch(() => '')
          const failure = classifyEchoFlowMainFreeHttpFailure(response.status, detail)
          const retryAfterMs = echoFlowMainFreeRetryAfterMs(response.headers)
          return {
            outcome: 'failure',
            failure: retryAfterMs === undefined ? failure : { ...failure, retryAfterMs },
            // An HTTP failure never carried a body to the caller.
            outputStarted: false,
          }
        }
        lastHttpFailure = undefined
        if (!input.isStream || !response.body) {
          // A completed answer with zero content blocks is the station's
          // EMPTY_RESPONSE, which it retries on the free route like a relay
          // hiccup rather than handing the user an empty turn.
          const completed = await response.clone().json().catch(() => null) as { content?: Array<{ type?: string; text?: string }>; stop_reason?: string } | null
          const blocks = completed?.content
          const hasVisibleBlock = Array.isArray(blocks) && blocks.some(
            block => block.type !== 'text' || (typeof block.text === 'string' && block.text.trim() !== ''),
          )
          if (completed && completed.stop_reason === 'end_turn' && Array.isArray(blocks) && !hasVisibleBlock) {
            return {
              outcome: 'failure',
              failure: { code: 'EMPTY_RESPONSE', message: `model "${input.body.model}" returned a completed response with no content` },
              outputStarted: false,
            }
          }
          return { outcome: 'success', value: response }
        }
        const peeked = await peekEchoFlowMainFreeStream(response.body, signal)
        if (peeked.outcome === 'failure') {
          return { outcome: 'failure', failure: peeked.failure, outputStarted: false }
        }
        return {
          outcome: 'success',
          value: new Response(peeked.body, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          }),
        }
      },
    })
  } catch (error) {
    // A cancelled turn (caller disconnect or binding revocation) must never be
    // turned into an upstream failure response.
    if (signal?.aborted) throw error
    if (error instanceof RequestCompatibilityError) {
      return Response.json(
        { type: 'error', error: { type: 'invalid_request_error', message: error.message } },
        { status: 400 },
      )
    }
    const policyError = getOpenAIPolicyError(error)
    if (policyError) {
      return Response.json(
        { type: 'error', error: { type: 'permission_error', ...policyError } },
        { status: 403 },
      )
    }
    const failure = (error as { failure?: EchoFlowMainFreeFailure } | null)?.failure
    if (lastHttpFailure && failure?.status && lastHttpFailure.status === failure.status) {
      return lastHttpFailure
    }
    if (failure?.status && failure.status >= 400 && failure.status < 600) {
      return Response.json(
        { type: 'error', error: { type: 'api_error', message: `Upstream returned HTTP ${failure.status}: ${failure.message ?? ''}` } },
        { status: failure.status },
      )
    }
    return Response.json(
      {
        type: 'error',
        error: {
          type: 'api_error',
          message: error instanceof Error ? error.message : String(error),
        },
      },
      { status: 502 },
    )
  }
}

function shouldUseDeepSeekReasoningCompat(baseUrl: string): boolean {
  return (
    /(^|[./-])deepseek([./-]|$)/i.test(baseUrl) ||
    /(^|[./-])opencode\.ai([:/]|$)/i.test(baseUrl)
  )
}

async function handleOpenaiResponses(
  body: AnthropicRequest,
  baseUrl: string,
  apiKey: string,
  isStream: boolean,
  networkSettings: ProxyNetworkSettings,
  traceContext: ProxyTraceContext | null,
  promptCacheKey?: string,
  requestOptions: RequestCompatibilityOptions = {},
  upstreamHeaders: Record<string, string> = {},
  redirect?: RequestRedirect,
): Promise<Response> {
  let transformed = anthropicToOpenaiResponses(body, { ...requestOptions, cacheKey: promptCacheKey })
  if (traceContext) {
    traceContext.protocolTrace = new ProtocolTraceObserver('openai_responses', transformed,
      resolveRequestCompatibility(body, { ...requestOptions, protocol: 'openai_responses' }).outputBudget)
  }
  const { url, auth, azure } = openaiTarget(baseUrl, body.model, apiKey, 'responses')
  // Preset-declared headers first: `Authorization` is applied last so a preset can
  // never shadow the credential, and the resolver already drops framing headers.
  const upstreamRequestHeaders: Record<string, string> = {}
  applyUpstreamHeaders(upstreamRequestHeaders, upstreamHeaders)
  upstreamRequestHeaders['Content-Type'] = 'application/json'
  Object.assign(upstreamRequestHeaders, auth)
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)
  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const traceCallId = traceContext
    ? startProxyTraceCall({
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
      })
    : undefined

  let upstream: Response
  try {
    const initialRequest = transformed
    const serialized = JSON.stringify(initialRequest)
    upstream = await fetchUpstreamWithTimeout(url, {
      method: 'POST',
      headers: upstreamRequestHeaders,
      body: serialized,
      redirect: azure ? 'error' : redirect,
      ...proxyOptions,
    }, networkSettings, isStream, sentBody => {
      transformed = sentBody === serialized ? initialRequest : JSON.parse(sentBody)
    })
  } catch (err) {
    if (traceContext) {
      recordProxyTraceInBackground({
        callId: traceCallId,
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
        startedAtMs,
        error: err,
      })
      markTraceErrorRecorded(err)
    }
    throw err
  }

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => '')
    const errText = azure ? cloudErrorRedactor(apiKey, auth)(detail) : detail
    let policyError = null
    try {
      policyError = getOpenAIPolicyError(JSON.parse(errText))
    } catch {
      // Unstructured upstream failures keep their existing error classification.
    }
    const errorBody = {
      type: 'error',
      error: policyError ? { type: 'permission_error', ...policyError } : {
        type: azure ? cloudErrorType(upstream.status) : 'api_error',
        message: `Upstream returned HTTP ${upstream.status}: ${errText.slice(0, 500)}`,
      },
    }
    if (traceContext) {
      recordProxyTraceInBackground({
        context: traceContext,
        callId: traceCallId,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
        startedAtMs,
        responseStatus: upstream.status,
        upstreamResponseBody: errText,
        anthropicResponseBody: errorBody,
        responseHeaders: upstream.headers,
      })
    }
    return Response.json(
      errorBody,
      { status: policyError ? 403 : upstream.status },
    )
  }

  if (isStream) {
    if (!upstream.body) {
      if (traceContext) {
        recordProxyTraceInBackground({
          callId: traceCallId,
          context: traceContext,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: upstreamRequestHeaders,
          startedAt,
          startedAtMs,
          error: new Error('Upstream returned no body for stream'),
        })
      }
      return Response.json(
        { type: 'error', error: { type: 'api_error', message: 'Upstream returned no body for stream' } },
        { status: 502 },
      )
    }
    const upstreamBody = withStreamIdleTimeout(upstream.body, networkSettings.aiRequestTimeoutMs)
    const observedBody = traceContext?.protocolTrace
      ? observeProtocolStream(upstreamBody, traceContext.protocolTrace) : upstreamBody
    const converted = openaiResponsesStreamToAnthropic(observedBody, body.model)
    const anthropicStream = azure ? redactCloudStreamErrors(converted, cloudErrorRedactor(apiKey, auth)) : converted
    const tracedStream = traceContext
      ? captureTraceStream(anthropicStream, async (bodySnapshot, error, protocolTraceEnd) => {
          await recordProxyTrace({
            callId: traceCallId,
            context: traceContext,
            model: body.model,
            upstreamUrl: url,
            upstreamRequest: transformed,
            requestHeaders: upstreamRequestHeaders,
            startedAt,
            startedAtMs,
            responseStatus: 200,
            responseBodySnapshot: bodySnapshot,
            protocolTraceEnd,
            responseHeaders: upstream.headers,
            ...(error ? { error } : {}),
          })
        })
      : anthropicStream
    return new Response(tracedStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    })
  }

  // Non-streaming
  const responseBody = await upstream.json()
  const policyError = getOpenAIPolicyError(responseBody)
  const anthropicResponse = policyError
    ? { type: 'error', error: { type: 'permission_error', ...policyError } }
    : openaiResponsesToAnthropic(responseBody, body.model)
  if (traceContext) {
    recordProxyTraceInBackground({
      callId: traceCallId,
      context: traceContext,
      model: body.model,
      upstreamUrl: url,
      upstreamRequest: transformed,
      requestHeaders: upstreamRequestHeaders,
      startedAt,
      startedAtMs,
      responseStatus: 200,
      upstreamResponseBody: responseBody,
      anthropicResponseBody: anthropicResponse,
      responseHeaders: upstream.headers,
    })
  }
  return Response.json(anthropicResponse, { status: policyError ? 403 : 200 })
}

/** Native cloud protocols share the binding, timeout, tracing and stream lifetime. */
async function handleCloud(
  body: AnthropicRequest,
  target: CloudTarget,
  networkSettings: ProxyNetworkSettings,
  traceContext: ProxyTraceContext | null,
  budgetSource: RequestCompatibilityOptions['budgetSource'],
): Promise<Response> {
  const isStream = body.stream === true
  const { url, headers: upstreamRequestHeaders, protocol, transformed, serialized } =
    await prepareCloudRequest(target, body, budgetSource)
  const redact = cloudErrorRedactor(target.apiKey, upstreamRequestHeaders)
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)
  const send = (payload: string, signal?: AbortSignal) => {
    const binding = networkSettings.bindingSignal
    const bindingSignal = binding && signal ? AbortSignal.any([binding, signal]) : binding ?? signal
    return fetchUpstreamWithTimeout(url, {
      method: 'POST', headers: upstreamRequestHeaders, body: payload, redirect: 'error', ...proxyOptions,
    }, { ...networkSettings, bindingSignal }, isStream)
  }
  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const traceCallId = traceContext
    ? startProxyTraceCall({
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
      })
    : undefined
  const trace = (fields: Partial<RecordProxyTraceInput>) => {
    if (!traceContext) return
    recordProxyTraceInBackground({
      callId: traceCallId,
      context: traceContext,
      model: body.model,
      upstreamUrl: url,
      upstreamRequest: transformed,
      requestHeaders: upstreamRequestHeaders,
      startedAt,
      startedAtMs,
      ...fields,
    })
  }

  let upstream: Response
  try {
    upstream = await send(serialized)
  } catch (err) {
    const failure = cloudFailure(err, redact)
    trace({ error: new Error(failure.body.error.message) })
    return Response.json(failure.body, { status: failure.status })
  }

  if (!upstream.ok) {
    const errText = redact(await upstream.text().catch(() => ''))
    const errorBody = {
      type: 'error',
      error: { type: cloudErrorType(upstream.status), message: `Upstream returned HTTP ${upstream.status}: ${errText.slice(0, 500)}` },
    }
    trace({
      responseStatus: upstream.status,
      upstreamResponseBody: errText,
      anthropicResponseBody: errorBody,
      responseHeaders: upstream.headers,
    })
    return Response.json(errorBody, { status: upstream.status })
  }

  // Only the first request is traced; continuations carry the same body plus a token.
  const requestId = upstream.headers.get('x-amzn-requestid')
  const resend = async (continuationToken: string, signal?: AbortSignal): Promise<Response> => {
    const response = await send(JSON.stringify({ ...transformed, continuationToken }), signal)
    if (response.ok) return response
    const errText = await response.text().catch(() => '')
    let message: string | undefined
    try {
      message = geminiErrorMessage(JSON.parse(errText))
    } catch {
      // An unstructured failure keeps its raw text below.
    }
    throw new GeminiUpstreamError(
      `Gemini continuation returned HTTP ${response.status}: ${redact(message ?? errText).slice(0, 500)}`,
      response.status,
    )
  }

  if (isStream) {
    if (!upstream.body) {
      trace({ error: new Error('Upstream returned no body for stream') })
      return Response.json(
        { type: 'error', error: { type: 'api_error', message: 'Upstream returned no body for stream' } },
        { status: 502 },
      )
    }
    const idle = (stream: ReadableStream<Uint8Array>) => withStreamIdleTimeout(stream, networkSettings.aiRequestTimeoutMs)
    const source = idle(upstream.body)
    let anthropicStream = source
    if (protocol === 'bedrock_converse') {
      anthropicStream = bedrockConverseStreamToAnthropic(source, body.model, requestId, redact)
    } else if (protocol === 'gemini') {
      anthropicStream = geminiStreamToAnthropic(source, body.model, async (token, signal) => {
        const response = await resend(token, signal)
        if (!response.body) throw new GeminiUpstreamError('Gemini continuation returned no body for stream')
        return idle(response.body)
      }, redact)
    } else {
      anthropicStream = redactCloudStreamErrors(source, redact)
    }
    const tracedStream = traceContext
      ? captureTraceStream(anthropicStream, async (bodySnapshot, error, protocolTraceEnd) => {
          await recordProxyTrace({
            callId: traceCallId,
            context: traceContext,
            model: body.model,
            upstreamUrl: url,
            upstreamRequest: transformed,
            requestHeaders: upstreamRequestHeaders,
            startedAt,
            startedAtMs,
            responseStatus: 200,
            responseBodySnapshot: bodySnapshot,
            protocolTraceEnd,
            responseHeaders: upstream.headers,
            ...(error ? { error } : {}),
          })
        })
      : anthropicStream
    return new Response(tracedStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    })
  }

  // Non-streaming
  try {
    const responseBody = await upstream.json()
    const anthropicResponse = await cloudResponseToAnthropic(
      protocol, responseBody, body.model, requestId, async token => (await resend(token)).json(),
    )
    trace({
      responseStatus: upstream.status, upstreamResponseBody: responseBody,
      anthropicResponseBody: anthropicResponse, responseHeaders: upstream.headers,
    })
    return Response.json(anthropicResponse)
  } catch (err) {
    const failure = cloudFailure(err, redact, err instanceof GeminiUpstreamError ? err.status : undefined)
    trace({ responseStatus: failure.status, anthropicResponseBody: failure.body, responseHeaders: upstream.headers })
    return Response.json(failure.body, { status: failure.status })
  }
}

function buildProxyTraceContext(
  traceSessionId: string | null,
  config: { id: string; name: string; apiFormat: string },
  anthropicRequest: AnthropicRequest,
): ProxyTraceContext | null {
  const sessionId = traceSessionId?.trim()
  if (!sessionId) return null
  return {
    sessionId,
    provider: {
      id: config.id,
      name: config.name,
      format: config.apiFormat,
    },
    anthropicRequest,
  }
}

function createProxyTraceRequestBody(context: ProxyTraceContext, upstreamRequest: unknown): Record<string, unknown> {
  return upstreamRequest
    ? {
        anthropic: context.anthropicRequest,
        upstream: upstreamRequest,
      }
    : {
        anthropic: context.anthropicRequest,
      }
}

function startProxyTraceCall({
  context,
  model,
  upstreamUrl,
  upstreamRequest,
  requestHeaders,
  startedAt,
}: {
  context: ProxyTraceContext
  model: string
  upstreamUrl: string
  upstreamRequest: unknown
  requestHeaders: Record<string, string>
  startedAt: string
}): string {
  const callId = createTraceCallId()
  void traceCaptureService.recordCall({
    id: callId,
    sessionId: context.sessionId,
    source: 'proxy',
    provider: context.provider,
    model,
    status: 'pending',
    startedAt,
    request: {
      method: 'POST',
      url: upstreamUrl,
      headers: requestHeaders,
      bodySnapshot: createTraceBodySnapshot({
        pending: true,
        note: 'proxy request body captured on call completion',
      }),
    },
    metadata: {
      phase: 'upstream_fetch_started',
      ...(context.protocolTrace ? { protocolTrace: context.protocolTrace.snapshot() } : {}),
    },
  })
  void traceCaptureService.recordEvent({
    sessionId: context.sessionId,
    callId,
    source: 'proxy',
    provider: context.provider,
    model,
    timestamp: startedAt,
    phase: 'upstream_fetch_started',
    severity: 'info',
    title: 'Upstream fetch started',
    metadata: {
      url: upstreamUrl,
    },
  })
  return callId
}

type RecordProxyTraceInput = {
  callId?: string
  context: ProxyTraceContext
  model: string
  upstreamUrl: string
  upstreamRequest: unknown
  requestHeaders?: Record<string, string>
  startedAt: string
  startedAtMs: number
  responseStatus?: number
  upstreamResponseBody?: unknown
  anthropicResponseBody?: unknown
  responseBodySnapshot?: TraceBodySnapshot
  responseHeaders?: Headers
  error?: unknown
  protocolTraceEnd?: Exclude<ProtocolTraceTransport, 'open'>
}

function recordProxyTraceInBackground(input: RecordProxyTraceInput): void {
  void recordProxyTrace(input).catch(() => {})
}

async function recordProxyTrace({
  callId,
  context,
  model,
  upstreamUrl,
  upstreamRequest,
  requestHeaders,
  startedAt,
  startedAtMs,
  responseStatus,
  upstreamResponseBody,
  anthropicResponseBody,
  responseBodySnapshot,
  responseHeaders,
  error,
  protocolTraceEnd,
}: RecordProxyTraceInput): Promise<void> {
  const completedAt = new Date().toISOString()
  const requestBody = createProxyTraceRequestBody(context, upstreamRequest)
  const responseBody = anthropicResponseBody === undefined && upstreamResponseBody === undefined
    ? undefined
    : {
        ...(upstreamResponseBody !== undefined ? { upstream: upstreamResponseBody } : {}),
        ...(anthropicResponseBody !== undefined ? { anthropic: anthropicResponseBody } : {}),
      }

  const observer = context.protocolTrace
  if (observer) {
    if (upstreamResponseBody !== undefined) {
      if (typeof upstreamResponseBody !== 'string') observer.observeJson(upstreamResponseBody)
      else if (upstreamResponseBody.length <= 64 * 1024) {
        try { observer.observeJson(JSON.parse(upstreamResponseBody)) } catch { /* Unstructured HTTP error. */ }
      }
      observer.finish(error || (responseStatus ?? 200) >= 400 ? 'error' : 'non_stream')
    } else if (protocolTraceEnd) {
      observer.finish(protocolTraceEnd)
    } else if (error) {
      observer.finish('error')
    }
  }

  await traceCaptureService.recordCall({
    ...(callId ? { id: callId } : {}),
    sessionId: context.sessionId,
    source: 'proxy',
    provider: context.provider,
    model,
    startedAt,
    completedAt,
    durationMs: Date.now() - startedAtMs,
    request: {
      method: 'POST',
      url: upstreamUrl,
      headers: requestHeaders,
      body: requestBody,
    },
    ...(responseStatus !== undefined
      ? {
          response: {
            status: responseStatus,
            headers: responseHeaders,
            ...(responseBodySnapshot ? { bodySnapshot: responseBodySnapshot } : { body: responseBody }),
          },
        }
      : {}),
    ...(error ? { error } : {}),
    metadata: {
      phase: error ? 'upstream_fetch_failed' : 'upstream_fetch_completed',
      ...(observer ? {
        protocolTrace: {
          ...observer.snapshot(),
          ...(protocolTraceEnd ? { delivery: protocolTraceEnd } : {}),
        },
      } : {}),
    },
  })
  await traceCaptureService.recordEvent({
    sessionId: context.sessionId,
    ...(callId ? { callId } : {}),
    source: 'proxy',
    provider: context.provider,
    model,
    timestamp: completedAt,
    phase: error ? 'upstream_fetch_failed' : 'upstream_fetch_completed',
    severity: error ? 'error' : responseStatus !== undefined && responseStatus >= 400 ? 'warning' : 'info',
    title: error ? 'Upstream fetch failed' : 'Upstream fetch completed',
    message: error instanceof Error ? error.message : error ? String(error) : undefined,
    metadata: {
      status: responseStatus,
      url: upstreamUrl,
    },
  })
}

function captureTraceStream(
  stream: ReadableStream<Uint8Array>,
  onComplete: (snapshot: TraceBodySnapshot, error?: unknown, end?: Exclude<ProtocolTraceTransport, 'open'>) => Promise<void>,
  contentEncoding?: string,
): ReadableStream<Uint8Array> {
  // The Anthropic passthrough forwards raw upstream bytes (`decompress:
  // false`), so a compressed SSE body would otherwise be stored as binary
  // garbage. Decompress the *trace copy* while it streams — the capture cap
  // applies to decoded output, so truncation, client cancellation, or an
  // upstream error leave a readable plain-text prefix instead of an
  // unterminated gzip member, and a highly compressible body cannot blow past
  // the memory cap before it is counted.
  const chunks: Uint8Array[] = []
  let bytes = 0
  let truncated = false
  let finalized = false
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null

  const captureDecoded = (chunk: Uint8Array) => {
    bytes += chunk.byteLength
    if (bytes <= TRACE_STREAM_CAPTURE_BYTES) {
      chunks.push(chunk)
    } else {
      truncated = true
    }
  }

  const finalize = async (error?: unknown, end: Exclude<ProtocolTraceTransport, 'open'> = 'eof') => {
    if (finalized) return
    finalized = true
    const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
    let offset = 0
    for (const chunk of chunks) {
      joined.set(chunk, offset)
      offset += chunk.byteLength
    }
    const snapshot = createTraceBodySnapshot(
      unsupportedEncoding
        ? '[trace body unavailable: unsupported content encoding]'
        : unexpectedDecompressionFailure
          ? '[trace body unavailable: decompression failed]'
          : new TextDecoder().decode(joined),
      { alreadyTruncated: truncated },
    )
    await onComplete(snapshot, error, end).catch(() => {})
  }

  // The streaming branch decodes a *single* known codec (gzip/x-gzip or
  // deflate). Stacked or unknown encodings cannot be unwound here — mark the
  // trace unavailable instead of storing compressed bytes decoded as UTF-8.
  // The buffered path still unwinds every codec via decodeTraceBytes.
  const encodings = parseContentEncodings(contentEncoding)
  const singleKnownCodec = encodings.length === 1 && SUPPORTED_TRACE_CODECS.has(encodings[0]!)
  const unsupportedEncoding = encodings.length > 0 && !singleKnownCodec
  const decompressor = singleKnownCodec
    ? encodings[0] === 'deflate'
      ? createInflate()
      : createGunzip()
    : null
  // node:zlib streams honor the Writable backpressure contract: write()
  // returns false when the writable buffer is full and the caller must wait
  // for 'drain' before writing more. The trace copy is a side channel, but it
  // still must not buffer an unbounded amount of compressed input.
  let decompressorFailed = false
  let decompressorEnded = false
  // Explicitly ended by design (client cancel, capture cap, upstream read
  // error): an end() on an unterminated gzip member then errors as expected
  // and the decoded plain-text prefix is kept. Only a body that fails to
  // decompress while ending normally marks the trace unavailable — an error
  // from zlib is delivered asynchronously, so "ended before the error" is not
  // a reliable signal, but the ending path itself is.
  let activelyEnded = false
  let unexpectedDecompressionFailure = false
  let decompressEnded: Promise<void> = Promise.resolve()
  if (decompressor) {
    decompressor.on('data', captureDecoded)
    // Partial data is already captured; an error mid-stream must not surface
    // beyond the trace copy.
    decompressor.on('error', () => {
      if (!activelyEnded) {
        unexpectedDecompressionFailure = true
      }
      decompressorFailed = true
    })
    decompressEnded = new Promise(resolve => {
      decompressor.on('end', resolve)
      decompressor.on('error', resolve)
    })
  }

  // Resolve when the decompressor is ready for more input. An errored stream
  // never drains and rejects further writes, so failure also resolves — the
  // loop must stop feeding it afterwards. An end() from the cancel/cap path
  // may finish through 'finish'/'close' without ever emitting 'drain', so the
  // waiter settles on any of the terminal events or the read loop would hang
  // with the upstream reader lock never released.
  const waitForDecompressorDrain = (): Promise<void> => {
    if (!decompressor || decompressorFailed || decompressorEnded) return Promise.resolve()
    return new Promise<void>(resolve => {
      const settle = () => {
        decompressor.off('drain', settle)
        decompressor.off('error', settle)
        decompressor.off('finish', settle)
        decompressor.off('close', settle)
        resolve()
      }
      decompressor.once('drain', settle)
      decompressor.once('error', settle)
      decompressor.once('finish', settle)
      decompressor.once('close', settle)
    })
  }

  // End the decompressor gracefully instead of destroying it: destroy()
  // would drop data already written but not yet flushed as 'data', so a
  // cancelled or errored stream would lose the decoded prefix. end() flushes
  // what was received; an unterminated gzip member then errors, which
  // resolves decompressEnded through the error branch.
  const finishDecompressor = async () => {
    if (!decompressor) return
    if (!decompressorEnded) {
      decompressorEnded = true
      try {
        decompressor.end()
      } catch {
        decompressor.destroy()
        return
      }
    }
    await decompressEnded
  }

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      reader = stream.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          controller.enqueue(value)
          if (decompressor) {
            if (!decompressorFailed && !decompressorEnded) {
              if (truncated) {
                // The decoded trace already exceeded the capture cap: stop
                // feeding the decompressor so the trace side work cannot
                // grow without bound or delay upstream cancellation. end()
                // flushes the bytes already accepted, preserving the
                // captured plain-text prefix.
                decompressorEnded = true
                activelyEnded = true
                decompressor.end()
              } else if (!decompressor.write(value)) {
                await waitForDecompressorDrain()
              }
            }
          } else if (!unsupportedEncoding) {
            captureDecoded(value)
          }
        }
        controller.close()
        await finishDecompressor()
        void finalize()
      } catch (err) {
        controller.error(err)
        activelyEnded = true
        await finishDecompressor()
        void finalize(err, 'error')
      } finally {
        reader?.releaseLock()
        reader = null
      }
    },
    async cancel(reason) {
      const error = reason instanceof Error
        ? reason
        : new Error(reason ? `Stream cancelled: ${String(reason)}` : 'Stream cancelled')
      activelyEnded = true
      await finishDecompressor()
      void finalize(error, 'cancelled')
      await reader?.cancel(reason).catch(() => undefined)
    },
  })
}
