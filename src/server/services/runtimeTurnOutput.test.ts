import { expect, test } from 'bun:test'
import type { RuntimeSession } from '../runtime/contract.js'
import type { SessionService } from './sessionService.js'
import { RUNTIME_TEXT_CHECKPOINT_CHARS, runtimeTurnOutput } from './runtimeTurnOutput.js'

function fixture() {
  const calls: Array<{ blocks?: unknown[]; compactBoundary?: unknown }> = []
  let writeIndex = 0
  const failOnWrite = new Set<number>()
  const sessions = {
    appendRuntimeMessage: async (_id: string, _owner: unknown, message: { blocks?: unknown[] }) => {
      const index = writeIndex++
      if (failOnWrite.has(index)) throw new Error('injected disk failure')
      calls.push(structuredClone(message))
    },
  } as unknown as SessionService
  const owner = { snapshot: {}, nativeSessionId: 'native' } as unknown as RuntimeSession
  const frames: unknown[] = []
  const event = (text: string) => ({ kind: 'assistant.delta', text } as never)
  return { calls, failOnWrite, frames, sessions, owner, event }
}

test('checkpoints oversized text segments without duplicating earlier output', async () => {
  const f = fixture()
  const output = runtimeTurnOutput(f.sessions, 's1', f.owner, frame => f.frames.push(frame), () => true)
  output.consume(f.event('a'.repeat(RUNTIME_TEXT_CHECKPOINT_CHARS)))
  await output.drain()
  expect(f.calls).toHaveLength(1)
  expect(JSON.stringify(f.calls[0]).length).toBeGreaterThan(RUNTIME_TEXT_CHECKPOINT_CHARS)
  const tail = output.consume(f.event('tail'))
  expect(tail).toBeUndefined()
  await output.finish(false)
  expect(f.calls).toHaveLength(2)
  const allText = f.calls.flatMap(call => call.blocks as Array<{ text?: string }>).map(block => block.text ?? '').join('')
  expect(allText).toBe('a'.repeat(RUNTIME_TEXT_CHECKPOINT_CHARS) + 'tail')
})

test('never replays a partially failed batch, but persists later blocks after a transient failure', async () => {
  const f = fixture()
  f.failOnWrite.add(0)
  const output = runtimeTurnOutput(f.sessions, 's1', f.owner, () => {}, () => true)
  output.consume(f.event('lost segment '))
  output.consume({ kind: 'tool.started', toolCallId: 't1', name: 'Bash', input: {}, native: {} } as never)
  await output.drain()
  output.consume(f.event('surviving tail'))
  const result = await output.finish(false, { schemaVersion: 2, messageId: 'm1' } as never)
  expect(f.calls).toHaveLength(1)
  const written = JSON.stringify(f.calls[0])
  expect(written).toContain('surviving tail')
  expect(written).not.toContain('lost segment')
  expect(result.saved).toBe(false)
  expect(result.completed).toBe(false)
  expect(result.reply).toBe('lost segment surviving tail')
})

test('stops writing once the turn is no longer current', async () => {
  const f = fixture()
  let active = true
  const output = runtimeTurnOutput(f.sessions, 's1', f.owner, () => {}, () => active)
  output.consume(f.event('before stop'))
  output.consume({ kind: 'tool.started', toolCallId: 't1', name: 'Bash', input: {}, native: {} } as never)
  await output.drain()
  active = false
  output.consume(f.event(' after stop'))
  await output.finish(false)
  expect(f.calls).toHaveLength(1)
  expect(JSON.stringify(f.calls[0])).not.toContain('after stop')
})

test('persists only a compact boundary and suppresses summary text blocks', async () => {
  const f = fixture()
  const output = runtimeTurnOutput(f.sessions, 's1', f.owner, frame => f.frames.push(frame), () => true)
  output.consume({ kind: 'compact.status', status: 'compacting' } as never)
  output.consume(f.event('summary text that must not be persisted'))
  output.consume({ kind: 'compact.boundary', preTokens: 50_000, contextUsed: 4200, contextSize: 200_000, native: {} } as never)
  output.consume({ kind: 'turn.completed', reason: 'end_turn', native: {} } as never)
  const result = await output.finish(false)
  expect(result).toMatchObject({ completed: true, saved: true, compacted: true, reply: '' })
  expect(f.calls).toHaveLength(1)
  expect(f.calls[0]).toMatchObject({ blocks: [], compactBoundary: { preTokens: 50_000, contextUsed: 4200, contextSize: 200_000 } })
  expect(f.frames).toContainEqual({ type: 'status', state: 'compacting', verb: 'Compacting conversation' })
  expect(f.frames).toContainEqual(expect.objectContaining({ type: 'system_notification', subtype: 'compact_boundary' }))
})

test('clears compacting status and writes nothing on failed or cancelled compaction', async () => {
  for (const cancelled of [false, true]) {
    const f = fixture()
    const output = runtimeTurnOutput(f.sessions, 's1', f.owner, frame => f.frames.push(frame), () => true)
    output.consume({ kind: 'compact.status', status: 'compacting' } as never)
    output.consume({ kind: 'turn.completed', reason: cancelled ? 'cancelled' : 'error', native: {} } as never)
    const result = await output.finish(cancelled)
    expect(result).toMatchObject({ completed: false, compacted: false })
    expect(f.calls).toHaveLength(0)
    expect(f.frames.filter(frame => (frame as { state?: string }).state === 'idle').length).toBeGreaterThan(0)
  }
})
