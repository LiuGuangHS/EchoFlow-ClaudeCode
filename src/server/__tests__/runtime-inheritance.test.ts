import { expect, test } from 'bun:test'
import { appendFileSync, readFileSync } from 'node:fs'
import { startAcpWorkspace } from './acpWorkspace.js'

function transcript(file: string) {
  return readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
}

test('ACP branches inherit only the selected linear history once, including legacy roots and nested branches', async () => {
  const lab = await startAcpWorkspace()
  const { api, client, sessionService, host, calls } = lab
  try {
    const { sessionId: parent } = await sessionService.createSession(lab.home)
    const source = await client(parent)
    await source.open()
    await source.turn('hello')
    const launch = (await sessionService.getSessionLaunchInfo(parent))!
    const file = launch.filePath
    const record = (text: string, flags = {}) => JSON.stringify({
      type: 'user', uuid: crypto.randomUUID(), parentUuid: null, cwd: lab.home, sessionId: parent,
      timestamp: new Date().toISOString(), message: { content: text, role: 'user' }, ...flags,
    }) + '\n'
    appendFileSync(file, record('legacy root') + record('other chain', { isSidechain: true }) +
      record('synthetic task', { isSynthetic: true }) + record('metadata hint', { isMeta: true }))
    await source.turn('think')
    const boundary = transcript(file).at(-1).uuid
    await source.turn('private later prompt')
    const original = readFileSync(file, 'utf8')
    const branch = async (id: string, targetMessageId: string) => {
      const result = await api(id + '/branch', { targetMessageId })
      expect(result.status).toBe(201)
      return (await result.json() as { sessionId: string }).sessionId
    }
    const fork = await branch(parent, boundary)
    const inherited = (await sessionService.getSessionLaunchInfo(fork))!
    expect(inherited.executionBinding?.driverId).toBe('antigravity-acp')
    expect(inherited.executionBinding?.nativeSessionId).toBeUndefined()
    const copy = readFileSync(inherited.filePath, 'utf8')
    expect(copy).toContain('legacy root')
    expect(copy).not.toContain('private later prompt')
    expect(copy).not.toContain('other chain')
    expect(copy).not.toContain('synthetic task')
    expect(copy).not.toContain('metadata hint')
    expect(copy).not.toContain(launch.executionBinding!.nativeSessionId!)
    const history = transcript(inherited.filePath).filter(row => row.message)
    expect(history[0].message.content).toBe('hello')
    expect(history.at(-1).uuid).toBe(boundary)
    expect(history.every(row => row.forkedFrom.sessionId === parent)).toBeTrue()
    const child = await client(fork)
    await child.open()
    expect(host.getSession(fork).nativeSessionId).not.toBe(host.getSession(parent).nativeSessionId)
    await child.turn('independent request')
    const first = JSON.stringify(calls('session/prompt').at(-1))
    expect(first).toContain('read-only')
    expect(first).toContain('legacy root')
    expect(first).toContain('independent request')
    expect(first).not.toContain('private later prompt')
    expect(first).not.toContain('planning')
    expect(readFileSync(inherited.filePath, 'utf8')).not.toContain('read-only')
    const anchor = transcript(inherited.filePath).at(-1).uuid
    await child.turn('hello')
    expect(JSON.stringify(calls('session/prompt').at(-1))).not.toContain('legacy root')
    const nested = await branch(fork, anchor)
    const grandchild = await client(nested)
    await grandchild.open()
    await grandchild.turn('fresh question')
    const next = JSON.stringify(calls('session/prompt').at(-1))
    expect(next).toContain('legacy root')
    expect(next).toContain('independent request')
    expect(calls('session/resume')).toHaveLength(0)
    expect(readFileSync(file, 'utf8')).toBe(original)
    expect((await api(nested, undefined, 'DELETE')).ok).toBeTrue()
    expect(host.hasSession(nested)).toBeFalse()
    expect(host.hasSession(fork)).toBeTrue()
    expect(host.hasSession(parent)).toBeTrue()
  } finally {
    await lab.close()
  }
}, 30_000)

test('ACP side chats use an ephemeral independent session, a fixed boundary and release pending approvals', async () => {
  const lab = await startAcpWorkspace()
  const { api, client, sessionService, host, calls } = lab
  try {
    const { sessionId: parent } = await sessionService.createSession(lab.home)
    const source = await client(parent)
    await source.open()
    await source.turn('hello')
    const path = parent + '/side-chats'
    const body = { sideChatId: crypto.randomUUID() }
    expect((await api(path, body, 'POST', false)).ok).toBeFalse()
    const [left, right] = await Promise.all([api(path, body), api(path, body)])
    expect(left.status).toBe(200)
    expect(right.status).toBe(200)
    const id = 'side-' + body.sideChatId
    for (const result of [left, right]) {
      expect(await result.json()).toMatchObject({ sessionId: id, ephemeral: true, engine: 'antigravity' })
    }
    expect(calls('session/new')).toHaveLength(2)
    await source.turn('later parent change')
    const file = (await sessionService.getSessionLaunchInfo(parent))!.filePath
    const original = readFileSync(file, 'utf8')
    const side = await client(id)
    await side.wait(frame => frame.type === 'antigravity_session' && frame.state === 'active')
    await side.turn('ask independently')
    const prompt = JSON.stringify(calls('session/prompt').at(-1))
    expect(prompt).toContain('hello')
    expect(prompt).toContain('read-only')
    expect(prompt).not.toContain('later parent change')
    await side.turn('think')
    expect(JSON.stringify(calls('session/prompt').at(-1))).not.toContain('read-only')
    expect(await sessionService.findSessionFile(id)).toBeNull()
    expect(readFileSync(file, 'utf8')).toBe(original)
    const native = host.getSession(id).nativeSessionId
    side.send({ type: 'user_message', content: 'needs-approval' })
    await side.wait(frame => frame.type === 'permission_request')
    expect(host.pendingApprovals(id)).toHaveLength(1)
    expect((await api(path + '/' + id, undefined, 'DELETE')).ok).toBeTrue()
    expect(host.hasSession(id)).toBeFalse()
    expect(host.pendingApprovals(id)).toHaveLength(0)
    expect(calls('session/close')).toContainEqual(expect.objectContaining({ sessionId: native }))
    expect(await sessionService.getSessionLaunchInfo(id)).toBeNull()
    expect((await api(path, body)).status).toBe(409)
    expect(host.hasSession(parent)).toBeTrue()
    const second = await api(path, {})
    const { sessionId } = await second.json() as { sessionId: string }
    expect(host.hasSession(sessionId)).toBeTrue()
    source.events.length = 0
    source.send({ type: 'user_message', content: '/clear' })
    await source.wait(frame => frame.type === 'message_complete')
    expect(source.events).toContainEqual(expect.objectContaining({ type: 'system_notification', subtype: 'session_cleared' }))
    expect(host.hasSession(sessionId)).toBeFalse()
    expect(await sessionService.getSessionLaunchInfo(sessionId)).toBeNull()
  } finally {
    await lab.close()
  }
}, 30_000)
