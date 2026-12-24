import { createHash } from 'node:crypto'
import { stripLeadingBillingHeader } from './billingHeader.js'
import { GEMINI_THOUGHT_SIGNATURE_PREFIX } from './anthropicToGemini.js'
import { documentProvenanceText, searchResultToText } from './anthropicToOpenaiChat.js'
import { hoistToolResultMediaForCompatibility } from './anthropicMediaHoist.js'
import { normalizeOpenAIReasoningEffort } from './effort.js'
import { parseReplayedToolInput } from './toolArguments.js'
import { RequestCompatibilityError, resolveRequestCompatibility, type RequestCompatibilityOptions } from './requestCompatibility.js'
import type { AnthropicContentBlock, AnthropicRequest } from './types.js'
import { LEGACY_GEMINI_THOUGHT_SIGNATURE_PREFIXES } from '../../../shared/brandCompatibility.js'

type Block = Record<string, unknown>
type Message = { role: 'user' | 'assistant'; content: Block[] }
type InferenceConfig = { maxTokens?: number; stopSequences?: string[]; temperature?: number; topP?: number }
type ConverseOptions = RequestCompatibilityOptions & { supportsNestedToolResultMedia?: boolean }

export function normalizeBedrockToolCallId(id: string, mistral: boolean): string {
  if (mistral && !/^[A-Za-z0-9]{9}$/.test(id)) {
    return createHash('sha256').update(id).digest('hex').slice(0, 9)
  }
  if (/^[A-Za-z0-9_-]{1,64}$/.test(id)) return id
  return 'tool_' + createHash('sha256').update(id).digest('hex').slice(0, 32)
}

const documentTypes = new Map([
  ['application/pdf', 'pdf'], ['text/csv', 'csv'], ['text/plain', 'txt'], ['text/markdown', 'md'],
  ['text/html', 'html'], ['application/msword', 'doc'], ['application/vnd.ms-excel', 'xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
])

function documentName(title: string | undefined, used: Set<string>): string {
  const base = title?.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9 ()[\]-]/g, '')
    .replace(/ +/g, ' ').trim().slice(0, 190) || 'Document'
  let name = base
  for (let suffix = 2; used.has(name); suffix++) name = base + ' (' + suffix + ')'
  used.add(name)
  return name
}

function userContent(block: AnthropicContentBlock, names: Set<string>): Block[] {
  if (block.type === 'text') return block.text.trim() ? [{ text: block.text }] : []
  if (block.type === 'search_result') return [{ text: searchResultToText(block) }]
  if (block.type === 'image') {
    const source = block.source
    if (source.type === 'url') return [{ text: '[Image: ' + source.url + ']' }]
    if (source.type === 'file') return [{ text: '[Image omitted: file-based image source]' }]
    const format = /^image\/(png|jpe?g|gif|webp)$/i.exec(source.media_type)?.[1]?.toLowerCase()
    if (!format) return [{ text: '[Image omitted: unsupported Bedrock image format ' + source.media_type + ']' }]
    if (!source.data) return [{ text: '[Image omitted: empty base64 payload]' }]
    return [{ image: { format: format === 'jpg' ? 'jpeg' : format, source: { bytes: source.data } } }]
  }
  if (block.type !== 'document') return []
  const provenance = documentProvenanceText(block)
  const result: Block[] = provenance ? [{ text: provenance }] : []
  const source = block.source
  switch (source.type) {
    case 'base64': {
      const format = documentTypes.get(source.media_type)
      if (!format) result.push({ text: '[Document omitted: unsupported Bedrock document type ' + source.media_type + ']' })
      else if (!source.data) result.push({ text: '[Document omitted: empty base64 payload]' })
      else result.push({ document: { format, name: documentName(block.title, names), source: { bytes: source.data } } })
      break
    }
    case 'content':
      if (typeof source.content === 'string') result.push({ text: source.content })
      else for (const item of source.content) result.push(...userContent(item, names))
      break
    case 'text': result.push({ text: source.data }); break
    case 'url': result.push({ text: source.url }); break
    case 'file': result.push({ text: '[Document omitted: file-based source]' }); break
  }
  return result
}

