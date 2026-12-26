import { expect, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { appendFileSync, constants, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { createOfflineTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { createQualityGateSandbox } from '../../../scripts/quality-gate/sandbox.js'
import { createAntigravityDriver, createDshDriver } from '../runtime/dshDriver.js'
import { RuntimeHostClosedError } from '../runtime/controlPlane.js'
import type { RuntimeInstallation } from '../runtime/contract.js'
import type { RuntimeTurnMessage, ServerMessage } from '../ws/events.js'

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
  process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN = 'offline-runtime-test'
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
    const productCalls = join(cwd, 'product-requests.jsonl')
    const connectAccount = (account: string, executablePath = fixture) => host.connect({
      installation: { ...agy, executablePath }, cwd, replace: true,
      env: {
        FIXTURE_ACCOUNT: account, FIXTURE_CALLS_MARKER: productCalls, FIXTURE_EARLY_COMMANDS: '1',
        FIXTURE_AGENT_CAPABILITIES: JSON.stringify({ sessionCapabilities: { resume: {}, close: {} }, promptCapabilities: { image: true } }),
      },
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
    expect(host.getSession(product.sessionId).snapshot?.commands).toEqual([{ name: 'review', description: 'Review changes' }])
    expect(readFileSync(saved!.filePath)).toEqual(before)
    const productFrames = await client(product.sessionId)
    const productSocket = sockets.at(-1)!
    const messages: ServerMessage[] = []
    productSocket.addEventListener('message', event => messages.push(JSON.parse(String(event.data))))
    productSocket.send(JSON.stringify({ type: 'user_message', content: 'hello' }))
    await waitFor(() => messages.some(frame => frame.type === 'status' && frame.state === 'idle'))
    expect(productFrames.filter(frame => frame.kind === 'turn.completed')).toHaveLength(1)
    expect(messages.filter(frame => frame.type === 'content_delta').map(frame => frame.text)).toEqual(['hello from fixture'])
    expect(messages.filter(frame => frame.type === 'message_complete')).toMatchObject([
      { usageScope: 'unavailable' },
    ])
    const transcript = readFileSync(saved!.filePath, 'utf8').slice(before.toString().length).trim().split('\n').map(line => JSON.parse(line))
    expect(transcript).toMatchObject([
      { type: 'user', message: { content: 'hello' } },
      { type: 'assistant', parentUuid: transcript[0].uuid, message: { content: [{ type: 'text', text: 'hello from fixture' }] } },
    ])
    messages.length = 0
    productFrames.length = 0
    productSocket.send(JSON.stringify({ type: 'user_message', content: 'unfinished-tool' }))
    await waitFor(() => messages.some(frame => frame.type === 'status' && frame.state === 'idle'))
    expect(messages).toContainEqual(expect.objectContaining({ code: 'RUNTIME_TURN_INCOMPLETE', retryable: false }))
    expect(productFrames.filter(frame => frame.kind === 'tool.completed')).toMatchObject([
      { toolCallId: 'unfinished', isError: true, incomplete: true },
    ])
    messages.length = 0
    productFrames.length = 0
    productSocket.send(JSON.stringify({ type: 'user_message', content: 'tool-results' }))
    await waitFor(() => messages.some(frame => frame.type === 'status' && frame.state === 'idle'))
    expect(productFrames.filter(frame => frame.kind.startsWith('tool.'))).toMatchObject([
      { kind: 'tool.started', toolCallId: 'completed', toolName: 'Check' },
      { kind: 'tool.completed', toolCallId: 'completed', isError: false, resultSummary: 'completed token=[REDACTED]' },
      { kind: 'tool.started', toolCallId: 'failed', toolName: 'Check' },
      { kind: 'tool.completed', toolCallId: 'failed', isError: true, resultSummary: 'failed token=[REDACTED]' },
    ])
    expect(productFrames.find(frame => frame.kind === 'usage')).toMatchObject({
      contextUsed: 41, contextSize: 100, cost: { amount: 0.25, currency: 'USD' },
    })
    expect(productFrames.find(frame => frame.kind === 'turn.completed')?.sessionUsage).toEqual({ inputTokens: 11, outputTokens: 7 })
    // Legacy clients use message_complete for current context, never session totals.
    expect(messages.find(frame => frame.type === 'message_complete')?.usage).toMatchObject({ input_tokens: 0, output_tokens: 0 })
    const tools = messages.filter(frame => frame.type === 'tool_use_complete' || frame.type === 'tool_result')
    expect(tools).toMatchObject([
      { type: 'tool_use_complete', toolName: 'Check', input: {} },
      { type: 'tool_result', toolUseId: tools[0]!.toolUseId, isError: false, content: 'completed token=[REDACTED]' },
      { type: 'tool_use_complete', toolName: 'Check', input: {} },
      { type: 'tool_result', toolUseId: tools[2]!.toolUseId, isError: true, content: 'failed token=[REDACTED]' },
    ])
    const history = await sessionService.getSessionHistory(product.sessionId)
    const savedTurn = readFileSync(saved!.filePath, 'utf8').trim().split('\n').slice(-7).map(line => JSON.parse(line))
    expect(savedTurn[0].message.content).toBe('tool-results')
    expect(savedTurn.slice(1).map(entry => entry.parentUuid)).toEqual(savedTurn.slice(0, -1).map(entry => entry.uuid))
    expect(history.messages.slice(-6)).toMatchObject([
      { type: 'assistant', content: [{ text: 'before' }] },
      { type: 'tool_use', content: [{ id: tools[0]!.toolUseId, name: 'Check' }] },
      { type: 'tool_result', content: [{ tool_use_id: tools[0]!.toolUseId, is_error: false, content: 'completed token=[REDACTED]' }] },
      { type: 'tool_use', content: [{ id: tools[2]!.toolUseId, name: 'Check' }] },
      { type: 'tool_result', content: [{ tool_use_id: tools[2]!.toolUseId, is_error: true, content: 'failed token=[REDACTED]' }] },
      { type: 'assistant', content: [{ text: 'after' }] },
    ])
    for (const data of [JSON.stringify(messages), readFileSync(saved!.filePath, 'utf8')]) {
      expect(data).not.toContain('fixture-private')
      expect(data).not.toContain('stale output')
    }
    const inspect = async (path: string) => {
      const response = await fetch(`http://127.0.0.1:${server.port}/api/sessions/${product.sessionId}/${path}`, {
        headers: { Authorization: 'Bearer offline-runtime-test' },
      })
      expect(response.status).toBe(200)
      return response.json()
    }
    const usage = { contextUsed: 41, contextSize: 100, cost: { amount: 0.25, currency: 'USD' }, sessionUsage: { inputTokens: 11, outputTokens: 7 } }
    const inspected = await sessionService.getInspectionTranscriptSnapshot(product.sessionId)
    expect(inspected?.runtimeUsage).toMatchObject(usage)
    expect(inspected?.usage).toBeNull()
    expect(await inspect('inspection')).toMatchObject({ runtimeUsage: usage, context: { totalTokens: 41, rawMaxTokens: 100, percentage: 41 } })
    // A resumed agent can announce context pressure before it reports totals again.
    await sessionService.appendRuntimeMessage(product.sessionId, host.getSession(product.sessionId), {
      blocks: [], parentUuid: savedTurn.at(-1).uuid, usage: { contextUsed: 52, contextSize: 100 },
    })
    const resumed = await sessionService.getInspectionTranscriptSnapshot(product.sessionId)
    expect(resumed?.runtimeUsage).toMatchObject({ ...usage, contextUsed: 52 })
    expect(await inspect('slash-commands')).toEqual({ commands: [{ name: 'review', description: 'Review changes' }] })
    messages.length = 0
    productSocket.send(JSON.stringify({ type: 'user_message', content: '/review' }))
    await waitFor(() => messages.some(frame => frame.type === 'status' && frame.state === 'idle'))
    expect(messages).toContainEqual({ type: 'session_title_updated', sessionId: product.sessionId, title: 'Review changes' })
    expect(productFrames.find(frame => frame.kind === 'plan')?.plan).toEqual([
      { content: 'Read files', status: 'completed' }, { content: 'Check changes', status: 'in_progress' },
    ])
    expect(await inspect('slash-commands')).toEqual({ commands: [] })
    messages.length = 0
    const beforeMissingCommand = readFileSync(saved!.filePath)
    productSocket.send(JSON.stringify({ type: 'user_message', content: '/review' }))
    await waitFor(() => messages.some(frame => frame.type === 'status' && frame.state === 'idle'))
    expect(messages.some(frame => frame.type === 'error')).toBe(true)
    expect(readFileSync(saved!.filePath)).toEqual(beforeMissingCommand)
    messages.length = 0
    productSocket.send(JSON.stringify({ type: 'user_message', content: 'question' }))
    await waitFor(() => messages.some(frame => frame.type === 'permission_request' || frame.type === 'error'))
    const question = messages.find(frame => frame.type === 'permission_request')
    expect(question).toMatchObject({
      toolName: 'AskUserQuestion', input: { questions: [
        { question: 'Target', options: [{ label: 'Development' }, { label: 'Testing' }] },
        { question: 'Note' },
      ] },
    })
    const answer = { type: 'permission_response', requestId: question!.requestId, allowed: true }
    productSocket.send(JSON.stringify({ ...answer, updatedInput: { answers: { Target: 'forged', Note: 'test' } } }))
    await waitFor(() => messages.some(frame => frame.type === 'error' && frame.approvalOutcome === 'rejected'))
    expect(host.pendingApprovals(product.sessionId)).toHaveLength(1)
    productSocket.send(JSON.stringify({ ...answer, updatedInput: { answers: { Target: 'Testing', Note: 'test' } } }))
    await waitFor(() => messages.some(frame => frame.type === 'message_complete'))
    expect(host.pendingApprovals(product.sessionId)).toHaveLength(0)
    expect(messages.filter(frame => frame.type === 'permission_resolved')).toMatchObject([{ allowed: true }])
    expect(messages.find(frame => frame.type === 'content_delta')?.text).toBe('question accept')
    expect(readFileSync(productCalls, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(call => call.method === 'elicitation/result')).toEqual([
      { method: 'elicitation/result', params: { action: 'accept', content: { target: 'qa', note: 'test' } } },
    ])
    const referenced = await sessionService.createSession(cwd)
    const refInfo = await sessionService.getSessionLaunchInfo(referenced.sessionId)
    appendFileSync(refInfo!.filePath, JSON.stringify({
      type: 'user', uuid: crypto.randomUUID(), sessionId: referenced.sessionId,
      timestamp: new Date().toISOString(), message: { role: 'user', content: 'referenced fact 128' },
    }) + '\n')
    messages.length = 0
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    productSocket.send(JSON.stringify({
      type: 'user_message', content: 'review references', sessionReferences: [{ sessionId: referenced.sessionId }],
      attachments: [
        { type: 'image', name: 'pixel.png', mimeType: 'image/png', data: png },
        { type: 'file', name: 'sample.txt', data: Buffer.from('fixture').toString('base64') },
      ],
    }))
    await waitFor(() => messages.some(frame => frame.type === 'status' && frame.state === 'idle'))
    expect(messages.filter(frame => frame.type === 'error')).toEqual([])
    const prompt = readFileSync(productCalls, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(call => call.method === 'session/prompt').at(-1).params.prompt
    expect(prompt).toMatchObject([
      { type: 'text', text: expect.stringContaining('referenced fact 128') },
      { type: 'image', mimeType: 'image/png', data: png },
      { type: 'resource_link', uri: expect.stringContaining('sample.txt') },
      { type: 'resource_link', uri: expect.stringContaining(referenced.sessionId) },
    ])
    const referenceHistory = await sessionService.getSessionHistory(product.sessionId)
    expect(referenceHistory.messages.at(-2)).toMatchObject({
      type: 'user', sessionReferences: [{ sessionId: referenced.sessionId }],
    })
    expect(JSON.stringify(referenceHistory.messages.at(-2))).not.toContain('referenced fact 128')
    const beforeMissingReference = readFileSync(saved!.filePath)
    messages.length = 0
    productSocket.send(JSON.stringify({
      type: 'user_message', content: 'invalid reference', sessionReferences: [{ sessionId: crypto.randomUUID() }],
    }))
    await waitFor(() => messages.some(frame => frame.type === 'status' && frame.state === 'idle'))
    expect(messages.some(frame => frame.type === 'error')).toBe(true)
    expect(readFileSync(saved!.filePath)).toEqual(beforeMissingReference)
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
    const { migrationMaintenance } = await import('../migrationMaintenance.js')
    for (const action of ['clear', 'replace', 'retire', 'cancel', 'exit', 'unpaused'] as const) {
      const { sessionId } = await sessionService.createSession(cwd)
      await connectAccount('first@example.test')
      const owner = await host.openSession({ ...selection, sessionId })
      const info = await sessionService.getSessionLaunchInfo(sessionId)
      const frames = await client(sessionId)
      const socket = sockets.at(-1)!
      const replies: ServerMessage[] = []
      socket.addEventListener('message', event => replies.push(JSON.parse(String(event.data))))
      // The child really exits. Hold the next read so the host retires its
      // session first, independent of whether the OS delivers EOF before exit.
      const readNext = Promise.withResolvers<void>()
      // Stall the second tool checkpoint after the writer's initial ownership
      // check. Pausing the next driver read alone leaves disk I/O racing Stop.
      const openFile = fs.open
      let promptSent = false
      let toolAppends = 0
      let checkpointPending = false
      const delayedOpen = action === 'cancel' ? spyOn(fs, 'open').mockImplementation(async (...args) => {
        const handle = await openFile(...args)
        const [path, flags] = args
        if (!promptSent || path !== info!.filePath || typeof flags !== 'number' || !(flags & constants.O_APPEND)) return handle
        toolAppends++
        if (toolAppends === 2) {
          checkpointPending = true
          await readNext.promise
        }
        return handle
      }) : undefined
      const send = owner.send.bind(owner)
      const exitFirst = spyOn(owner, 'send').mockImplementation(async function* (input) {
        promptSent = true
        for await (const event of send(input)) {
          yield event
          if (action !== 'unpaused' && event.kind === 'tool.completed' && !event.incomplete) await readNext.promise
        }
      })
      try {
        socket.send(JSON.stringify({ type: 'user_message', content: action === 'retire' ? 'stop-tools' : 'die-after-tools' }))
        await waitFor(() => replies.some(frame => frame.type === 'tool_result'))
        // Explicit replacement also leaves a window with no session, without a crash.
        if (action === 'retire') await connectAccount('first@example.test')
        await waitFor(() => !host.hasSession(sessionId))
        const calls = replies.filter(frame => frame.type === 'tool_use_complete')
        expect(calls).toHaveLength(2)
        expect(replies.find(frame => frame.type === 'tool_result')).toMatchObject({
          toolUseId: calls[1]!.toolUseId, content: 'saved result', isError: false,
        })
        if (action === 'clear') {
          socket.send(JSON.stringify({ type: 'user_message', content: '/clear' }))
          await waitFor(() => replies.some(frame => frame.type === 'system_notification' && frame.subtype === 'session_cleared'))
        } else if (action === 'replace') {
          await connectAccount('first@example.test')
          await host.resumeSession({ ...selection, sessionId, nativeSessionId: owner.nativeSessionId })
        } else if (action === 'cancel') {
          await waitFor(() => checkpointPending)
          socket.send(JSON.stringify({ type: 'stop_generation' }))
          socket.send(JSON.stringify({ type: 'sync_state' }))
          await waitFor(() => replies.some(frame => frame.type === 'session_state'))
        }
        const beforeFlush = readFileSync(info!.filePath)
        if (action === 'cancel') {
          expect(beforeFlush.toString()).toContain(calls[0]!.toolUseId)
          expect(beforeFlush.toString()).not.toContain(calls[1]!.toolUseId)
        }
        readNext.resolve()
        await migrationMaintenance.drain()
        if (action !== 'exit' && action !== 'unpaused') {
          expect(readFileSync(info!.filePath)).toEqual(beforeFlush)
          expect(beforeFlush.toString()).not.toContain('saved result')
          if (action === 'clear') expect(beforeFlush.toString()).not.toContain('die-after-tools')
          continue
        }
        await waitFor(() => replies.some(frame => frame.type === 'status' && frame.state === 'idle'))
        expect(frames.filter(frame => frame.kind === 'turn.completed')).toMatchObject([{ reason: 'error' }])
        expect(replies.filter(frame => frame.type === 'error')).toMatchObject([
          { code: 'RUNTIME_TURN_INCOMPLETE', retryable: false },
        ])
        const history = await sessionService.getSessionHistoryPage(sessionId,
          action === 'exit' ? { full: true } : { mediaRefs: true, limit: 6 })
        expect(history.messages).toMatchObject([
          { type: 'user', content: 'die-after-tools' },
          { type: 'tool_use', content: [{ id: calls[0]!.toolUseId }] },
          { type: 'tool_use', content: [{ id: calls[1]!.toolUseId }] },
          { type: 'tool_result', content: [{ tool_use_id: calls[1]!.toolUseId, content: 'saved result', is_error: false }] },
          { type: 'tool_result', content: [{ tool_use_id: calls[0]!.toolUseId, content: 'Tool outcome unknown.', is_error: true }] },
          { type: 'assistant', content: [{ text: expect.stringContaining('RUNTIME_TURN_INCOMPLETE') }] },
        ])
        expect(replies.filter(frame => frame.type === 'tool_result')).toMatchObject([
          { toolUseId: calls[1]!.toolUseId, content: 'saved result', isError: false },
          { toolUseId: calls[0]!.toolUseId, content: 'Tool outcome unknown.', isError: true },
        ])
        expect(replies.some(frame => frame.type === 'message_complete')).toBe(false)
      } finally {
        readNext.resolve()
        delayedOpen?.mockRestore()
        exitFirst.mockRestore()
        socket.close()
      }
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
    const stopped: ServerMessage[] = []
    desktop.addEventListener('message', event => stopped.push(JSON.parse(String(event.data))))
    desktop.send(JSON.stringify({ type: 'user_message', content: 'stop-tools' }))
    await waitFor(() => stopped.some(frame => frame.type === 'permission_request'))
    const started = stopped.filter(frame => frame.type === 'tool_use_complete')
    expect(started).toHaveLength(2)
    const append = sessionService.appendRuntimeMessage.bind(sessionService)
    const writing = Promise.withResolvers<void>()
    const finishWrite = Promise.withResolvers<void>()
    const pause = spyOn(sessionService, 'appendRuntimeMessage').mockImplementation(async (...args) => {
      writing.resolve()
      await finishWrite.promise
      return append(...args)
    })
    try {
      desktop.send(JSON.stringify({ type: 'stop_generation' }))
      await writing.promise
      desktop.send(JSON.stringify({ type: 'sync_state' }))
      await waitFor(() => stopped.some(frame => frame.type === 'session_state'))
      expect(stopped.find(frame => frame.type === 'session_state')?.turnState).toBe('running')
      expect(stopped.some(frame => frame.type === 'status' && frame.state === 'idle')).toBe(false)
    } finally {
      finishWrite.resolve()
      pause.mockRestore()
    }
    await waitFor(() => stopped.some(frame => frame.type === 'status' && frame.state === 'idle'))
    expect(stopped.filter(frame => frame.type === 'status' && frame.state === 'idle')).toHaveLength(1)
    expect(selected.filter(frame => frame.kind === 'turn.completed' && frame.reason === 'cancelled')).toHaveLength(2)
    await waitFor(() => readFileSync(freshInfo!.filePath, 'utf8').includes('saved result'))
    expect(stopped.find(frame => frame.type === 'permission_request')?.toolUseId).toBe(started[0]!.toolUseId)
    expect(stopped.filter(frame => frame.type === 'tool_result')).toMatchObject([
      { toolUseId: started[1]!.toolUseId, isError: false, content: 'saved result' },
      { toolUseId: started[0]!.toolUseId, isError: true, content: 'Tool outcome unknown.' },
    ])
    expect(readFileSync(freshInfo!.filePath, 'utf8')).not.toContain('late tool reply')
    const full = await sessionService.getSessionHistoryPage(fresh.sessionId, { full: true })
    const tail = await sessionService.getSessionHistoryPage(fresh.sessionId, { mediaRefs: true, limit: 2 })
    const prior = await sessionService.getSessionHistoryPage(fresh.sessionId, { mediaRefs: true, limit: 2, cursor: tail.page.nextCursor! })
    for (const items of [full.messages.slice(-4), [...prior.messages, ...tail.messages]]) {
      expect(items).toMatchObject([
        { type: 'tool_use', content: [{ id: started[0]!.toolUseId }] },
        { type: 'tool_use', content: [{ id: started[1]!.toolUseId }] },
        { type: 'tool_result', content: [{ tool_use_id: started[1]!.toolUseId, content: 'saved result' }] },
        { type: 'tool_result', content: [{ tool_use_id: started[0]!.toolUseId, is_error: true }] },
      ])
    }
    desktop.send(JSON.stringify({ type: 'user_message', content: '/clear' }))
    await waitFor(() => notices.filter(type => type === 'message_complete').length === 2)
    expect(host.hasSession(fresh.sessionId)).toBe(false)
    expect(notices).toContain('resume')
    const repo = join(cwd, 'workspace')
    mkdirSync(repo)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
    git('init', '--quiet', '--initial-branch=main')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '--quiet', '-m', 'base')
    const headCommit = git('rev-parse', 'HEAD')
    const marker = join(cwd, 'workspace-acp.jsonl')
    const connect = host.connect.bind(host)
    const workspaceConnect = spyOn(host, 'connect').mockImplementation(input => connect({
      ...input, env: {
        FIXTURE_CALLS_MARKER: marker,
        FIXTURE_AGENT_CAPABILITIES: JSON.stringify({ sessionCapabilities: { resume: {}, close: {} } }),
      },
    }))
    try {
      git('branch', 'parallel')
      const running = await sessionService.createSession(repo, { branch: 'main' })
      await client(running.sessionId)
      const busy = sockets.at(-1)!
      const activeFrames: ServerMessage[] = []
      busy.addEventListener('message', event => activeFrames.push(JSON.parse(String(event.data))))
      busy.send(JSON.stringify({ type: 'open_antigravity' }))
      await waitFor(() => activeFrames.some(frame => frame.type === 'antigravity_session' && frame.state === 'active'))
      busy.send(JSON.stringify({ type: 'user_message', content: 'needs-approval' }))
      await waitFor(() => permissions.some(frame => frame.socket === busy))
      const other = await sessionService.createSession(repo)
      await client(other.sessionId)
      const competing = sockets.at(-1)!
      const outcomes: string[] = []
      competing.addEventListener('message', event => {
        const frame = JSON.parse(String(event.data))
        if (frame.type === 'antigravity_session') outcomes.push(frame.state)
      })
      const change = JSON.stringify({ type: 'open_antigravity', repository: { branch: 'parallel', worktree: false } })
      competing.send(change)
      await waitFor(() => outcomes.includes('failed'))
      expect(git('branch', '--show-current')).toBe('main')
      expect(host.hasSession(other.sessionId)).toBe(false)
      const decision = permissions.find(frame => frame.socket === busy)!
      busy.send(JSON.stringify({ type: 'permission_response', requestId: decision.requestId, allowed: false }))
      await waitFor(() => activeFrames.some(frame => frame.type === 'message_complete'))
      competing.send(change)
      await waitFor(() => outcomes.includes('active'))
      expect(git('branch', '--show-current')).toBe('parallel')
      await host.closeSession(running.sessionId, true)
      await host.closeSession(other.sessionId, true)
      for (const preplanned of [true, false]) {
        const repository = { branch: 'main', worktree: true }
        const { sessionId } = await sessionService.createSession(repo, preplanned ? repository : undefined, 'plan')
        const placeholder = await sessionService.getSessionLaunchInfo(sessionId)
        appendFileSync(placeholder!.filePath, JSON.stringify({ type: 'session-meta', isMeta: true, futureOption: 42 }) + '\n')
        const frames = await client(sessionId)
        const socket = sockets.at(-1)!
        const replies: ServerMessage[] = []
        socket.addEventListener('message', event => replies.push(JSON.parse(String(event.data))))
        const open = (modelId?: string) => socket.send(JSON.stringify({
          type: 'open_antigravity', modelId, repository: preplanned ? undefined : repository,
        }))
        open('unavailable-model')
        await waitFor(() => replies.some(frame => frame.type === 'antigravity_session' && frame.state === 'failed'))
        const prepared = await sessionService.getSessionLaunchInfo(sessionId)
        expect(prepared?.repository).toMatchObject({ headCommit, worktree: true })
        const worktree = prepared!.workDir
        expect(worktree).toBe(prepared!.repository!.worktreePath!)
        expect(worktree).not.toBe(repo)
        expect(prepared?.executionBinding).toBeUndefined()
        writeFileSync(join(worktree, 'local-changes'), 'keep')
        open()
        await waitFor(() => replies.some(frame => frame.type === 'antigravity_session' && frame.state === 'active'))
        const bound = await sessionService.getSessionLaunchInfo(sessionId)
        expect(bound).toMatchObject({ workDir: worktree, permissionMode: 'plan', executionBinding: { cwd: worktree } })
        expect(readFileSync(bound!.filePath, 'utf8')).toContain('"futureOption":42')
        expect(readFileSync(join(worktree, 'local-changes'), 'utf8')).toBe('keep')
        expect(replies).toContainEqual(expect.objectContaining({ type: 'antigravity_session', state: 'active', workDir: worktree }))
        await host.closeSession(sessionId, true)
        replies.length = 0
        socket.send(JSON.stringify({ type: 'open_antigravity' }))
        await waitFor(() => replies.some(frame => frame.type === 'antigravity_session' && frame.state === 'active'))
        expect(host.getSession(sessionId).nativeSessionId).toBe(bound!.executionBinding!.nativeSessionId!)
        const calls = readFileSync(marker, 'utf8').trim().split('\n').map(row => JSON.parse(row))
        expect(calls.filter(call => call.params.cwd === worktree).map(call => call.method))
          .toEqual(['session/new', 'session/new', 'session/resume'])
        socket.send(JSON.stringify({ type: 'user_message', content: 'report-cwd' }))
        await waitFor(() => replies.some(frame => frame.type === 'message_complete'))
        expect(frames.find(frame => frame.kind === 'assistant.delta')?.text).toBe(worktree)
        git('-C', worktree, 'switch', '--quiet', '-c', 'changed-' + sessionId)
        const before = readFileSync(bound!.filePath)
        socket.send(JSON.stringify({ type: 'user_message', content: 'wrong-checkout' }))
        await waitFor(() => replies.some(frame => frame.type === 'error'))
        expect(readFileSync(bound!.filePath)).toEqual(before)
        await host.closeSession(sessionId, true)
      }
      expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(3)
    } finally {
      workspaceConnect.mockRestore()
    }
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
      const { migrationMaintenance } = await import('../migrationMaintenance.js')
      migrationMaintenance.resetForTests()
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
