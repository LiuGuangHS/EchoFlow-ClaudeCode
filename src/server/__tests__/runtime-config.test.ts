import { expect, spyOn, test } from 'bun:test'
import { startAcpWorkspace } from './acpWorkspace.js'

test('Antigravity switches actual model, effort and permissions across windows and resumes the confirmed binding', async () => {
  const lab = await startAcpWorkspace({ FIXTURE_CATALOG: '1' })
  const { host, client, calls, sessionService } = lab
  try {
    const { sessionId } = await sessionService.createSession(lab.home)
    const first = await client(sessionId)
    await first.open()
    const original = host.getSession(sessionId)
    const configuration = () => original.snapshot!.configuration!
    expect(configuration()).toMatchObject({
      model: { current: 'small' }, effort: { current: 'low' }, permissionMode: 'default',
    })
    const second = await client(sessionId)
    await second.wait(frame => frame.type === 'antigravity_session' && frame.state === 'active')
    const change = async (key: 'model' | 'effort', value: string, revision = configuration().revision, expected = 'applied') => {
      first.events.length = 0
      first.send({ type: 'set_antigravity_config', key, value, revision })
      await first.wait(frame => frame.type === 'antigravity_session' && frame.configStatus === expected)
    }
    const permission = async (mode: string) => {
      first.events.length = 0
      first.send({ type: 'set_permission_mode', mode })
      await first.wait(frame => frame.type === 'permission_mode_changed' && frame.mode === mode)
    }
    const old = configuration().revision
    await change('model', 'large')
    await second.wait(frame => frame.type === 'antigravity_session' && frame.modelId === 'large')
    expect(original.modelId).toBe('large')
    await change('model', 'small', old, 'failed')
    await change('effort', 'bogus', configuration().revision, 'failed')
    expect(calls('session/set_config_option')).toHaveLength(1)
    await change('effort', 'high')
    expect((await sessionService.getSessionLaunchInfo(sessionId))?.executionBinding).toMatchObject({
      modelId: 'large', reasoningEffort: 'high',
    })
    await permission('acceptEdits')
    expect(calls('session/set_config_option').at(-1)).toMatchObject({ configId: 'permissions', value: 'accept-edits' })
    first.events.length = 0
    first.send({ type: 'user_message', content: 'needs-approval' })
    const pending = await first.wait(frame => frame.type === 'permission_request')
    if (pending.type !== 'permission_request') throw new Error('Expected approval')
    await change('model', 'orchestrator', configuration().revision, 'deferred')
    expect(original.modelId).toBe('large')
    await permission('plan')
    expect(host.pendingApprovals(sessionId)).toHaveLength(1)
    second.send({ type: 'permission_response', requestId: pending.requestId, allowed: true })
    await first.wait(frame => frame.type === 'antigravity_session' && frame.modelId === 'orchestrator')
    expect(configuration().effort).toBeUndefined()
    expect(configuration().permissionMode).toBe('plan')
    expect(host.getSession(sessionId)).toBe(original)
    const saved = await sessionService.getSessionLaunchInfo(sessionId)
    expect(saved?.executionBinding?.reasoningEffort).toBeUndefined()
    expect(saved?.permissionMode).toBe('plan')
    await permission('bypassPermissions')
    expect(calls('session/set_config_option').at(-1)).toMatchObject({ configId: 'permissions', value: 'default' })
    await first.turn('needs-approval')
    expect(first.events.some(frame => frame.type === 'permission_request')).toBeFalse()
    expect(calls('permission/outcome').at(-1)).toMatchObject({ optionId: 'allow' })
    await first.turn('observed-plan')
    await first.wait(frame => frame.type === 'permission_mode_changed' && frame.mode === 'plan')
    expect(configuration().permissionMode).toBe('plan')
    expect(configuration().model?.current).toBe('orchestrator')
    expect(configuration().effort).toBeUndefined()
    await host.closeSession(sessionId, true)
    await first.open()
    expect(host.getSession(sessionId).snapshot?.configuration).toMatchObject({
      model: { current: 'orchestrator' }, permissionMode: 'plan',
    })
    expect(calls('session/new')).toHaveLength(1)
    expect(calls('session/resume')).toHaveLength(1)
    expect(calls('session/prompt')).toHaveLength(3)
  } finally {
    await lab.close()
  }
}, 30_000)

