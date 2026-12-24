import { EventStreamCodec } from '@smithy/eventstream-codec'
import { fromUtf8, toUtf8 } from '@smithy/util-utf8'
import type { AnthropicContentBlock, AnthropicResponse } from '../transform/types.js'

type Fields = Record<string, unknown>
const codec = new EventStreamCodec(toUtf8, fromUtf8)
const encoder = new TextEncoder()

function object(value: unknown): Fields | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Fields
}

function tokens(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

function usage(raw: unknown): AnthropicResponse['usage'] {
  const data = object(raw)
  // Converse counts cache reads and writes separately from uncached input.
  const read = tokens(data?.cacheReadInputTokens)
  const write = tokens(data?.cacheWriteInputTokens)
  return {
    input_tokens: tokens(data?.inputTokens),
    output_tokens: tokens(data?.outputTokens),
    ...(read > 0 && { cache_read_input_tokens: read }),
    ...(write > 0 && { cache_creation_input_tokens: write }),
  }
}

function terminal(data: Fields, hasTool: boolean) {
  const reason = data.stopReason
  const extra = object(data.additionalModelResponseFields)
  const sequence = object(extra?.delta)?.stop_sequence ?? extra?.stop_sequence
  switch (reason) {
    case 'stop_sequence':
      return { stop_reason: reason, stop_sequence: typeof sequence === 'string' ? sequence : null }
    case 'content_filtered':
    case 'guardrail_intervened':
    case 'content-filter':
      return { stop_reason: 'refusal', stop_sequence: null }
    case 'tool-calls':
    case 'tool_use':
      if (!hasTool) throw new Error('Bedrock reported tool_use without a tool call')
      return { stop_reason: 'tool_use', stop_sequence: null }
    case 'end_turn':
    case 'stop':
      return { stop_reason: hasTool ? 'tool_use' : 'end_turn', stop_sequence: null }
    case 'length':
    case 'max_tokens':
      return { stop_reason: 'max_tokens', stop_sequence: null }
    case 'model_context_window_exceeded':
      return { stop_reason: reason, stop_sequence: null }
    default:
      throw new Error('Invalid Bedrock stop reason: ' + String(reason ?? 'missing'))
  }
}

function message(model: string, requestId?: string | null): AnthropicResponse {
  return {
    id: 'msg_' + (requestId || crypto.randomUUID()), type: 'message', model, role: 'assistant',
    content: [], usage: usage(undefined), stop_reason: null, stop_sequence: null,
  }
}

function toolBlock(tool: Fields): Extract<AnthropicContentBlock, { type: 'tool_use' }> {
  if (typeof tool.toolUseId !== 'string' || !tool.toolUseId || typeof tool.name !== 'string' || !tool.name) {
    throw new Error('Bedrock tool call is missing its name or ID')
  }
  return { type: 'tool_use', id: tool.toolUseId, name: tool.name, input: {} }
}

export function bedrockConverseResponseToAnthropic(raw: unknown, model: string, requestId?: string | null): AnthropicResponse {
  const data = object(raw)
  const blocks = object(object(data?.output)?.message)?.content
  if (!data || !Array.isArray(blocks)) throw new Error('Bedrock response is missing output.message.content')
  const stop = terminal(data, blocks.some(item => object(object(item)?.toolUse)))
  const result = message(model, requestId)
  for (const item of blocks) {
    const block = object(item)
    const tool = object(block?.toolUse)
    const reasoning = object(block?.reasoningContent)
    const thought = object(reasoning?.reasoningText)
    if (tool) {
      if (stop.stop_reason !== 'tool_use') continue
      const input = object(tool.input)
      if (!input) throw new Error('Invalid Bedrock tool input')
      result.content.push({ ...toolBlock(tool), input })
    } else if (typeof block?.text === 'string') {
      result.content.push({ type: 'text', text: block.text })
    } else if (typeof thought?.text === 'string') {
      result.content.push({
        type: 'thinking', thinking: thought.text,
        ...(typeof thought.signature === 'string' && { signature: thought.signature }),
      })
    } else if (typeof reasoning?.redactedContent === 'string') {
      result.content.push({ type: 'redacted_thinking', data: reasoning.redactedContent })
    }
  }
  return { ...result, ...stop, usage: usage(data.usage) }
}

// An HTTP chunk may end inside the length prefix, or contain several full events.
// Allocate once per frame and let Smithy verify both checksums before parsing JSON.
async function* frames(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const prefix = new Uint8Array(4)
  let frame: Uint8Array = prefix
  let offset = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    let cursor = 0
    while (cursor < value.length) {
      const size = Math.min(frame.length - offset, value.length - cursor)
      frame.set(value.subarray(cursor, cursor + size), offset)
      cursor += size
      offset += size
      if (offset < frame.length) continue
      if (frame === prefix) {
        const length = new DataView(prefix.buffer).getUint32(0)
        if (length < 16 || length > 16 * 1024 * 1024 + 128 * 1024 + 16) {
          throw new Error('Invalid Bedrock EventStream frame length')
        }
        frame = new Uint8Array(length)
        frame.set(prefix)
      } else {
        yield codec.decode(frame)
        frame = prefix
        offset = 0
      }
    }
  }
  if (offset) throw new Error('Truncated Bedrock EventStream frame')
}

