import { expect, test } from 'bun:test'

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAntigravityDriver } from '../dshDriver.js'
import { createRuntimeHost } from '../controlPlane.js'
import type { RuntimeEvent, RuntimeInstallation } from '../contract.js'

const installation: RuntimeInstallation = {
  engineId: 'antigravity', driverId: 'antigravity-acp', installationId: 'agy-local',
  executablePath: join(import.meta.dir, '../__fixtures__/fixtureAcpAgent.ts'),
  version: null, distribution: 'custom', location: { kind: 'local' },
}

function createFixtureHost() {
  const host = createRuntimeHost()
  const driver = createAntigravityDriver({
    resolveCommand: executable => [process.execPath, executable.executablePath, 'acp', '--stdio'],
  })
  host.registerDriver(driver)
  return host
}

test('Antigravity negotiates model and resume, rejects stale ids, and routes one approval per turn', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'agy-acp-'))
  const log = join(cwd, 'calls')
  const host = createFixtureHost()
  const session = { sessionId: 'product', installationId: installation.installationId, cwd }
  const env = { FIXTURE_CALLS_MARKER: log, FIXTURE_AGENT_CAPABILITIES: JSON.stringify({ sessionCapabilities: { resume: {}, close: {} } }) }
  try {
    const first = await host.connect({ installation, cwd, env })
    expect(first.connection.capabilities.session.resume.state).toBe('native')
    await expect(host.openSession({ ...session, model: { provider: 'antigravity', model: 'missing' } })).rejects.toThrow('model')
    const opened = await host.openSession({ ...session, model: { provider: 'antigravity', model: 'large' } })
    expect(opened.nativeSessionId).toBe('agy-2')
    expect(opened.modelId).toBe('large')
    await host.closeIdleConnection(installation.installationId, first.runId)
    expect(host.getSession(session.sessionId)).toBe(opened)
    const frames: RuntimeEvent[] = []
    for await (const frame of host.send('product', { text: 'needs-approval' })) {
      frames.push(frame)
      if (frame.kind === 'approval.requested') await host.respondApproval('product', frame.request.requestId, 'allow')
    }
    expect(frames.filter(frame => frame.kind === 'approval.resolved')).toHaveLength(1)
    expect(frames.some(frame => frame.kind.startsWith('tool.'))).toBe(false)
    expect(frames).toContainEqual(expect.objectContaining({ kind: 'assistant.delta', text: 'approved' }))
    for await (const frame of host.send('product', { text: 'needs-approval' })) {
      if (frame.kind !== 'approval.requested') continue
      const stopping = host.interrupt('product')
      await expect(host.respondApproval('product', frame.request.requestId, 'allow')).rejects.toThrow()
      await stopping
    }
    await host.closeSession(session.sessionId)
    await host.closeIdleConnection(installation.installationId, first.runId)
    const next = await host.connect({ installation, cwd, env })
    expect(next.runId).not.toBe(first.runId)
    await host.closeIdleConnection(installation.installationId, first.runId)
    await expect(host.resumeSession({ ...session, nativeSessionId: 'missing' })).rejects.toThrow()
    await expect(host.resumeSession({
      ...session, nativeSessionId: opened.nativeSessionId,
      mcpServers: [{ kind: 'http', name: 'not-supported', url: 'http://127.0.0.1:1' }],
    })).rejects.toThrow('mcpHttp')
    const resumed = await host.resumeSession({
      ...session, nativeSessionId: opened.nativeSessionId,
      mcpServers: [{ kind: 'stdio', name: 'fixture', command: 'fixture-command', args: ['--local'] }],
    })
    expect(resumed.nativeSessionId).toBe(opened.nativeSessionId)
    await expect(host.resumeSession({ ...session, sessionId: 'other', nativeSessionId: opened.nativeSessionId })).rejects.toThrow()
    const answer = []
    for await (const frame of host.send('product', { text: 'hello' })) answer.push(frame)
    expect(answer).toContainEqual(expect.objectContaining({ kind: 'assistant.delta', text: 'hello from fixture' }))
    const toolResults = []
    for await (const frame of host.send('product', { text: 'tool-only' })) {
      if (frame.kind === 'tool.completed') toolResults.push(frame.resultSummary)
    }
    expect(toolResults).toEqual(['single', 'progress'])
    const calls = readFileSync(log, 'utf8').trim().split(String.fromCharCode(10)).map(line => JSON.parse(line))
    expect(calls.filter(call => call.method === 'session/new')).toHaveLength(2)
    expect(calls.filter(call => call.method === 'permission/outcome').map(call => call.params)).toEqual([
      { outcome: 'selected', optionId: 'allow' }, { outcome: 'cancelled' },
    ])
    expect(calls.filter(call => call.method === 'session/resume')).toHaveLength(2)
    expect(calls.filter(call => call.method === 'session/resume').at(-1).params.mcpServers)
      .toMatchObject([{ name: 'fixture', command: 'fixture-command', args: ['--local'] }])
    expect(calls.find(call => call.method === 'session/set_config_option').params).toMatchObject({ configId: 'fixture-model', value: 'large' })
  } finally {
    await host.close()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('Antigravity drops a replayed terminal call across turns but accepts new starts, inputs and sessions', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'agy-acp-'))
  const host = createFixtureHost()
  async function tools(sessionId: string, text: string) {
    const starts: Extract<RuntimeEvent, { kind: 'tool.started' }>[] = []
    const results: (string | undefined)[] = []
    for await (const frame of host.send(sessionId, { text })) {
      if (frame.kind === 'tool.started') starts.push(frame)
      if (frame.kind === 'tool.completed') results.push(frame.resultSummary)
    }
    return { starts, results }
  }
  try {
    await host.connect({ installation, cwd })
    const session = { installationId: installation.installationId, cwd }
    await host.openSession({ ...session, sessionId: 'product' })
    const first = await tools('product', 'tool-only')
    expect(first.results).toEqual(['single', 'progress'])
    // Replay the exact single-frame result alongside a fresh in-progress call with a reused id.
    const next = await tools('product', 'tool-only')
    expect(next.starts.map(frame => frame.toolCallId)).toEqual(['progress'])
    expect(next.results).toEqual(['progress'])
    expect(next.starts[0]!.toolUseId).not.toBe(first.starts[1]!.toolUseId)
    expect((await tools('product', 'tool-new-input')).results).toEqual(['single', 'progress'])
    await host.openSession({ ...session, sessionId: 'other' })
    expect((await tools('other', 'tool-only')).results).toEqual(['single', 'progress'])
  } finally {
    await host.close()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('Antigravity cancels outstanding form answers on interrupt and rejects replies to the old request', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'agy-question-'))
  const host = createFixtureHost()
  try {
    await host.connect({ installation, cwd })
    const session = await host.openSession({ sessionId: 'question', installationId: installation.installationId, cwd })
    const events: RuntimeEvent[] = []
    for await (const event of host.send('question', { text: 'question' })) {
      events.push(event)
      if (event.kind === 'approval.requested') {
        expect(event.request.kind).toBe('user-input')
        await host.interrupt('question')
        await expect(session.respondApproval(event.request.requestId, 'accept')).rejects.toThrow()
      }
    }
    expect(events.filter(event => event.kind === 'approval.requested')).toHaveLength(1)
    expect(host.pendingApprovals('question')).toEqual([])
    expect(events).toContainEqual(expect.objectContaining({ kind: 'approval.resolved', decision: expect.objectContaining({ decidedBy: 'cancelled' }) }))
  } finally {
    await host.close()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('Antigravity links an early permission request to its own tool before the decision', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'agy-acp-'))
  const host = createFixtureHost()
  try {
    await host.connect({ installation, cwd })
    await host.openSession({ sessionId: 'product', installationId: installation.installationId, cwd })
    const events: RuntimeEvent[] = []
    for await (const event of host.send('product', { text: 'approval-first' })) {
      events.push(event)
      if (event.kind === 'tool.started' && event.toolCallId === 'tool-2') {
        const [approval] = host.pendingApprovals('product')
        await host.respondApproval('product', approval!.event.request.requestId, 'allow')
      }
    }
    const approval = events.find(event => event.kind === 'approval.requested')
    const starts = events.filter(event => event.kind === 'tool.started')
    expect(approval?.request.toolUseId).toBeString()
    expect(events.indexOf(approval!)).toBeLessThan(events.indexOf(starts[0]!))
    expect(starts.map(event => event.toolCallId)).toEqual(['tool-1', 'tool-2'])
    expect(approval?.request.toolUseId).toBe(starts[0]!.toolUseId)
    expect(approval?.request.toolUseId).not.toBe(starts[1]!.toolUseId)
    expect(events.filter(event => event.kind === 'tool.completed')).toMatchObject([
      { toolCallId: 'tool-2', isError: false }, { toolCallId: 'tool-1', isError: false },
    ])
  } finally {
    await host.close()
    rmSync(cwd, { recursive: true, force: true })
  }
})
