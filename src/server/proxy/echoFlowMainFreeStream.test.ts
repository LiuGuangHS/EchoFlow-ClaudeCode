import { describe, expect, test } from 'bun:test'
import { peekEchoFlowMainFreeStream } from './echoFlowMainFreeStream.js'

const encoder = new TextEncoder()

function sseStream(chunks: string[], options: { failWith?: Error } = {}): ReadableStream<Uint8Array> {
  let index = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]!))
        index += 1
        return
      }
      if (options.failWith) controller.error(options.failWith)
      else controller.close()
    },
  })
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of stream) text += decoder.decode(chunk, { stream: true })
  return text + decoder.decode()
}

const MESSAGE_START = 'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1"}}\n\n'

describe('main free-tier stream gating', () => {
  test('releases the buffered opening frames and the rest of the stream', async () => {
    const peeked = await peekEchoFlowMainFreeStream(sseStream([
      MESSAGE_START,
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]))
    expect(peeked.outcome).toBe('output')
    if (peeked.outcome !== 'output') return
    const text = await readAll(peeked.body)
    expect(text).toContain('message_start')
    expect(text).toContain('hello')
    expect(text).toContain('message_stop')
  })

  test('reports an error frame before any output as retryable', async () => {
    const peeked = await peekEchoFlowMainFreeStream(sseStream([
      MESSAGE_START,
      'event: error\ndata: {"type":"error","error":{"type":"api_error","message":"temporarily unavailable"}}\n\n',
    ]))
    expect(peeked.outcome).toBe('failure')
    if (peeked.outcome !== 'failure') return
    expect(peeked.failure.code).toBe('SERVER')
  })

  test('reports a stream that ends without output as an empty response', async () => {
    const peeked = await peekEchoFlowMainFreeStream(sseStream([MESSAGE_START]))
    expect(peeked.outcome).toBe('failure')
    if (peeked.outcome !== 'failure') return
    expect(peeked.failure.code).toBe('EMPTY_RESPONSE')
  })

  test('reports a transport failure before output', async () => {
    const peeked = await peekEchoFlowMainFreeStream(
      sseStream([MESSAGE_START], { failWith: new Error('fetch failed') }),
    )
    expect(peeked.outcome).toBe('failure')
    if (peeked.outcome !== 'failure') return
    expect(peeked.failure.code).toBe('TRANSPORT')
  })

  test('reports a stalled stream as a timeout', async () => {
    const peeked = await peekEchoFlowMainFreeStream(
      sseStream([MESSAGE_START], { failWith: new Error('Upstream stream idle timeout after 90000ms') }),
    )
    expect(peeked.outcome).toBe('failure')
    if (peeked.outcome !== 'failure') return
    expect(peeked.failure.code).toBe('TIMEOUT')
  })

  test('treats a tool block opening as output that must not be replayed', async () => {
    const peeked = await peekEchoFlowMainFreeStream(sseStream([
      MESSAGE_START,
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t1","name":"Read","input":{}}}\n\n',
    ]))
    expect(peeked.outcome).toBe('output')
  })

  test('does not release whitespace-only text as output', async () => {
    const peeked = await peekEchoFlowMainFreeStream(sseStream([
      MESSAGE_START,
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" "}}\n\n',
    ]))
    expect(peeked.outcome).toBe('failure')
  })

  test('reports caller cancellation without releasing anything', async () => {
    const controller = new AbortController()
    controller.abort()
    const peeked = await peekEchoFlowMainFreeStream(sseStream([MESSAGE_START]), controller.signal)
    expect(peeked).toEqual({ outcome: 'failure', failure: { code: 'ABORTED' } })
  })
})
