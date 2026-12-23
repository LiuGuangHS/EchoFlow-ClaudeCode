import { expect, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { createOfflineTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { createQualityGateSandbox } from '../../../scripts/quality-gate/sandbox.js'
import { createAntigravityDriver, createDshDriver } from '../runtime/dshDriver.js'
import { RuntimeHostClosedError } from '../runtime/controlPlane.js'
import type { RuntimeInstallation } from '../runtime/contract.js'
import type { RuntimeTurnMessage } from '../ws/events.js'

test('one service isolates two ACP sessions and retires the previous run before migration', async () => {
  const original = { ...process.env }
  const sandbox = createQualityGateSandbox({
    label: 'runtime-host',
    source: createOfflineTestEnvironment({}, original),
    sourceConfigDir: original.CLAUDE_CONFIG_DIR,
    envOverrides: { NODE_ENV: 'test' },
  })
  const sockets: WebSocket[] = []
  const rejected: WebSocket[] = []
  const permissions: Array<{ socket: WebSocket, type: string, requestId: string, allowed?: boolean }> = []
  const restore = (env: NodeJS.ProcessEnv) => {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, env)
  }
  restore(sandbox.env)
  process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'offline-runtime-test'
  process.env.ECHOFLOW_AGY_EXECUTABLE = join(import.meta.dir, '../runtime/__fixtures__/fixtureAcpAgent.ts')
  const service = await import('../serverRuntime.js')
  const { observeSessionTurns } = await import('../services/sessionTurnEvents.js')
  const observed: string[] = []
  const unsubscribe = observeSessionTurns(event => {
    if (event.type === 'output' && event.message.type === 'runtime_turn') observed.push(event.message.runtime.eventId)
  })
  const server = service.startServer(0, '127.0.0.1')
  const host = server.runtimeHost
  const cwd = sandbox.home
  const fixture = join(import.meta.dir, '../runtime/__fixtures__/fixtureAcpAgent.ts')
  const installation: RuntimeInstallation = {
    engineId: 'dsh', driverId: 'dsh-acp', installationId: 'local', executablePath: fixture,
    version: null, distribution: 'custom', location: { kind: 'local' },
  }
  const connection = { installation, cwd }
  const open = (sessionId: string) => host.openSession({ installationId: 'local', sessionId, cwd })
  const send = async (sessionId: string, text: string) => {
    const ids: string[] = []
    for await (const event of host.send(sessionId, { text })) ids.push(event.eventId)
    return ids
  }
  async function client(sessionId: string) {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/${sessionId}?localToken=offline-runtime-test`)
    sockets.push(socket)
    const frames: RuntimeTurnMessage['runtime'][] = []
    await new Promise<void>((resolve, reject) => {
      socket.onerror = () => reject(new Error('loopback socket failed'))
      socket.onmessage = event => {
        const message = JSON.parse(String(event.data))
        if (message.type === 'connected') resolve()
        if (message.type === 'runtime_turn') frames.push(message.runtime)
        if (message.type === 'permission_request' || message.type === 'permission_resolved') {
          permissions.push({ socket, type: message.type, requestId: message.requestId, allowed: message.allowed })
        }
        if (message.code === 'RUNTIME_APPROVAL_SYNC_REQUIRED') rejected.push(socket)
      }
    })
    return frames
  }
  try {
    let starts = 0
    host.registerDriver(createDshDriver({
      resolveCommand: () => {
        starts++
        return [process.execPath, fixture]
      },
      engineTurnIdleMs: 30,
    }))
    const first = await host.connect(connection)
    expect((await server.runtimeHost.connect(connection)).runId).toBe(first.runId)
    const a = crypto.randomUUID()
    const b = crypto.randomUUID()
    await Promise.all([open(a), open(b)])
    const [left, right] = await Promise.all([client(a), client(b)])
    const [sent] = await Promise.all([send(a, 'hello'), send(b, 'schedule-fired')])
    await waitFor(() => right.some(frame => frame.origin === 'engine' && frame.kind === 'turn.completed'))
    expect(left.map(frame => frame.eventId)).toEqual(sent)
    expect(left.every(frame => frame.sessionId === a && frame.runId === first.runId)).toBe(true)
    expect(right.every(frame => frame.sessionId === b && frame.runId === first.runId)).toBe(true)
    expect(right).toContainEqual(expect.objectContaining({ kind: 'assistant.delta', text: 'engine note', origin: 'engine' }))
    expect(new Set(right.map(frame => frame.turnId)).size).toBe(2)
    for (const frames of [left, right]) {
      expect(frames.map(frame => frame.seq)).toEqual(frames.map((_, index) => index + 1))
      expect(JSON.stringify(frames)).not.toContain('"native"')
      for (const turnId of new Set(frames.map(frame => frame.turnId))) {
        expect(frames.filter(frame => frame.turnId === turnId && frame.kind === 'turn.completed')).toHaveLength(1)
      }
    }
    expect(observed.sort()).toEqual([...left, ...right].map(frame => frame.eventId).sort())
    const pending = send(a, 'needs-approval')
    await waitFor(() => left.some(frame => frame.kind === 'approval.requested'))
    const request = left.find(frame => frame.kind === 'approval.requested')!
    expect(request.approval?.options.map(option => option.id)).toEqual(['allow', 'deny'])
    expect(request.approval).not.toHaveProperty('details')
    const additional = await client(a)
    await waitFor(() => additional.some(frame => frame.eventId === request.eventId) && permissions.length === 2)
    const requestId = permissions[0]!.requestId
    expect(permissions[1]!.requestId).toBe(requestId)
    const decision = { type: 'permission_response', requestId, allowed: false }
    sockets[0]!.send(JSON.stringify({ ...decision, requestId: requestId + '-retired' }))
    sockets[1]!.send(JSON.stringify(decision))
    await waitFor(() => rejected.length === 2)
    expect(host.pendingApprovals(a)).toHaveLength(1)
    sockets[0]!.send(JSON.stringify(decision))
    sockets[2]!.send(JSON.stringify({ ...decision, allowed: true }))
    await pending
    await waitFor(() => rejected.length === 3 && [left, additional].every(frames =>
      frames.some(frame => frame.turnId === request.turnId && frame.kind === 'turn.completed')))
    const winner = left.find(frame => frame.kind === 'approval.resolved')?.optionId
    expect(['allow', 'deny']).toContain(winner)
    const confirmations = permissions.filter(frame => frame.type === 'permission_resolved')
    expect(confirmations.map(frame => frame.allowed)).toEqual([winner === 'allow', winner === 'allow'])
    expect(confirmations.every(frame => frame.requestId === requestId)).toBe(true)
    expect(new Set(confirmations.map(frame => frame.socket)).size).toBe(2)
    for (const frames of [left, additional]) {
      expect(frames.filter(frame => frame.kind === 'approval.resolved')).toHaveLength(1)
      expect(frames.find(frame => frame.kind === 'approval.resolved')?.optionId).toBe(winner)
      expect(frames.find(frame => frame.turnId === request.turnId && frame.kind === 'assistant.delta')?.text)
        .toBe(winner === 'allow' ? 'approved' : 'denied')
    }
    expect(right.some(frame => frame.requestId === request.requestId)).toBe(false)
    const { sessionService } = await import('../services/sessionService.js')
    const product = await sessionService.createSession(cwd)
    host.registerDriver(createAntigravityDriver({ resolveCommand: () => [process.execPath, fixture, 'acp', '--stdio'] }))
    const agy = { ...installation, engineId: 'antigravity', driverId: 'antigravity-acp', installationId: 'system-agy' } as const
    const connectAccount = (account: string, executablePath = fixture) => host.connect({
      installation: { ...agy, executablePath }, cwd, replace: true,
      env: { FIXTURE_ACCOUNT: account, FIXTURE_AGENT_CAPABILITIES: JSON.stringify({ sessionCapabilities: { resume: {}, close: {} } }) },
    })
    const selection = { installationId: agy.installationId, sessionId: product.sessionId, cwd }
    await connectAccount('first@example.test')
    const agySession = await host.openSession(selection)
    const saved = await sessionService.getSessionLaunchInfo(product.sessionId)
    expect(saved?.executionBinding?.nativeSessionId).toBe(agySession.nativeSessionId)
    const before = readFileSync(saved!.filePath)
    expect(before.toString()).not.toContain('first@example.test')
    const resume = { ...selection, nativeSessionId: agySession.nativeSessionId }
    await connectAccount('other@example.test')
    await expect(host.resumeSession(resume)).rejects.toThrow(/account/i)
    expect(() => host.getSession(product.sessionId)).toThrow()
    await connectAccount('first@example.test', process.execPath)
    await expect(host.resumeSession(resume)).rejects.toThrow(/installation/i)
    await connectAccount('first@example.test')
    await expect(host.openSession(selection)).rejects.toThrow(/binding/i)
    expect((await host.resumeSession(resume)).nativeSessionId).toBe(resume.nativeSessionId)
    expect(readFileSync(saved!.filePath)).toEqual(before)
    const productFrames = await client(product.sessionId)
    const productSocket = sockets.at(-1)!
    const messages: Array<{ type: string, text?: string, state?: string }> = []
    productSocket.addEventListener('message', event => messages.push(JSON.parse(String(event.data))))
    productSocket.send(JSON.stringify({ type: 'user_message', content: 'hello' }))
    await waitFor(() => messages.some(frame => frame.type === 'status' && frame.state === 'idle'))
    expect(productFrames.filter(frame => frame.kind === 'turn.completed')).toHaveLength(1)
    expect(messages.filter(frame => frame.type === 'content_delta').map(frame => frame.text)).toEqual(['hello from fixture'])
    expect(messages.filter(frame => frame.type === 'message_complete')).toHaveLength(1)
    const transcript = readFileSync(saved!.filePath, 'utf8').slice(before.toString().length).trim().split('\n').map(line => JSON.parse(line))
    expect(transcript).toMatchObject([
      { type: 'user', message: { content: 'hello' } },
      { type: 'assistant', parentUuid: transcript[0].uuid, message: { content: [{ type: 'text', text: 'hello from fixture' }] } },
    ])
    // Hold the approval at the driver boundary until the server sees the last socket leave.
    const { getActiveSessionIds } = await import('../ws/handler.js')
    const sessionId = product.sessionId
    const runtime = host.getSession(sessionId)
    const sendTurn = runtime.send.bind(runtime)
    const release = Promise.withResolvers<void>()
    const waiting = Promise.withResolvers<void>()
    const gate = spyOn(runtime, 'send').mockImplementation(async function* (turn) {
      for await (const event of sendTurn(turn)) {
        if (event.kind === 'approval.requested') {
          waiting.resolve()
          await release.promise
        }
        yield event
      }
    })
    const deadlines: Array<() => void> = []
    const schedule = globalThis.setTimeout
    const clock = spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
      const timer = schedule(callback, delay, ...args)
      if (delay === 31 * 60_000) deadlines.push(() => {
        clearTimeout(timer)
        callback()
      })
      return timer
    }) as typeof setTimeout)
    try {
      productSocket.send(JSON.stringify({ type: 'user_message', content: 'needs-approval' }))
      await waiting.promise
      productSocket.close()
      await waitFor(() => !getActiveSessionIds().includes(sessionId))
      release.resolve()
      await waitFor(() => host.pendingApprovals(sessionId).length === 1)
      expect(deadlines).toHaveLength(1)
      const firstReplay = await client(sessionId)
      const secondReplay = await client(sessionId)
      await waitFor(() => [firstReplay, secondReplay].every(frames => frames.some(frame => frame.kind === 'approval.requested')))
      sockets.at(-2)!.close()
      deadlines[0]!()
      expect(host.pendingApprovals(sessionId)).toHaveLength(1)
      sockets.at(-1)!.close()
      await waitFor(() => deadlines.length === 2)
      deadlines[0]!()
      expect(host.hasSession(sessionId)).toBe(true)
      deadlines[1]!()
      await waitFor(() => !host.hasSession(sessionId))
    } finally {
      release.resolve()
      clock.mockRestore()
      gate.mockRestore()
    }
    const fresh = await sessionService.createSession(cwd)
    const selected = await client(fresh.sessionId)
    const desktop = sockets.at(-1)!
    const notices: string[] = []
    desktop.addEventListener('message', event => {
      const frame = JSON.parse(String(event.data))
      notices.push(frame.type === 'antigravity_session' ? frame.state : frame.type)
    })
    await client(fresh.sessionId)
    const secondWindow = sockets.at(-1)!
    const selections: Array<{ state: string, modelId?: string }> = []
    secondWindow.addEventListener('message', event => {
      const frame = JSON.parse(String(event.data))
      if (frame.type === 'antigravity_session' && frame.state !== 'available') selections.push(frame)
    })
    desktop.send(JSON.stringify({ type: 'open_antigravity', modelId: 'large' }))
    await waitFor(() => notices.includes('active'))
    await waitFor(() => selections.length === 1)
    secondWindow.send(JSON.stringify({ type: 'open_antigravity', modelId: 'stale' }))
    await waitFor(() => selections.length === 2)
    expect(selections[1]).toMatchObject({ state: 'active', modelId: 'large' })
    expect(notices).not.toContain('failed')
    desktop.send(JSON.stringify({ type: 'user_message', content: 'needs-approval' }))
    await waitFor(() => permissions.some(frame => frame.socket === desktop))
    const approval = permissions.find(frame => frame.socket === desktop)!
    desktop.send(JSON.stringify({ type: 'permission_response', requestId: approval.requestId, allowed: true }))
    await waitFor(() => notices.includes('message_complete'))
    expect(selected.find(frame => frame.kind === 'assistant.delta')?.text).toBe('approved')
    expect((await sessionService.getSessionLaunchInfo(fresh.sessionId))?.executionBinding).toMatchObject({
      driverId: 'antigravity-acp', modelId: 'large',
    })
    desktop.send(JSON.stringify({ type: 'user_message', content: 'slow-chatty' }))
    await waitFor(() => selected.at(-1)?.state === 'running')
    desktop.send(JSON.stringify({ type: 'stop_generation' }))
    await waitFor(() => selected.some(frame => frame.kind === 'turn.completed' && frame.reason === 'cancelled'))
    const freshInfo = await sessionService.getSessionLaunchInfo(fresh.sessionId)
    expect(readFileSync(freshInfo!.filePath, 'utf8')).not.toContain('wrapping up')
    expect(selected.some(frame => frame.text === 'wrapping up')).toBe(false)
    desktop.send(JSON.stringify({ type: 'user_message', content: '/clear' }))
    await waitFor(() => notices.filter(type => type === 'message_complete').length === 2)
    expect(host.hasSession(fresh.sessionId)).toBe(false)
    expect(notices).toContain('resume')
    const old = host.send(a, { text: 'hello' })[Symbol.asyncIterator]()
    await old.next()
    const next = await host.connect({ ...connection, replace: true })
    await open(a)
    const freshIds = await send(a, 'hello')
    expect((await old.next()).done).toBe(true)
    await waitFor(() => left.at(-1)?.eventId === freshIds.at(-1))
    expect(left.slice(-freshIds.length).every(frame => frame.runId === next.runId)).toBe(true)
    const replacing = host.connect({ ...connection, replace: true })
    const migrating = service.quiesceServerRuntimeForMigration()
    await expect(replacing).rejects.toBeInstanceOf(RuntimeHostClosedError)
    await migrating
    await service.quiesceServerRuntimeForRecovery()
    await expect(host.connect(connection)).rejects.toBeInstanceOf(RuntimeHostClosedError)
    expect(starts).toBe(2)
  } finally {
    unsubscribe()
    for (const socket of sockets) socket.close()
    try {
      await server.stop(true)
      await service.stopServerRuntimeForShutdown()
      expect(sandbox.detectUserStateMutations()).toEqual([])
    } finally {
      sandbox.cleanup()
      restore(original)
    }
  }
}, 20_000)

async function waitFor(ready: () => boolean) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (ready()) return
    await Bun.sleep(10)
  }
  throw new Error('Timed out waiting for runtime frames')
}
