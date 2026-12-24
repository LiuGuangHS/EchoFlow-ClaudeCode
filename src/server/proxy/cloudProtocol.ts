import type { ProviderAuthStrategy, RequestCompatibility } from '../types/provider.js'
import { buildBedrockConverseEndpoint } from './bedrockEndpoint.js'
import {
  buildBedrockRequestHeaders,
  buildOpenaiAuthHeaders,
  buildVertexServiceTierHeaders,
  resolveVertexAuthHeaders,
} from './cloudAuth.js'
import { buildGeminiEndpoint, buildVertexAnthropicEndpoint, isVertexAnthropicTarget, isVertexEndpointUrl } from './geminiEndpoint.js'
import { buildOpenaiEndpoint, isAzureOpenAIEndpoint } from './openaiEndpoint.js'
import { bedrockConverseResponseToAnthropic } from './streaming/bedrockConverseToAnthropic.js'
import { geminiResponseToAnthropic } from './streaming/geminiStreamToAnthropic.js'
import { anthropicToBedrockConverse } from './transform/anthropicToBedrockConverse.js'
import { anthropicToGemini } from './transform/anthropicToGemini.js'
import { hoistToolResultMediaForCompatibility } from './transform/anthropicMediaHoist.js'
import { resolveRequestCompatibility, RequestCompatibilityError, type RequestCompatibilityOptions } from './transform/requestCompatibility.js'
import type { AnthropicRequest, AnthropicResponse } from './transform/types.js'

export type CloudTarget = {
  format: string
  base: string
  apiKey: string
  authStrategy: ProviderAuthStrategy
  requestCompatibility?: RequestCompatibility
  upstreamHeaders: Record<string, string>
  supportsNestedToolResultMedia?: boolean
}

export function openaiTarget(
  base: string,
  model: string,
  apiKey: string,
  endpoint: 'chat/completions' | 'responses',
  forceAzure = false,
) {
  const azure = forceAzure || isAzureOpenAIEndpoint(base)
  const url = buildOpenaiEndpoint(base, endpoint, { modelId: model, forceAzure: azure })
  return { url, azure, auth: buildOpenaiAuthHeaders({ url, apiKey, forceAzure: azure }) }
}

function vertexAnthropicBody(body: AnthropicRequest, options: RequestCompatibilityOptions, hoist: boolean) {
  const { model, ...request } = hoist ? hoistToolResultMediaForCompatibility(body) : body
  const { outputBudget, passReasoning } = resolveRequestCompatibility(body, { ...options, protocol: 'openai_chat' })
  request.max_tokens = outputBudget.effective ?? request.max_tokens
  if (outputBudget.reason === 'provider_omit') throw new RequestCompatibilityError('Vertex Claude requires max_tokens')
  if (!passReasoning) {
    delete request.thinking
    if (request.output_config) {
      const { effort, ...output } = request.output_config
      request.output_config = output
    }
  }
  if (request.thinking?.type === 'enabled' && (request.thinking.budget_tokens ?? 0) >= request.max_tokens) {
    throw new RequestCompatibilityError('Vertex Claude thinking budget must be lower than the output limit')
  }
  if (options.requestCompatibility?.sampling === 'unsupported') {
    delete request.temperature
    delete request.top_p
  }
  return { ...request, anthropic_version: 'vertex-2023-10-16' }
}

export async function prepareCloudRequest(
  target: CloudTarget,
  body: AnthropicRequest,
  budgetSource: RequestCompatibilityOptions['budgetSource'] = 'explicit',
) {
  const { format, base, apiKey, requestCompatibility, supportsNestedToolResultMedia } = target
  const options = { requestCompatibility, budgetSource, supportsNestedToolResultMedia }
  const stream = body.stream === true
  const headers = { ...target.upstreamHeaders, 'Content-Type': 'application/json' }
  if (format === 'bedrock_converse') {
    const url = buildBedrockConverseEndpoint(base, body.model, stream)
    const transformed = anthropicToBedrockConverse(body, options)
    const serialized = JSON.stringify(transformed)
    const signed = await buildBedrockRequestHeaders({
      url, method: 'POST', rawCredential: apiKey, body: serialized, baseHeaders: headers,
    })
    return { protocol: 'bedrock_converse' as const, url, headers: signed, transformed, serialized }
  }
  if (format !== 'gemini' && format !== 'google_vertex') throw new RequestCompatibilityError('Unknown cloud protocol')
  const isVertex = format === 'google_vertex' || isVertexEndpointUrl(base)
  const anthropic = format === 'google_vertex' && isVertexAnthropicTarget(base, body.model)
  const url = anthropic
    ? buildVertexAnthropicEndpoint(base, body.model, stream)
    : buildGeminiEndpoint(base, body.model, stream, { isVertex })
  const transformed = anthropic
    ? vertexAnthropicBody(body, options, supportsNestedToolResultMedia === false)
    : anthropicToGemini(body, { ...options, isVertex })
  if (isVertex) {
    Object.assign(headers, buildVertexServiceTierHeaders(requestCompatibility?.serviceTier),
      await resolveVertexAuthHeaders(apiKey, target.authStrategy, base))
  } else {
    Object.assign(headers, { 'x-goog-api-key': apiKey })
  }
  return {
    protocol: anthropic ? 'vertex_anthropic' as const : 'gemini' as const,
    url, headers, transformed, serialized: JSON.stringify(transformed),
  }
}

export type CloudRequest = Awaited<ReturnType<typeof prepareCloudRequest>>

export async function cloudResponseToAnthropic(
  protocol: CloudRequest['protocol'],
  value: unknown,
  model: string,
  requestId: string | null,
  resume: (token: string) => Promise<unknown>,
): Promise<AnthropicResponse> {
  if (protocol === 'bedrock_converse') return bedrockConverseResponseToAnthropic(value, model, requestId)
  if (protocol === 'gemini') return geminiResponseToAnthropic(value, model, resume)
  const response = value as AnthropicResponse
  if (response?.type !== 'message' || !Array.isArray(response.content)) {
    throw new Error('Invalid Vertex Claude message')
  }
  return response
}
