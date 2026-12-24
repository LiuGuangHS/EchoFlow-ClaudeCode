import { expect, spyOn, test } from 'bun:test'
import { ConversationService, ControlRequestOutcomeUnknownError } from './conversationService.js'
import { hahaOAuthService } from './hahaOAuthService.js'

type Frame = {
  type: string
  request_id: string
  request: { subtype: string; request_id: string; prompt?: string }
}

function fixture() {
  const service = new ConversationService()
  const frames: Frame[] = []
  const sent = Promise.withResolvers<void>()
  const socket = { send(line: string) { frames.push(JSON.parse(line)); sent.resolve() } }
  const owner = {
    sdkSocket: socket as typeof socket | null, startupPending: false, proc: { exitCode: null },
    outputCallbacks: [] as ((message: unknown) => void)[], pendingOutbound: [], pendingControlRequests: new Map(),
    sdkMessages: [], pendingPermissionRequests: new Map(),
  }
  const { sessions } = service as unknown as { sessions: Map<string, typeof owner> }
  sessions.set('live', owner)
  return { service, owner, frames, sent: sent.promise, sessions }
}

test('prompt control requires a started CLI and a live SDK socket without buffering', async () => {
  const { service, owner, frames } = fixture()
  const run = (id: string) => service.requestPromptOptimization(id, 'draft', new AbortController().signal)
  await expect(run('missing')).rejects.toMatchObject({ statusCode: 409 })
  owner.startupPending = true
  await expect(run('live')).rejects.toMatchObject({ statusCode: 409 })
  owner.startupPending = false
  owner.sdkSocket = null
  await expect(run('live')).rejects.toMatchObject({ statusCode: 409 })
  expect(frames).toEqual([])
  expect(owner.pendingOutbound).toEqual([])
  expect(owner.outputCallbacks).toHaveLength(0)
})

test('draft control responses, errors, late replies and cancellation acks are private to the caller', async () => {
  const { service, owner, frames, sent } = fixture()
  const observed: unknown[] = []
  owner.outputCallbacks.push(msg => { observed.push(msg) })
  const controller = new AbortController()
  const pending = service.requestPromptOptimization('live', 'private', controller.signal).catch(reason => reason)
  await sent
  const reply = (index: number, fields: object) => service.handleSdkPayload('live', JSON.stringify({
    type: 'control_response', response: { ...fields, request_id: frames[index]!.request_id },
  }))
  controller.abort()
  expect(await pending).toMatchObject({ name: 'AbortError' })
  reply(0, { subtype: 'success', response: { optimizedPrompt: 'private draft' } })
  reply(0, { subtype: 'error', error: 'late failure' })
  reply(1, { subtype: 'success', response: { cancelled: true } })
  const next = service.requestPromptOptimization('live', 'new', new AbortController().signal)
  await Promise.resolve()
  reply(2, { subtype: 'error', error: 'specific rejection' })
  await expect(next).rejects.toThrow('specific rejection')
  expect(owner.sdkMessages).toEqual([])
  expect(observed).toEqual([])
  expect(owner.pendingControlRequests.size).toBe(0)
  expect(owner.outputCallbacks).toHaveLength(1)
  const regular = { type: 'control_response', response: { request_id: 'regular', subtype: 'success', response: {} } }
  service.handleSdkPayload('live', JSON.stringify(regular))
  expect(observed).toEqual([regular])
})

test.each(['detach', 'replace'])('losing the original socket ends the draft as outcome unknown (%s)', async kind => {
  const { service, owner, frames, sent } = fixture()
  const controller = new AbortController()
  const pending = service.requestPromptOptimization('live', 'private', controller.signal).catch(reason => reason)
  await sent
  const replacement: string[] = []
  if (kind === 'detach') service.detachSdkConnection('live', owner.sdkSocket!)
  service.attachSdkConnection('live', { send(line) { replacement.push(line) } })
  try {
    expect(owner.pendingControlRequests.size).toBe(0)
    expect(await pending).toBeInstanceOf(ControlRequestOutcomeUnknownError)
    expect(frames).toHaveLength(1)
    expect(replacement).toEqual([])
    expect(owner.pendingOutbound).toEqual([])
  } finally {
    controller.abort()
    await pending
  }
})

