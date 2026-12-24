import { expect, test } from 'bun:test'
import { startAcpWorkspace } from './acpWorkspace.js'

test('AGY /compact streams compacting and boundary, persists reloadable boundary without raw user entry, and clears status on failure or cancel', async () => {
  const lab = await startAcpWorkspace()
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    await client.open()

    await client.turn('Build a small widget first')
    client.events.length = 0
    client.send({ type: 'user_message', content: '/compact' })
    await client.wait(frame => frame.type === 'message_complete')
    await client.wait(frame => frame.type === 'status' && frame.state === 'idle')

    const compactingIdx = client.events.findIndex(frame => frame.type === 'status' && frame.state === 'compacting')
    const boundaryIdx = client.events.findIndex(frame => frame.type === 'system_notification' && frame.subtype === 'compact_boundary')
    const completeIdx = client.events.findIndex(frame => frame.type === 'message_complete')
    expect(compactingIdx).toBeGreaterThanOrEqual(0)
    expect(boundaryIdx).toBeGreaterThan(compactingIdx)
    expect(completeIdx).toBeGreaterThan(boundaryIdx)
    expect(client.events.some(frame => frame.type === 'user_message_replay')).toBe(false)
    expect(client.events.some(frame => frame.type === 'content_delta')).toBe(false)
    expect(client.events.some(frame => frame.type === 'error')).toBe(false)

    const reloaded = await lab.sessionService.getSessionMessages(sessionId)
    expect(reloaded.some(message => message.type === 'system' && message.content === 'Conversation compacted')).toBe(true)
    expect(reloaded.some(message => message.type === 'user' && JSON.stringify(message.content).includes('/compact'))).toBe(false)
    const launch = await lab.sessionService.getSessionLaunchInfo(sessionId)
    const inspection = await (await lab.api(`${sessionId}/inspection?contextOnly=1&summaryOnly=1`, undefined, 'GET')).json() as {
      context?: { totalTokens?: number }
    }
    expect(launch?.workDir).toBeTruthy()
    expect(inspection.context?.totalTokens).toBe(4200)

    // Failed compact emits compacting then returns to idle with no boundary.
    client.events.length = 0
    client.send({ type: 'user_message', content: '/compact fail' })
    await client.wait(frame => frame.type === 'status' && frame.state === 'idle')
    expect(client.events.some(frame => frame.type === 'status' && frame.state === 'compacting')).toBe(true)
    expect(client.events.some(frame => frame.type === 'system_notification' && frame.subtype === 'compact_boundary')).toBe(false)

    const afterFail = await lab.sessionService.getSessionMessages(sessionId)
    expect(afterFail.filter(message => message.type === 'system' && message.content === 'Conversation compacted')).toHaveLength(1)

    // Normal AGY turn with streamed model output attaches timing to message_complete.
    client.events.length = 0
    client.send({ type: 'user_message', content: 'timing-script' })
    await client.wait(frame => frame.type === 'permission_request')
    const permission = client.events.find(frame => frame.type === 'permission_request') as { requestId: string }
    client.send({ type: 'permission_response', requestId: permission.requestId, allowed: true })
    const completed = await client.wait(frame => frame.type === 'message_complete') as Extract<typeof completed, { type: 'message_complete' }> & { timing?: { duration_api_ms?: number } }
    await client.wait(frame => frame.type === 'status' && frame.state === 'idle')
    expect(completed.timing?.duration_api_ms).toBeGreaterThan(0)
  } finally {
    await lab.close()
  }
}, 30_000)