test('a native mode update retires virtual Turbo, which never submits a form', async () => {
  const lab = await startAcpWorkspace({ FIXTURE_CATALOG: '1' })
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const first = await lab.client(sessionId)
    await first.open()
    first.send({ type: 'set_permission_mode', mode: 'bypassPermissions' })
    await first.wait(frame => frame.type === 'permission_mode_changed' && frame.mode === 'bypassPermissions')
    first.send({ type: 'user_message', content: 'question' })
    const question = await first.wait(frame => frame.type === 'permission_request')
    if (question.type !== 'permission_request') throw new Error('Missing form')
    expect(question.toolName).toBe('AskUserQuestion')
    first.send({ type: 'permission_response', allowed: false, requestId: question.requestId })
    await first.wait(frame => frame.type === 'message_complete')
    await first.turn('current-mode')
    expect(lab.host.getSession(sessionId).snapshot?.configuration?.permissionMode).toBe('acceptEdits')
    await first.wait(frame => frame.type === 'permission_mode_changed' && frame.mode === 'acceptEdits')
    first.send({ type: 'user_message', content: 'needs-approval' })
    const prompt = await first.wait(frame => frame.type === 'permission_request')
    if (prompt.type !== 'permission_request') throw new Error('Missing approval')
    first.send({ type: 'permission_response', allowed: false, requestId: prompt.requestId })
    await first.wait(frame => frame.type === 'content_delta' && frame.text === 'denied')
  } finally {
    await lab.close()
  }
}, 20_000)

test('a confirmed model that failed to persist requires explicit resume of the last durable model', async () => {
  const lab = await startAcpWorkspace({ FIXTURE_CATALOG: '1' })
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const first = await lab.client(sessionId)
    await first.open()
    const revision = lab.host.getSession(sessionId).snapshot!.configuration!.revision
    const writer = spyOn(lab.sessionService, 'appendSessionMetadata').mockRejectedValueOnce(new Error('disk full'))
    try {
      first.send({ type: 'set_antigravity_config', key: 'model', value: 'large', revision })
      await first.wait(frame => frame.type === 'antigravity_session' && frame.configStatus === 'failed')
    } finally {
      writer.mockRestore()
    }
    expect(lab.host.hasSession(sessionId)).toBeFalse()
    expect((await lab.sessionService.getSessionLaunchInfo(sessionId))?.executionBinding?.modelId).toBe('small')
    await first.open()
    expect(lab.host.getSession(sessionId).modelId).toBe('small')
    expect(lab.calls('session/resume')).toHaveLength(1)
    expect(lab.calls('session/prompt')).toEqual([])
  } finally {
    await lab.close()
  }
}, 20_000)

test('a refused ACP change keeps the original model and independent side-chat binding', async () => {
  const lab = await startAcpWorkspace({ FIXTURE_CATALOG: '1', FIXTURE_REJECT_CONFIG_IDS: 'fixture-model' })
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const source = await lab.client(sessionId)
    await source.open()
    await source.turn('hello')
    const response = await lab.api(sessionId + '/side-chats', {})
    const { sessionId: id } = await response.json() as { sessionId: string }
    const side = await lab.client(id)
    await side.wait(frame => frame.type === 'antigravity_session' && frame.state === 'active')
    const active = lab.host.getSession(id)
    const change = async (key: string, value: string, expected: string) => {
      side.events.length = 0
      side.send({ type: 'set_antigravity_config', key, value, revision: active.snapshot!.configuration!.revision })
      await side.wait(frame => frame.type === 'antigravity_session' && frame.configStatus === expected)
    }
    await change('effort', 'high', 'applied')
    await change('model', 'large', 'failed')
    expect(active.modelId).toBe('small')
    expect(active.snapshot?.configuration?.effort?.current).toBe('high')
    expect(lab.host.getSession(sessionId).snapshot?.configuration?.effort?.current).toBe('low')
    expect((await lab.sessionService.getSessionLaunchInfo(id))?.executionBinding?.modelId).toBe('small')
    expect(await lab.sessionService.findSessionFile(id)).toBeNull()
  } finally {
    await lab.close()
  }
}, 20_000)