test('the official launcher requires a managed login and ignores an inherited CLI override', async () => {
  const service = new ConversationService()
  const original = process.env.CLAUDE_CLI_PATH
  const token = spyOn(hahaOAuthService, 'ensureFreshAccessToken').mockResolvedValueOnce(null).mockResolvedValue('fixture-token')
  const account = spyOn(hahaOAuthService, 'getAccountUuid').mockResolvedValue('fixture-account')
  try {
    process.env.CLAUDE_CLI_PATH = '/tmp/unrelated.js'
    await expect(service.preparePromptOptimizeCli()).rejects.toMatchObject({ statusCode: 401 })
    const launch = await service.preparePromptOptimizeCli()
    expect(launch.env).toMatchObject({
      CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_OAUTH_TOKEN: 'fixture-token',
      CLAUDE_CODE_ACCOUNT_UUID: 'fixture-account',
    })
    expect(launch.command).not.toContain('/tmp/unrelated.js')
    expect(launch.command.join(' ')).not.toContain('fixture-token')
    expect(account).toHaveBeenCalledTimes(1)
  } finally {
    token.mockRestore()
    account.mockRestore()
    if (original === undefined) delete process.env.CLAUDE_CLI_PATH
    else process.env.CLAUDE_CLI_PATH = original
  }
})

test('uses only the optimization control and matches the response to its outer id', async () => {
  const { service, owner, frames, sent } = fixture()
  const result = service.requestPromptOptimization('live', 'keep @login.ts', new AbortController().signal)
  await sent
  const frame = frames[0]!
  expect(frame.type).toBe('control_request')
  expect(frame.request).toEqual({ subtype: 'optimize_prompt', request_id: expect.any(String), prompt: 'keep @login.ts' })
  expect(frame.request.request_id).not.toBe(frame.request_id)
  const reply = (id: string, text: string) => service.handleSdkPayload('live', JSON.stringify({
    type: 'control_response', response: { subtype: 'success', request_id: id, response: { optimizedPrompt: text } },
  }))
  reply('foreign', 'not this one')
  reply(frame.request_id, 'fixed')
  expect(await result).toBe('fixed')
  expect(frames).toHaveLength(1)
  expect(owner.pendingControlRequests.size).toBe(0)
  expect(owner.outputCallbacks).toHaveLength(0)
})

test('a matching id without a successful control response cannot supply draft text', async () => {
  const { service, owner, frames, sent } = fixture()
  const pending = service.requestPromptOptimization('live', 'draft', new AbortController().signal)
  await sent
  service.handleSdkPayload('live', JSON.stringify({
    type: 'control_response', response: {
      subtype: 'unknown', request_id: frames[0]!.request_id, response: { optimizedPrompt: 'unconfirmed' },
    },
  }))
  await expect(pending).rejects.toThrow('Invalid draft control response')
  expect(owner.sdkMessages).toEqual([])
  expect(owner.pendingControlRequests.size).toBe(0)
  expect(frames).toHaveLength(1)
})

test.each(['same', 'replaced', 'detached'])('cancel reaches only its original owner (%s)', async kind => {
  const { service, owner, frames, sent, sessions } = fixture()
  const controller = new AbortController()
  const result = service.requestPromptOptimization('live', 'cancel this', controller.signal).catch(error => error)
  await sent
  if (kind === 'replaced') sessions.set('live', { ...owner })
  if (kind === 'detached') owner.sdkSocket = null
  controller.abort()
  expect(await result).toMatchObject({ name: 'AbortError' })
  expect(frames.map(frame => frame.request.subtype)).toEqual(kind === 'same'
    ? ['optimize_prompt', 'cancel_optimize_prompt'] : ['optimize_prompt'])
  if (kind === 'same') expect(frames[1]!.request.request_id).toBe(frames[0]!.request.request_id)
  expect(owner.pendingControlRequests.size).toBe(0)
  expect(owner.outputCallbacks).toHaveLength(0)
  expect(owner.pendingOutbound).toEqual([])
})
