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

test('Antigravity negotiates model and resume, rejects stale ids, and routes one approval per turn', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'agy-acp-'))
  const log = join(cwd, 'calls')
  const host = createRuntimeHost()
  const driver = createAntigravityDriver({
    resolveCommand: executable => [process.execPath, executable.executablePath, 'acp', '--stdio'],
  })
  host.registerDriver(driver)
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
    const resumed = await host.resumeSession({ ...session, nativeSessionId: opened.nativeSessionId })
    expect(resumed.nativeSessionId).toBe(opened.nativeSessionId)
    await expect(host.resumeSession({ ...session, sessionId: 'other', nativeSessionId: opened.nativeSessionId })).rejects.toThrow()
    const answer = []
    for await (const frame of host.send('product', { text: 'hello' })) answer.push(frame)
    expect(answer).toContainEqual(expect.objectContaining({ kind: 'assistant.delta', text: 'hello from fixture' }))
    const calls = readFileSync(log, 'utf8').trim().split(String.fromCharCode(10)).map(line => JSON.parse(line))
    expect(calls.filter(call => call.method === 'session/new')).toHaveLength(2)
    expect(calls.filter(call => call.method === 'permission/outcome').map(call => call.params)).toEqual([
      { outcome: 'selected', optionId: 'allow' }, { outcome: 'cancelled' },
    ])
    expect(calls.filter(call => call.method === 'session/resume')).toHaveLength(2)
    expect(calls.find(call => call.method === 'session/set_config_option').params).toMatchObject({ configId: 'fixture-model', value: 'large' })
  } finally {
    await host.close()
    rmSync(cwd, { recursive: true, force: true })
  }
})
