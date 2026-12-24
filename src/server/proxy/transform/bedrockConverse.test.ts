import { describe, expect, test } from 'bun:test'
import { bedrockConverseResponseToAnthropic } from '../streaming/bedrockConverseToAnthropic.js'
import { anthropicToBedrockConverse } from './anthropicToBedrockConverse.js'
import { encodeGeminiThoughtSignature } from './anthropicToGemini.js'
import { RequestCompatibilityError, resolveRequestCompatibility } from './requestCompatibility.js'
import type { AnthropicRequest } from './types.js'

const request: AnthropicRequest = {
  model: 'us.anthropic.claude-sonnet-4-6-v1:0', max_tokens: 2048,
  messages: [{ role: 'user', content: 'inspect' }],
}

describe('native output contracts', () => {
  for (const [protocol, field] of [
    ['gemini', 'maxOutputTokens'], ['google_vertex', 'maxOutputTokens'],
    ['bedrock_converse', 'maxTokens'], ['azure_openai', 'max_tokens'],
  ] as const) {
    test(protocol + ' reports its native field and resolves the configured tier', () => {
      const result = resolveRequestCompatibility(request, {
        protocol, requestCompatibility: { serviceTier: 'priority', outputTokenLimit: 300 },
      })
      expect(result.outputBudget).toMatchObject({ field, effective: 300, reason: 'hard_limit' })
      expect(result.serviceTier).toBe('priority')
      expect(resolveRequestCompatibility(request, { protocol, requestCompatibility: { serviceTier: 'auto' } }).serviceTier).toBeUndefined()
    })
  }

  test('a Claude thought must leave visible output space within the ceiling', () => {
    const body = { ...request, thinking: { type: 'enabled', budget_tokens: 2048 }, temperature: 0.7, top_p: 0.9 }
    const transform = (outputTokenLimit: number) => anthropicToBedrockConverse(body, {
      passSamplingParams: true, requestCompatibility: { outputTokenLimit },
    })
    expect(() => transform(2048)).toThrow(RequestCompatibilityError)
    expect(transform(2049).inferenceConfig).toEqual({ maxTokens: 2049 })
    expect(transform(8192).inferenceConfig).toEqual({ maxTokens: 3072 })
    expect(anthropicToBedrockConverse(body, { budgetSource: 'default' }).inferenceConfig?.maxTokens).toBe(6144)
    const nova = { ...body, model: 'amazon.nova-2-lite-v1:0', output_config: { effort: 'high' } }
    expect(anthropicToBedrockConverse(nova).inferenceConfig?.maxTokens).toBeUndefined()
    expect(() => anthropicToBedrockConverse(nova, { requestCompatibility: { outputTokenLimit: 16384 } })).toThrow(RequestCompatibilityError)
  })

  test('preserves tool specifications, signed reasoning, nested media and structured output independently', () => {
    const schema = { type: 'object', properties: { valid: { type: 'boolean' } }, additionalProperties: false }
    const format = { type: 'json_schema', schema, name: 'result', description: '  ' }
    const body: AnthropicRequest = {
      ...request,
      system: 'x-anthropic-billing-header: ignored\n\ncheck inputs',
      tools: [{ name: 'Check', input_schema: schema }],
      tool_choice: { type: 'tool', name: 'Check', disable_parallel_tool_use: true },
      output_config: { format, effort: 'high' },
      messages: [
        ...request.messages,
        { role: 'assistant', content: [
          { type: 'thinking', thinking: 'signed  ', signature: 'sig' },
          { type: 'redacted_thinking', data: encodeGeminiThoughtSignature('foreign') },
          { type: 'tool_use', name: 'Check', id: 'abc', input: { valid: true } },
        ] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'abc', is_error: true, content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AA==' } },
        ] }] },
      ],
    }
    const out = anthropicToBedrockConverse(body)
    expect(out.system).toEqual([{ text: 'check inputs' }])
    expect(out.toolConfig?.tools[0]?.toolSpec.inputSchema.json).toEqual(schema)
    expect(out.additionalModelRequestFields).toEqual({ tool_choice: body.tool_choice, output_config: { effort: 'high' } })
    expect(out.outputConfig?.textFormat.structure.jsonSchema).toEqual({ name: 'result', schema: JSON.stringify(schema) })
    expect(anthropicToBedrockConverse({ ...request, output_format: format }).outputConfig).toEqual(out.outputConfig)
    expect(out.messages[1]?.content).toEqual([
      { reasoningContent: { reasoningText: { text: 'signed  ', signature: 'sig' } } },
      { toolUse: { toolUseId: 'abc', name: 'Check', input: { valid: true } } },
    ])
    expect(out.messages[2]?.content).toEqual([{ toolResult: {
      toolUseId: 'abc', status: 'error', content: [{ image: { format: 'jpeg', source: { bytes: 'AA==' } } }],
    } }])
    const lifted = anthropicToBedrockConverse(body, { supportsNestedToolResultMedia: false })
    expect(lifted.messages[2]?.content.at(-1)).toEqual({ image: { format: 'jpeg', source: { bytes: 'AA==' } } })
  })

  test('keeps Mistral IDs aligned, retains empty results and handles removed tools in history', () => {
    const history: AnthropicRequest = {
      ...request, model: 'mistral.mistral-large-2407-v1:0',
      tools: [{ name: 'List', input_schema: { type: 'object' } }],
      messages: [
        ...request.messages,
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-x', name: 'List', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-x', content: '' }] },
        { role: 'assistant', content: ' \n' },
      ],
    }
    const messages = anthropicToBedrockConverse(history).messages
    expect(messages).toHaveLength(3)
    const call = messages[1]?.content[0]?.toolUse as { toolUseId: string }
    expect(call.toolUseId).toMatch(/^[A-Za-z0-9]{9}$/)
    expect(messages[2]?.content).toEqual([{ toolResult: { toolUseId: call.toolUseId, content: [{ text: '(empty)' }] } }])
    const textOnly = anthropicToBedrockConverse({ ...history, tools: [] })
    expect(textOnly.toolConfig).toBeUndefined()
    expect(textOnly.messages[1]?.content[0]?.text).toContain('List')
    expect(textOnly.messages[2]?.content[0]?.text).toContain('tool-x')
  })

  test('maps normal, constrained and interrupted completions, rejecting malformed output', () => {
    const reply = (stopReason: string, content: unknown[] = [{ text: 'ok' }]) => bedrockConverseResponseToAnthropic({
      output: { message: { content } }, stopReason, additionalModelResponseFields: { delta: { stop_sequence: 'END' } },
    }, request.model)
    for (const [reason, expected] of [
      ['end_turn', 'end_turn'], ['length', 'max_tokens'], ['max_tokens', 'max_tokens'],
      ['model_context_window_exceeded', 'model_context_window_exceeded'],
      ['guardrail_intervened', 'refusal'], ['content_filtered', 'refusal'],
    ]) expect(reply(reason!).stop_reason).toBe(expected)
    expect(reply('stop_sequence')).toMatchObject({ stop_reason: 'stop_sequence', stop_sequence: 'END' })
    expect(reply('end_turn', [{ toolUse: { toolUseId: 'id', name: 'Read', input: {} } }]).stop_reason).toBe('tool_use')
    for (const invalid of ['malformed_tool_use', 'malformed_model_output', 'tool_use']) {
      expect(() => reply(invalid)).toThrow()
    }
    expect(reply('max_tokens', [{ toolUse: { toolUseId: 'id', name: 'Read', input: {} } }]).content).toEqual([])
    expect(reply('max_tokens', [{ toolUse: { toolUseId: 'id', name: 'Read', input: '{"path":' } }]))
      .toMatchObject({ content: [], stop_reason: 'max_tokens' })
    expect(() => reply('tool_use', [{ toolUse: { toolUseId: 'id', name: 'Read', input: '{"path":' } }])).toThrow()
  })
})
