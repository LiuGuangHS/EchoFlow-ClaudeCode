import { expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { startAcpWorkspace } from './acpWorkspace.js'
import { listenAntigravityRuntime } from '../services/antigravityLifecycle.js'

class Port extends EventEmitter {
  replies: unknown[] = []
  send = (message: unknown) => { this.replies.push(message) }
  async publish(snapshot: object) {
    const requestId = crypto.randomUUID()
    this.emit('message', { type: 'echoflow:antigravity:runtime', requestId, snapshot })
    for (let attempt = 0; attempt < 300; attempt++) {
      const ack = this.replies.find((entry: any) => entry.requestId === requestId)
      if (ack) return ack
      await Bun.sleep(10)
    }
    throw new Error('Missing runtime acknowledgement')
  }
}

const installation = {
  executablePath: join(import.meta.dir, '../runtime/__fixtures__/fixtureAcpAgent.ts'),
  accountState: 'unknown', epoch: 0, acpFlag: '--stdio',
}

test('desktop logout retires approvals and rejects delayed snapshots and stale accounts without changing session ownership', async () => {
  const lab = await startAcpWorkspace()
  const port = new Port()
  const retired: string[] = []
  const detach = listenAntigravityRuntime(lab.host, id => { retired.push(id) }, port)
  try {
    expect(port.replies).toContainEqual({ type: 'echoflow:antigravity:ready' })
    expect(await port.publish(installation)).toMatchObject({ ok: true })
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    await client.open()
    const original = (await lab.sessionService.getSessionLaunchInfo(sessionId))!.executionBinding!
    client.send({ type: 'user_message', content: 'needs-approval' })
    await client.wait(frame => frame.type === 'permission_request')
    const out = { ...installation, epoch: 1, accountState: 'signed-out', reason: 'logout' }
    expect(await port.publish(out)).toMatchObject({ ok: true })
    expect(lab.host.hasSession(sessionId)).toBeFalse()
    expect(lab.host.pendingApprovals(sessionId)).toHaveLength(0)
    expect(retired).toEqual([sessionId])
    expect(await port.publish(installation)).toMatchObject({ ok: false })
    expect(await port.publish({ ...out, epoch: 3, executablePath: 'relative' })).toMatchObject({ ok: false })
    client.events.length = 0
    client.send({ type: 'open_antigravity' })
    await client.wait(frame => frame.type === 'antigravity_session' && frame.state === 'failed')
    const other = { ...out, epoch: 2, accountState: 'signed-in', reason: 'login', accountFingerprint: 'a'.repeat(64) }
    expect(await port.publish(other)).toMatchObject({ ok: true })
    client.events.length = 0
    client.send({ type: 'open_antigravity' })
    await client.wait(frame => frame.type === 'antigravity_session' && frame.state === 'failed')
    expect(lab.calls('session/resume')).toHaveLength(0)
    expect(lab.calls('session/prompt')).toHaveLength(1)
    expect((await lab.sessionService.getSessionLaunchInfo(sessionId))!.executionBinding).toEqual(original)
    const back = { ...other, epoch: 3, accountFingerprint: original.accountFingerprint, acpFlag: '--process-per-session' }
    expect(await port.publish(back)).toMatchObject({ ok: true })
    await client.open()
    expect(lab.calls('session/resume')).toHaveLength(1)
    await client.turn('hello')
    expect(await port.publish(back)).toMatchObject({ ok: true })
    expect(lab.host.hasSession(sessionId)).toBeTrue()
    expect(JSON.stringify(client.events)).not.toContain(original.accountFingerprint!)
  } finally {
    detach()
    expect(port.listenerCount('message')).toBe(0)
    await lab.close()
  }
}, 20_000)

test('an installation change fences a delayed opening before its native session can be committed', async () => {
  const lab = await startAcpWorkspace({ FIXTURE_LATE_SESSION_NEW_MS: '350' })
  const port = new Port()
  const detach = listenAntigravityRuntime(lab.host, () => {}, port)
  try {
    await port.publish(installation)
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    client.send({ type: 'open_antigravity' })
    for (let attempt = 0; attempt < 100; attempt++) {
      if (lab.calls('session/new').length) break
      await Bun.sleep(10)
    }
    expect(lab.calls('session/new')).toHaveLength(1)
    await port.publish({ ...installation, epoch: 1, executablePath: null, reason: 'installation' })
    await client.wait(frame => frame.type === 'antigravity_session' && frame.state === 'failed')
    expect(lab.host.hasSession(sessionId)).toBeFalse()
    expect((await lab.sessionService.getSessionLaunchInfo(sessionId))?.executionBinding).toBeUndefined()
    expect(lab.calls('session/prompt')).toHaveLength(0)
  } finally {
    detach()
    await lab.close()
  }
}, 12_000)
