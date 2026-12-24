import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RuntimeBusyError, type RuntimeEvent, type RuntimeInstallation } from '../contract.js'
import { createAntigravityDriver } from '../dshDriver.js'

const fixture = join(import.meta.dir, '..', '__fixtures__', 'fixtureAcpAgent.ts')
const installation: RuntimeInstallation = {
  engineId: 'antigravity', driverId: 'antigravity-acp', installationId: 'agy-local',
  executablePath: fixture, version: null, distribution: 'custom', location: { kind: 'local' },
}
const command = () => [process.execPath, fixture, 'acp', '--stdio']

const sandboxes: string[] = []
afterEach(() => {
  for (const dir of sandboxes.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function open() {
  const cwd = mkdtempSync(join(tmpdir(), 'agy-compact-'))
  sandboxes.push(cwd)
  const driver = createAntigravityDriver({ resolveCommand: () => command() })
  const connection = await driver.start({ installation, runId: 'run-1', cwd, env: {} })
  const session = await connection.openSession({ sessionId: 'session-1', cwd })
  return { connection, session }
}

async function collect(stream: AsyncIterable<RuntimeEvent>, onEvent?: (event: RuntimeEvent) => Promise<void>) {
  const events: RuntimeEvent[] = []
  for await (const event of stream) {
    events.push(event)
    await onEvent?.(event)
  }
  return events
}

describe('AGY /compact', () => {
  test('a successful compact reports compacting, then a reloadable boundary with the compacted estimate', async () => {
    const { connection, session } = await open()
    try {
      const events = await collect(session.send({ text: '/compact' }))
      const compacting = events.findIndex(event => event.kind === 'compact.status' && event.status === 'compacting')
      const boundary = events.findIndex(event => event.kind === 'compact.boundary')
      expect(compacting).toBeGreaterThanOrEqual(0)
      expect(boundary).toBeGreaterThan(compacting)
      expect(events[compacting]).toMatchObject({ kind: 'compact.status', status: 'compacting' })
      // No raw `/compact` is ever replayed as a user entry by the driver.
      expect(events.some(event => event.kind === 'input.steered')).toBe(false)
      const frame = events[boundary] as Extract<RuntimeEvent, { kind: 'compact.boundary' }>
      expect(frame.native).toEqual({
        type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted',
        compact_metadata: { trigger: 'manual' },
      })
      expect(frame.contextUsed).toBe(4200)
      expect(frame.contextSize).toBe(200_000)
      expect(events.filter(event => event.kind === 'compact.status' && event.status === null)).toHaveLength(0)
      // The snapshot's context estimate follows the compacted window.
      expect(session.snapshot.contextUsed).toBe(4200)
      expect(events.at(-1)).toMatchObject({ kind: 'session.state', state: 'idle' })
    } finally {
      await connection.close()
    }
  })

  test('a failed compact clears the compacting state and writes no boundary', async () => {
    const { connection, session } = await open()
    try {
      const events = await collect(session.send({ text: '/compact fail' }))
      expect(events).toContainEqual(expect.objectContaining({ kind: 'compact.status', status: null }))
      expect(events.some(event => event.kind === 'compact.boundary')).toBe(false)
      expect(events.at(-2)).toMatchObject({ kind: 'turn.completed', reason: 'error' })
      expect(events.at(-1)).toMatchObject({ kind: 'session.state', state: 'idle' })
    } finally {
      await connection.close()
    }
  })

  test('a CHECKPOINT usage_update is the pre-compact window: the boundary keeps it as preTokens and the snapshot drops to the post-compact estimate', async () => {
    const { connection, session } = await open()
    try {
      await collect(session.send({ text: 'first-turn' }))
      // first-turn's prompt (26,000) minus the user text ("first-turn" = 10 chars -> 3 tokens) is the fixed part.
      await collect(session.send({ text: 'grow-context' }))
      expect(session.snapshot.contextUsed).toBe(508_514)

      const events = await collect(session.send({ text: '/compact checkpoint' }))
      const frame = events.find(event => event.kind === 'compact.boundary') as Extract<RuntimeEvent, { kind: 'compact.boundary' }>
      expect(frame).toBeDefined()
      // The pre-compact reading from the turn before, not the 512,967 summary request.
      expect(frame.preTokens).toBe(508_514)
      expect(frame.contextSize).toBe(1_048_576)
      // Fixed part (25,997) + response output (3,543 - 65 thought) = 29,475; the stale 512,967 must not survive.
      expect(frame.contextUsed).toBe(29_475)
      expect(frame.native).toEqual({
        type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted',
        compact_metadata: { trigger: 'manual', pre_tokens: 508_514 },
      })
      expect(session.snapshot.contextUsed).toBe(29_475)
    } finally {
      await connection.close()
    }
  })

  test('a compact with no usage_update sizes the new window from the streamed summary', async () => {
    const { connection, session } = await open()
    try {
      await collect(session.send({ text: 'first-turn' }))
      await collect(session.send({ text: 'grow-context' }))
      const events = await collect(session.send({ text: '/compact silent' }))
      const frame = events.find(event => event.kind === 'compact.boundary') as Extract<RuntimeEvent, { kind: 'compact.boundary' }>
      // No usage_update this turn; the 508,514 from before is stale and the
      // summary ("Summary written", 15 chars -> 4 tokens) sizes the new window.
      expect(frame.preTokens).toBe(508_514)
      expect(frame.contextUsed).toBe(26_001)
      expect(session.snapshot.contextUsed).toBe(26_001)
    } finally {
      await connection.close()
    }
  })

  test('/compact keep going keeps the authoritative post-compact usage_update over the stale CHECKPOINT one', async () => {
    const { connection, session } = await open()
    try {
      await collect(session.send({ text: 'first-turn' }))
      await collect(session.send({ text: 'grow-context' }))
      const events = await collect(session.send({ text: '/compact followup' }))
      const frame = events.find(event => event.kind === 'compact.boundary') as Extract<RuntimeEvent, { kind: 'compact.boundary' }>
      expect(frame.preTokens).toBe(508_514)
      expect(frame.contextUsed).toBe(33_299)
      expect(session.snapshot.contextUsed).toBe(33_299)
    } finally {
      await connection.close()
    }
  })

  test('an authoritative post-compact usage_update wins over a stale summarization total in the prompt usage', async () => {
    const { connection, session } = await open()
    try {
      await collect(session.send({ text: 'first-turn' }))
      await collect(session.send({ text: 'grow-context' }))
      const events = await collect(session.send({ text: '/compact authoritative' }))
      const frame = events.find(event => event.kind === 'compact.boundary') as Extract<RuntimeEvent, { kind: 'compact.boundary' }>
      expect(frame.preTokens).toBe(508_514)
      expect(frame.contextUsed).toBe(30_500)
      expect(session.snapshot.contextUsed).toBe(30_500)
    } finally {
      await connection.close()
    }
  })

  test('/compact during an active turn is refused without cancelling that turn', async () => {
    const { connection, session } = await open()
    try {
      let refused = false
      const events = await collect(session.send({ text: 'timing-script' }), async event => {
        if (event.kind !== 'approval.requested') return
        // Hold the permission open so the turn stays busy, then attempt the compact.
        expect(() => session.send({ text: '/compact' })).toThrow(RuntimeBusyError)
        refused = true
        await session.respondApproval(event.request.requestId, 'allow')
      })
      expect(refused).toBe(true)
      // The original turn ran to completion untouched.
      expect(events.at(-2)).toMatchObject({ kind: 'turn.completed', reason: 'end_turn' })
      expect(events.some(event => event.kind === 'compact.status' || event.kind === 'compact.boundary')).toBe(false)
    } finally {
      await connection.close()
    }
  })
})

describe('AGY request-level timing', () => {
  test('api and decode time exclude the tool run and the permission wait', async () => {
    const { connection, session } = await open()
    try {
      const events = await collect(session.send({ text: 'timing-script' }), async event => {
        if (event.kind !== 'approval.requested') return
        // Hold the permission open longer than the tool run so a leak would show.
        await new Promise(resolve => setTimeout(resolve, 80))
        await session.respondApproval(event.request.requestId, 'allow')
      })
      const end = events.find(event => event.kind === 'turn.completed') as Extract<RuntimeEvent, { kind: 'turn.completed' }>
      const timing = end.timing!
      expect(timing).toBeDefined()
      // The 60ms tool run and the 80ms permission wait sit between the two model
      // phases. Wall clock covers them; API time must leave both out.
      expect(timing.duration_ms - timing.duration_api_ms).toBeGreaterThanOrEqual(120)
      // The two model phases are ~70ms + ~20ms of real generation.
      expect(timing.duration_api_ms).toBeGreaterThanOrEqual(80)
      // Decode spans the streamed chunks of both phases; prefill stays out of it.
      expect(timing.decode_ms).toBeGreaterThanOrEqual(40)
      expect(timing.decode_ms).toBeLessThan(timing.duration_api_ms)
      // TTFT is measured from the request that produced the first chunk, not
      // from the turn start, so the first tool wait cannot inflate it.
      expect(timing.ttft_ms).toBeLessThan(timing.duration_api_ms)
      expect(timing.ttft_ms).toBeGreaterThanOrEqual(0)
    } finally {
      await connection.close()
    }
  })

  test('a cancelled turn keeps the time the model really spent', async () => {
    const { connection, session } = await open()
    try {
      // The engine streams, then keeps the prompt open until session/cancel.
      const stream = session.send({ text: 'hold-references' })
      const events: RuntimeEvent[] = []
      for await (const event of stream) {
        events.push(event)
        if (event.kind === 'assistant.delta') await session.interrupt()
      }
      const end = events.find(event => event.kind === 'turn.completed') as Extract<RuntimeEvent, { kind: 'turn.completed' }>
      expect(end.reason).toBe('cancelled')
      expect(end.timing).toBeDefined()
      expect(end.timing!.ttft_ms).toBeGreaterThanOrEqual(0)
    } finally {
      await connection.close()
    }
  })

  test('a turn with no model output carries no timing', async () => {
    const { connection, session } = await open()
    try {
      const events = await collect(session.send({ text: 'tool-only' }))
      const end = events.find(event => event.kind === 'turn.completed') as Extract<RuntimeEvent, { kind: 'turn.completed' }>
      expect(end.timing).toBeUndefined()
    } finally {
      await connection.close()
    }
  })
})

describe('AGY tool projection', () => {
  test('list_dir and grep_search become Glob and Grep', async () => {
    const { connection, session } = await open()
    try {
      const events = await collect(session.send({ text: 'projection-script' }))
      const started = events.filter(event => event.kind === 'tool.started') as Extract<RuntimeEvent, { kind: 'tool.started' }>[]
      expect(started.find(event => event.toolCallId === 'ls-1')).toMatchObject({
        name: 'Glob', preview: { name: 'Glob', input: { pattern: '*.ts', path: 'src/' } },
      })
      expect(started.find(event => event.toolCallId === 'grep-1')).toMatchObject({
        name: 'Grep', preview: { name: 'Grep', input: { pattern: 'compact', path: 'src/server' } },
      })
      expect(events.some(event => event.kind === 'diagnostic')).toBe(false)
    } finally {
      await connection.close()
    }
  })

  test('a sparse update_steps diff folds into the earlier TodoWrite card', async () => {
    const { connection, session } = await open()
    try {
      const events = await collect(session.send({ text: 'projection-script' }))
      const steps = events.filter(event => event.kind === 'tool.updated' && event.toolCallId === 'steps-1') as
        Extract<RuntimeEvent, { kind: 'tool.updated' }>[]
      const start = events.find(event => event.kind === 'tool.started' && event.toolCallId === 'steps-1') as Extract<RuntimeEvent, { kind: 'tool.started' }>
      expect(start.preview).toEqual({ name: 'TodoWrite', input: { todos: [
        { content: 'Read files', status: 'completed' },
        { content: 'Edit code', status: 'in_progress', activeForm: 'Edit code' },
        { content: 'Run tests', status: 'pending' },
      ] } })
      const merged = steps[0]!.preview!
      expect(merged.name).toBe('TodoWrite')
      // Three steps survive the one-step diff; only the changed status moves.
      expect(merged.input.todos).toEqual([
        { content: 'Read files', status: 'completed' },
        { content: 'Edit code', status: 'completed' },
        { content: 'Run tests', status: 'pending' },
      ])
      // The completed update without input keeps the merged card.
      expect(steps.at(-1)!.preview!.input.todos).toHaveLength(3)
    } finally {
      await connection.close()
    }
  })

  test('a subagent call is parented to its Agent invocation and keeps its own preview', async () => {
    const { connection, session } = await open()
    try {
      const events = await collect(session.send({ text: 'projection-script' }))
      const started = events.filter(event => event.kind === 'tool.started') as Extract<RuntimeEvent, { kind: 'tool.started' }>[]
      const parent = started.find(event => event.toolCallId === 'delegate-2')!
      const child = started.find(event => event.toolCallId === 'child-2:call_shell')!
      expect(parent.preview).toMatchObject({ name: 'Agent', input: { prompt: 'Check files', subagent_type: 'research' } })
      expect(child.parentToolUseId).toBe(parent.toolUseId)
      expect(child.preview).toMatchObject({ name: 'Bash', input: { command: 'echo ok' } })
      // Ordinary calls have no parent.
      expect(started.find(event => event.toolCallId === 'ls-1')!.parentToolUseId).toBeUndefined()
    } finally {
      await connection.close()
    }
  })
})