function convertMessages(body: AnthropicRequest, withTools: boolean, claude: boolean): Message[] {
  const names = new Set<string>()
  const mistral = /(?:^|[./])mistral\./i.test(body.model)
  const messages: Message[] = []
  for (const message of body.messages) {
    const blocks: AnthropicContentBlock[] = typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }] : message.content
    const content: Block[] = []
    for (const block of blocks) {
      switch (block.type) {
        case 'thinking':
          if (block.signature && !block.signature.startsWith(GEMINI_THOUGHT_SIGNATURE_PREFIX) && !LEGACY_GEMINI_THOUGHT_SIGNATURE_PREFIXES.some(prefix => block.signature.startsWith(prefix))) {
            content.push({ reasoningContent: { reasoningText: { text: block.thinking, signature: block.signature } } })
          }
          break
        case 'redacted_thinking':
          if (claude && block.data && !block.data.startsWith(GEMINI_THOUGHT_SIGNATURE_PREFIX) && !LEGACY_GEMINI_THOUGHT_SIGNATURE_PREFIXES.some(prefix => block.data.startsWith(prefix))) {
            content.push({ reasoningContent: { redactedContent: block.data } })
          }
          break
        case 'tool_use': {
          const input = parseReplayedToolInput(block.input)
          const toolUseId = normalizeBedrockToolCallId(block.id, mistral)
          content.push(withTools
            ? { toolUse: { toolUseId, name: block.name, input } }
            : { text: '[Tool call ' + block.name + '(' + JSON.stringify(input) + ')]' })
          break
        }
        case 'tool_result': {
          const items: AnthropicContentBlock[] = typeof block.content === 'string'
            ? [{ type: 'text', text: block.content }] : block.content ?? []
          const parts = items.flatMap(item => userContent(item, names))
          if (!parts.length) parts.push({ text: '(empty)' })
          if (withTools) {
            content.push({ toolResult: {
              toolUseId: normalizeBedrockToolCallId(block.tool_use_id, mistral),
              content: parts, ...(block.is_error && { status: 'error' }),
            } })
          } else {
            const text = parts.map(part => part.text).filter(Boolean).join('\n')
            content.push({ text: '[Tool result ' + block.tool_use_id + ']: ' + text }, ...parts.filter(part => !part.text))
          }
          break
        }
        default:
          content.push(...userContent(block, names))
      }
    }
    if (!content.length) continue
    if (content.some(item => item.document) && !content.some(item => item.text)) {
      content.unshift({ text: '[Attached document]' })
    }
    const previous = messages.at(-1)
    if (previous?.role === message.role) previous.content.push(...content)
    else messages.push({ role: message.role, content })
  }
  return messages
}

function toolsForConverse(body: AnthropicRequest) {
  const choice = body.tool_choice as { type?: string; name?: string } | undefined
  if (choice?.type === 'none') return
  const tools = (body.tools ?? [])
    .filter(tool => tool.name !== 'BatchTool' && tool.input_schema)
    .map(tool => ({
      toolSpec: {
        name: tool.name, ...(tool.description?.trim() && { description: tool.description }),
        inputSchema: { json: tool.input_schema },
      },
    }))
  if (!tools.length) return
  let toolChoice: Block | undefined
  if (choice?.type === 'auto') toolChoice = { auto: {} }
  if (choice?.type === 'any') toolChoice = { any: {} }
  if (choice?.type === 'tool' && tools.some(tool => tool.toolSpec.name === choice.name)) {
    toolChoice = { tool: { name: choice.name } }
  }
  return { tools, ...(toolChoice && { toolChoice }) }
}

function claudeOutputLimit(
  budget: ReturnType<typeof resolveRequestCompatibility>['outputBudget'],
  thinking: number,
): number {
  if (!Number.isSafeInteger(thinking) || thinking <= 0 || budget.reason === 'provider_omit' ||
      (budget.hardLimit !== undefined && budget.hardLimit <= thinking)) {
    throw new RequestCompatibilityError('Bedrock Claude requires maxTokens above the thinking budget within the configured output limit')
  }
  const limit = budget.effective
  if (limit !== undefined && limit > thinking) return limit
  const headroom = budget.source === 'default' && !budget.configured ? 4096 : 1024
  return Math.min(thinking + headroom, budget.hardLimit ?? Number.MAX_SAFE_INTEGER)
}