class BedrockStreamError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
  }
}

function exceptionType(code: string): string {
  if (/throttl|quota/i.test(code)) return 'rate_limit_error'
  if (/accessdenied/i.test(code)) return 'permission_error'
  if (/unauthorized|unrecognizedclient/i.test(code)) return 'authentication_error'
  if (/validation/i.test(code)) return 'invalid_request_error'
  return 'api_error'
}

type ActiveBlock = { index: number; kind: AnthropicContentBlock['type']; pending: string }

export function bedrockConverseStreamToAnthropic(
  upstream: ReadableStream<Uint8Array>,
  model: string,
  requestId?: string | null,
  redact: (message: string) => string = message => message,
): ReadableStream<Uint8Array> {
  const reader = upstream.getReader()
  let cancelled = false
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let started = false
      let stop: ReturnType<typeof terminal> | undefined
      let counts = usage(undefined)
      let active: ActiveBlock | undefined
      let hasTool = false
      let invalidToolInput = false
      // Tool execution may start at content_block_stop. Hold calls and subsequent
      // blocks in order until messageStop and any trailing exceptions are known.
      const deferred: Array<{ type: string; index: number; fields: Fields; tool: boolean }> = []
      const emit = (type: string, fields: Fields = {}) => {
        controller.enqueue(encoder.encode('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n'))
      }
      const emitBlock = (type: string, index: number, fields: Fields = {}) => {
        if (hasTool) deferred.push({ type, index, fields, tool: active?.kind === 'tool_use' })
        else emit(type, { index, ...fields })
      }
      const startBlock = (index: number, block: AnthropicContentBlock) => {
        if (active) throw new Error('Overlapping Bedrock content blocks')
        active = { index, kind: block.type, pending: '' }
        if (block.type === 'tool_use') hasTool = true
        if (block.type !== 'redacted_thinking') emitBlock('content_block_start', index, { content_block: block })
      }
      const delta = (index: number, fields: Fields) => emitBlock('content_block_delta', index, { delta: fields })
      try {
        for await (const { headers, body } of frames(reader)) {
          if (cancelled) return
          const kind = headers[':message-type']?.value
          const event = String(headers[':event-type']?.value ?? '')
          if (kind === 'error') {
            throw new BedrockStreamError(String(headers[':error-message']?.value ?? 'Bedrock stream error'), String(headers[':error-code']?.value))
          }
          let payload: Fields | undefined
          try {
            payload = object(JSON.parse(toUtf8(body)))
          } catch {
            throw new Error('Malformed Bedrock EventStream JSON')
          }
          if (!payload) throw new Error('Invalid Bedrock EventStream payload')
          if (kind === 'exception' || event.endsWith('Exception')) {
            const code = String(headers[':exception-type']?.value ?? event)
            throw new BedrockStreamError(String(payload.message ?? code), code)
          }
          if (event === 'metadata') {
            counts = usage(payload.usage)
            continue
          }
          if (stop) throw new Error('Unexpected Bedrock event after messageStop')
          if (event === 'messageStart') {
            if (started) throw new Error('Duplicate Bedrock messageStart')
            started = true
            emit('message_start', { message: message(model, requestId) })
            continue
          }
          if (!started) throw new Error('Missing Bedrock messageStart')
          if (event === 'messageStop') {
            if (active) throw new Error('Incomplete Bedrock content block')
            stop = terminal(payload, hasTool)
            continue
          }
          const index = payload.contentBlockIndex
          if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || (active && active.index !== index)) {
            throw new Error('Invalid Bedrock content block index')
          }
          if (event === 'contentBlockStart') {
            const tool = object(object(payload.start)?.toolUse)
            if (!tool) throw new Error('Unsupported Bedrock content block')
            startBlock(index, toolBlock(tool))
          } else if (event === 'contentBlockDelta') {
            const part = object(payload.delta)
            const reasoning = object(part?.reasoningContent)
            const input = object(part?.toolUse)?.input
            if (typeof part?.text === 'string') {
              if (!active) startBlock(index, { type: 'text', text: '' })
              if (active?.kind !== 'text') throw new Error('Invalid Bedrock text delta')
              delta(index, { type: 'text_delta', text: part.text })
            } else if (typeof input === 'string' && active?.kind === 'tool_use') {
              active.pending += input
              delta(index, { type: 'input_json_delta', partial_json: input })
            } else if (typeof reasoning?.redactedContent === 'string') {
              if (!active) startBlock(index, { type: 'redacted_thinking', data: '' })
              if (active?.kind !== 'redacted_thinking') throw new Error('Invalid Bedrock redacted delta')
              active.pending += reasoning.redactedContent
            } else if (reasoning) {
              if (!active) startBlock(index, { type: 'thinking', thinking: '' })
              if (active?.kind !== 'thinking') throw new Error('Invalid Bedrock reasoning delta')
              if (typeof reasoning.text === 'string') delta(index, { type: 'thinking_delta', thinking: reasoning.text })
              if (typeof reasoning.signature === 'string') delta(index, { type: 'signature_delta', signature: reasoning.signature })
            } else {
              throw new Error('Unsupported Bedrock content delta')
            }
          } else if (event === 'contentBlockStop' && active) {
            if (active.kind === 'redacted_thinking') {
              emitBlock('content_block_start', index, { content_block: { type: 'redacted_thinking', data: active.pending } })
            } else if (active.kind === 'tool_use' && active.pending) {
              try {
                if (!object(JSON.parse(active.pending))) invalidToolInput = true
              } catch {
                invalidToolInput = true
              }
            }
            emitBlock('content_block_stop', index)
            active = undefined
          } else {
            throw new Error('Unexpected Bedrock event: ' + event)
          }
        }
        if (cancelled) return
        if (!stop) throw new Error('Bedrock stream ended without messageStop')
        if (stop.stop_reason === 'tool_use' && invalidToolInput) throw new Error('Invalid Bedrock tool input')
        let skipped = 0
        for (const event of deferred) {
          if (event.tool && stop.stop_reason !== 'tool_use') {
            if (event.type === 'content_block_start') skipped++
            continue
          }
          emit(event.type, { index: event.index - skipped, ...event.fields })
        }
        // Bedrock sends usage metadata after messageStop. A later error still wins.
        emit('message_delta', { delta: stop, usage: counts })
        emit('message_stop')
        controller.close()
      } catch (error) {
        if (cancelled) return
        emit('error', { error: {
          type: error instanceof BedrockStreamError ? exceptionType(error.code) : 'stream_error',
          message: redact(error instanceof Error ? error.message : String(error)),
        } })
        controller.close()
      } finally {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    },
    cancel(reason) {
      cancelled = true
      return reader.cancel(reason)
    },
  })
}
