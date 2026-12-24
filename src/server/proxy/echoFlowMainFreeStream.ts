/**
 * Pre-first-token gating for the main-station free tier.
 *
 * The relay may fail a turn before it produces anything, and that failure is
 * safe to replay. It may also fail after tokens have already reached the
 * caller, and replaying that would duplicate output. This module holds the
 * converted stream back until it can tell the two apart: it buffers the
 * opening frames, releases them the moment visible output appears, and turns a
 * failure that arrives first into a retryable classification instead.
 */

import {
  classifyEchoFlowMainFreeFailure,
  type EchoFlowMainFreeFailure,
} from './echoFlowMainFreeRetry.js'

const EMPTY_RESPONSE_PATTERN = /returned no content|no message choice|invalid response|completed response with no content/i

export type EchoFlowMainFreeStreamPeek =
  | { outcome: 'output'; body: ReadableStream<Uint8Array> }
  | { outcome: 'failure'; failure: EchoFlowMainFreeFailure }

type Frame = { event: string; data: string }

function parseFrames(text: string): { frames: Frame[]; rest: string } {
  const frames: Frame[] = []
  let rest = text
  for (;;) {
    const boundary = rest.search(/\r?\n\r?\n/)
    if (boundary < 0) break
    const match = /^\r?\n\r?\n/.exec(rest.slice(boundary))
    const block = rest.slice(0, boundary)
    rest = rest.slice(boundary + (match?.[0].length ?? 2))
    let event = ''
    const data: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    if (data.length) frames.push({ event, data: data.join('\n') })
  }
  return { frames, rest }
}

/**
 * Whether one converted frame put output in front of the caller.
 *
 * Text, reasoning and tool-argument deltas all count, and so does a tool block
 * opening: the caller has seen a tool call it would otherwise receive twice.
 */
function frameStartedOutput(frame: Frame): boolean {
  if (frame.data.trim() === '[DONE]') return false
  let payload: unknown
  try {
    payload = JSON.parse(frame.data)
  } catch {
    return false
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  const record = payload as Record<string, unknown>
  if (record.type === 'content_block_start') {
    const block = record.content_block as Record<string, unknown> | undefined
    return block?.type === 'tool_use'
  }
  if (record.type !== 'content_block_delta') return false
  const delta = record.delta as Record<string, unknown> | undefined
  if (!delta) return false
  if (typeof delta.text === 'string') return delta.text.trim() !== ''
  if (typeof delta.thinking === 'string') return delta.thinking.trim() !== ''
  if (typeof delta.partial_json === 'string') return delta.partial_json !== ''
  if (typeof delta.signature === 'string') return delta.signature !== ''
  return false
}

function frameFailure(frame: Frame): EchoFlowMainFreeFailure | null {
  if (frame.event !== 'error' && !frame.data.includes('"type":"error"')) return null
  let message = frame.data
  try {
    const payload = JSON.parse(frame.data) as Record<string, unknown>
    const error = payload.error as Record<string, unknown> | undefined
    if (typeof error?.message === 'string' && error.message) message = error.message
  } catch {
    // An unparsable error frame keeps its raw text for classification.
  }
  const code = EMPTY_RESPONSE_PATTERN.test(message)
    ? 'EMPTY_RESPONSE'
    : classifyEchoFlowMainFreeFailure(message)
  return { code, message: message.slice(0, 500) }
}

/**
 * Hold a converted Anthropic stream until its first visible output.
 *
 * On success the returned body replays every buffered chunk and then continues
 * from the same reader, so the caller sees an unbroken stream. On failure
 * nothing has been emitted and the attempt can be replayed.
 */
export async function peekEchoFlowMainFreeStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): Promise<EchoFlowMainFreeStreamPeek> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const buffered: Uint8Array[] = []
  let pending = ''

  const release = (): ReadableStream<Uint8Array> => new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of buffered) controller.enqueue(chunk)
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) {
          controller.close()
          return
        }
        controller.enqueue(value)
      } catch (error) {
        controller.error(error)
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => {})
    },
  })

  for (;;) {
    if (signal?.aborted) {
      await reader.cancel('aborted').catch(() => {})
      return { outcome: 'failure', failure: { code: 'ABORTED' } }
    }
    let done: boolean
    let value: Uint8Array | undefined
    try {
      ;({ done, value } = await reader.read())
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        outcome: 'failure',
        failure: {
          code: message.includes('idle timeout') ? 'TIMEOUT' : classifyEchoFlowMainFreeFailure(message),
          message: message.slice(0, 500),
        },
      }
    }
    if (value) {
      buffered.push(value)
      pending += decoder.decode(value, { stream: true })
    }
    if (done) pending += decoder.decode()
    const { frames, rest } = parseFrames(pending)
    pending = rest
    for (const frame of frames) {
      const failure = frameFailure(frame)
      if (failure) {
        await reader.cancel('upstream error frame').catch(() => {})
        return { outcome: 'failure', failure }
      }
      if (frameStartedOutput(frame)) return { outcome: 'output', body: release() }
    }
    if (done) {
      await reader.cancel('stream ended without output').catch(() => {})
      return {
        outcome: 'failure',
        failure: { code: 'EMPTY_RESPONSE', message: 'the free tier stream ended before producing any output' },
      }
    }
  }
}