export function anthropicToBedrockConverse(body: AnthropicRequest, options: ConverseOptions = {}) {
  const policy = resolveRequestCompatibility(body, { ...options, protocol: 'bedrock_converse' })
  const { outputBudget, structuredOutput } = policy
  const inferenceConfig: InferenceConfig = {}
  if (outputBudget.effective !== undefined) inferenceConfig.maxTokens = outputBudget.effective
  const additional: Record<string, unknown> = {}
  const claude = /(?:^|[./])claude[-.]/i.test(body.model)
  const openai = /(?:^|[./])openai\./i.test(body.model)
  const nova2 = /(?:^|[./])nova-2-/i.test(body.model)
  const thinking = policy.passReasoning && body.thinking?.type !== 'disabled' ? body.thinking : undefined
  const effort = policy.passReasoning ? normalizeOpenAIReasoningEffort(body.output_config?.effort) : undefined
  const toolConfig = toolsForConverse(body)

  if (claude) {
    if (thinking?.type === 'enabled') {
      inferenceConfig.maxTokens = claudeOutputLimit(outputBudget, thinking.budget_tokens ?? 0)
      additional.thinking = { type: 'enabled', budget_tokens: thinking.budget_tokens }
    }
    if (thinking?.type === 'adaptive') additional.thinking = { type: 'adaptive' }
    if (effort) additional.output_config = { effort }
    if (toolConfig && policy.parallelToolCalls === false) additional.tool_choice = body.tool_choice
  } else if (nova2 && (thinking || effort)) {
    const level = effort === 'max' || effort === 'xhigh' ? 'high' : effort ?? 'medium'
    additional.reasoningConfig = { type: 'enabled', maxReasoningEffort: level }
    if (level === 'high') {
      if (outputBudget.hardLimit !== undefined || outputBudget.configured !== undefined) {
        throw new RequestCompatibilityError('Bedrock Nova high reasoning cannot honor a configured output limit')
      }
      delete inferenceConfig.maxTokens
    }
  } else if (openai && effort) {
    additional.reasoning_effort = effort
  }
  const allowSampling = !(claude && thinking) && !(openai && !/gpt-oss/i.test(body.model))
  if (policy.passSamplingParams && allowSampling) {
    if (body.temperature !== undefined) inferenceConfig.temperature = body.temperature
    if (body.top_p !== undefined && (!claude || body.temperature === undefined)) inferenceConfig.topP = body.top_p
  }
  if (body.stop_sequences?.length && !openai) inferenceConfig.stopSequences = body.stop_sequences
  const system = (typeof body.system === 'string' ? [body.system] : body.system?.map(block => block.text) ?? [])
    .map(stripLeadingBillingHeader).filter(text => text.trim()).map(text => ({ text }))
  const source = options.supportsNestedToolResultMedia === false ? hoistToolResultMediaForCompatibility(body) : body
  const jsonSchema: { name: string; description?: string; schema: string } | undefined = structuredOutput && {
    name: structuredOutput.name,
    ...(structuredOutput.description?.trim() && { description: structuredOutput.description }),
    schema: JSON.stringify(structuredOutput.schema),
  }
  return {
    messages: convertMessages(source, !!toolConfig, claude),
    ...(system.length > 0 && { system }),
    ...(toolConfig && { toolConfig }),
    ...(Object.keys(inferenceConfig).length > 0 && { inferenceConfig }),
    ...(Object.keys(additional).length > 0 && { additionalModelRequestFields: additional }),
    ...(claude && { additionalModelResponseFieldPaths: ['/delta/stop_sequence'] }),
    ...(jsonSchema && { outputConfig: { textFormat: { type: 'json_schema', structure: { jsonSchema } } } }),
    ...(policy.serviceTier && { serviceTier: { type: policy.serviceTier } }),
  }
}
