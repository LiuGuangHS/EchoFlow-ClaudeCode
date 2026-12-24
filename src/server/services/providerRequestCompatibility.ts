import type { ProviderTestStepResult } from '../types/provider.js'
import { getNetworkProxyFetchOptions, type NetworkSettings } from './networkSettings.js'
import { cloudErrorRedactor } from '../proxy/cloudErrors.js'
import { CloudAuthError } from '../proxy/cloudAuth.js'
import { cloudResponseToAnthropic, openaiTarget, prepareCloudRequest, type CloudTarget } from '../proxy/cloudProtocol.js'
import { isAzureOpenAIEndpoint } from '../proxy/openaiEndpoint.js'
import { anthropicToOpenaiChat } from '../proxy/transform/anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from '../proxy/transform/anthropicToOpenaiResponses.js'
import { openaiChatToAnthropic } from '../proxy/transform/openaiChatToAnthropic.js'
import { openaiResponsesToAnthropic } from '../proxy/transform/openaiResponsesToAnthropic.js'
import type { AnthropicRequest, OpenAIChatResponse, OpenAIResponsesResponse } from '../proxy/transform/types.js'

type ProbeTarget = CloudTarget & { networkSettings: NetworkSettings }

export function isCloudProbeTarget({ format, base }: Pick<CloudTarget, 'format' | 'base'>): boolean {
  if (format === 'openai_chat' || format === 'openai_responses') return URL.canParse(base) && isAzureOpenAIEndpoint(base)
  return format === 'gemini' || format === 'google_vertex' || format === 'azure_openai' || format === 'bedrock_converse'
}

async function prepareProbe(target: ProbeTarget, request: AnthropicRequest) {
  const { format, base, apiKey, requestCompatibility } = target
  if (format !== 'azure_openai' && format !== 'openai_chat' && format !== 'openai_responses') {
    return prepareCloudRequest(target, request)
  }
  const responses = format === 'openai_responses'
  const { url, auth } = openaiTarget(base, request.model, apiKey, responses ? 'responses' : 'chat/completions', format === 'azure_openai')
  const headers = { ...target.upstreamHeaders, 'Content-Type': 'application/json', ...auth }
  const transformed = responses
    ? anthropicToOpenaiResponses(request, { requestCompatibility })
    : anthropicToOpenaiChat(request, { requestCompatibility })
  return {
    url, headers, transformed, serialized: JSON.stringify(transformed),
    protocol: responses ? 'openai_responses' as const : 'openai_chat' as const,
  }
}

/** The two probe steps exercise the production wire contract with explicit, small budgets. */
export async function probeCloudProvider(
  target: ProbeTarget,
  request: AnthropicRequest,
  step: 'connectivity' | 'proxy',
): Promise<ProviderTestStepResult> {
  const started = Date.now()
  const { networkSettings } = target
  let httpStatus: number | undefined
  let redact = cloudErrorRedactor(target.apiKey, {})
  try {
    const wire = await prepareProbe(target, { ...request, stream: false })
    const { url, headers, protocol } = wire
    redact = cloudErrorRedactor(target.apiKey, headers)
    const post = async (body: string) => {
      const response = await fetch(url, {
        method: 'POST', headers, body, redirect: 'error',
        signal: AbortSignal.timeout(networkSettings.aiRequestTimeoutMs),
        ...getNetworkProxyFetchOptions(networkSettings, url),
      })
      httpStatus = response.status
      if (!response.ok) {
        const text = await response.text()
        throw new Error('Upstream HTTP ' + response.status + ': ' + text)
      }
      const data = await response.json() as Record<string, unknown>
      if (data?.error) throw new Error(JSON.stringify(data.error))
      return { data, requestId: response.headers.get('x-amzn-requestid') }
    }
    const { data, requestId } = await post(wire.serialized)
    let modelUsed = request.model
    if (step === 'connectivity') {
      const message = (data?.output as { message?: { content?: unknown } })?.message
      const value = protocol === 'openai_chat' ? data?.choices
        : protocol === 'openai_responses' ? data?.output
        : protocol === 'bedrock_converse' ? message?.content
        : protocol === 'vertex_anthropic' ? data?.content
        : data?.candidates ?? (data?.response as { candidates?: unknown })?.candidates
      if (!Array.isArray(value) || (protocol === 'openai_chat' && !value.length) ||
          (protocol === 'vertex_anthropic' && data.type !== 'message')) {
        throw new Error('Invalid ' + protocol + ' response from cloud endpoint')
      }
      const reported = data.modelVersion ?? data.model
      if (typeof reported === 'string' && reported) modelUsed = reported
    } else {
      const message = protocol === 'openai_chat'
        ? openaiChatToAnthropic(data as OpenAIChatResponse, request.model)
        : protocol === 'openai_responses'
          ? openaiResponsesToAnthropic(data as OpenAIResponsesResponse, request.model)
          : await cloudResponseToAnthropic(protocol, data, request.model, requestId, async continuationToken => {
              const next = await post(JSON.stringify({ ...wire.transformed, continuationToken }))
              return next.data
            })
      modelUsed = message.model || modelUsed
    }
    return { success: true, latencyMs: Date.now() - started, modelUsed, httpStatus }
  } catch (error) {
    if (error instanceof CloudAuthError) httpStatus = 401
    const detail = error instanceof Error ? error.message : String(error)
    return { success: false, latencyMs: Date.now() - started, error: redact(detail), modelUsed: request.model, httpStatus }
  }
}
