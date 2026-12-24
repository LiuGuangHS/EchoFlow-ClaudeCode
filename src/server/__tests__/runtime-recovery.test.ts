import { expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { startAcpWorkspace } from './acpWorkspace.js'

async function setup() {
  const lab = await startAcpWorkspace()
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    await client.open()
    const info = await lab.sessionService.getSessionLaunchInfo(sessionId)
    const log = () => readFile(info!.filePath, 'utf8')
    const prompts = () => lab.calls('session/prompt').map(call => call.prompt?.[0]?.text)
    return { lab, client, log, sessionId, prompts }
  } catch (error) {
    await lab.close()
    throw error
  }
}

test('rejected ACP requests resume the same native turn once and never replay the original payload as a new input', async () => {
  const { lab, client, log, prompts } = await setup()
  try {
    await client.turn('not-found')
    expect(client.events.filter(frame => frame.type === 'api_retry')).toMatchObject([{ attempt: 1, maxRetries: 2, errorStatus: 404 }])
    expect(client.events.filter(frame => frame.type === 'content_delta')).toMatchObject([{ text: 'Recovered' }])
    expect(client.events.filter(frame => frame.type === 'user_message_replay')).toHaveLength(1)
    expect(prompts()).toEqual(['not-found', 'Continue.'])
    expect(await log()).not.toContain('NOT_FOUND')
    expect(await log()).not.toContain('Continue.')
    await client.turn('document-warning')
    expect(client.events.some(frame => frame.type === 'api_retry')).toBeFalse()
    expect(await log()).toContain('Example:')
    await client.turn('capacity')
    expect(client.events.filter(frame => frame.type === 'api_retry')).toMatchObject([{ errorStatus: 503 }])
  } finally {
    await lab.close()
  }
}, 15_000)

test('quota, a confirmed side effect and exhausted retries settle as errors and leave the next explicit prompt usable', async () => {
  const { lab, client, prompts, log } = await setup()
  try {
    for (const [content, code, cost] of [
      ['quota', 'RUNTIME_QUOTA', 1], ['after-tool-failure', 'RUNTIME_TURN_INCOMPLETE', 1], ['always-fail', 'RUNTIME_REQUEST_FAILED', 3],
    ] as const) {
      client.events.length = 0
      const prior = prompts().length
      client.send({ type: 'user_message', content })
      const result = await client.wait(frame => frame.type === 'error' || frame.type === 'message_complete')
      expect(result).toMatchObject({ type: 'error', code, retryable: false })
      expect(prompts()).toHaveLength(prior + cost)
      expect(client.events.filter(frame => frame.type === 'api_retry')).toHaveLength(cost - 1)
    }
    expect(await log()).not.toContain('Individual quota reached')
    expect(await log()).not.toContain('NOT_FOUND')
    await client.turn('hello')
  } finally {
    await lab.close()
  }
}, 16_000)

test('cancel, user steering and an autonomous wake each retire a pending ACP retry', async () => {
  const { lab, client, prompts } = await setup()
  try {
    for (const command of ['cancel', 'guide', 'wake']) {
      client.events.length = 0
      client.send({ type: 'user_message', content: command === 'wake' ? 'wake-during-retry' : 'not-found' })
      const retry = await client.wait(frame => frame.type === 'api_retry' || frame.type === 'message_complete')
      expect(retry.type).toBe('api_retry')
      if (command === 'cancel') {
        client.send({ type: 'stop_generation' })
        await client.wait(frame => frame.type === 'status' && frame.state === 'idle')
      } else {
        if (command === 'guide') client.send({ type: 'user_message', content: 'guide-final' })
        await client.wait(frame => frame.type === 'message_complete')
        expect(client.events.filter(frame => frame.type === 'content_delta')).toMatchObject([
          { text: command === 'guide' ? 'Answer guide-final' : 'Engine resumed' },
        ])
      }
    }
    expect(prompts()).toEqual(['not-found', 'not-found', 'guide-final', 'wake-during-retry'])
    await client.turn('hello')
  } finally {
    await lab.close()
  }
}, 18_000)

test('a detached wake resumes after an explicit executor rejection with no additional product user message', async () => {
  const { lab, client, prompts } = await setup()
  try {
    await client.turn('detached-retry')
    await client.wait(frame => frame.type === 'runtime_turn' && frame.runtime.kind === 'turn.completed' && frame.runtime.origin === 'engine')
    expect(client.events.filter(frame => frame.type === 'api_retry')).toMatchObject([{ errorStatus: 500 }])
    expect(client.events.filter(frame => frame.type === 'content_delta')).toMatchObject([{ text: 'Recovered' }])
    expect(prompts()).toEqual(['detached-retry', 'Continue.'])
    expect(client.events.filter(frame => frame.type === 'user_message_replay')).toHaveLength(1)
  } finally {
    await lab.close()
  }
}, 15_000)

test('ACP totals include thought tokens exactly once, independent of the executor accounting shape', async () => {
  const { lab, client, log } = await setup()
  try {
    for (const mode of ['token-exclusive', 'token-inclusive']) {
      await client.turn(mode)
      const completed = client.events.find(frame => frame.type === 'runtime_turn' && frame.runtime.kind === 'turn.completed')
      expect(completed).toMatchObject({ runtime: { sessionUsage: { inputTokens: 1000, outputTokens: 300 } } })
    }
    expect((await log()).match(/"outputTokens":300/g)).toHaveLength(2)
  } finally {
    await lab.close()
  }
}, 15_000)
