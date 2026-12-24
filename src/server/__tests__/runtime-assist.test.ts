import { expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { startAcpWorkspace } from './acpWorkspace.js'

const options = { FIXTURE_CATALOG: '1', FIXTURE_ASSIST: '1',
  FIXTURE_AGENT_CAPABILITIES: JSON.stringify({ sessionCapabilities: { resume: {}, close: {} },
    _meta: { antigravity: { systemPrompt: { append: true } } } }) }

async function until(done: () => boolean) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (done()) return
    await Bun.sleep(10)
  }
  throw new Error('The fixture did not receive the expected RPC')
}

test('an AGY draft without an active session uses a private one-shot helper and validates input before dispatch', async () => {
  const lab = await startAcpWorkspace(options)
  try {
    const id = 'optimize-draft'
    for (const body of [{ text: '' }, { text: 'x'.repeat(64001) }, { text: 'abc', extra: 1 }, { text: 42 }]) {
      expect((await lab.api(id, body)).status).toBe(400)
    }
    expect((await lab.api(id, undefined, 'GET')).status).toBe(405)
    const response = await lab.api(id, { text: 'fix the page', providerId: 'antigravity-acp', modelId: 'large' })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ text: 'Revised with gemini-4-hydrogen/low' })
    expect(lab.calls('session/new')).toMatchObject([{ mcpServers: [] }])
    expect(lab.calls('session/prompt')).toHaveLength(1)
    expect(lab.calls('session/close')).toHaveLength(1)
    expect((await lab.api('missing/optimize-draft', { text: 'abc' })).status).toBe(404)
  } finally {
    await lab.close()
  }
}, 15_000)

test('suggestions and optimization reuse one isolated AGY helper and send only the new conversation since the last anchor', async () => {
  const lab = await startAcpWorkspace(options)
  try {
    const { SettingsService } = await import('../services/settingsService.js')
    const settings = new SettingsService()
    await settings.updateUserSettings({ nextPromptSuggestionsEnabled: true })
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId, true)
    const viewer = await lab.client(sessionId)
    await client.open()
    await client.turn('hello')
    await client.wait(frame => frame.type === 'prompt_suggestion' && frame.suggestion === 'run the tests')
    expect(viewer.events.some(frame => frame.type === 'prompt_suggestion')).toBeFalse()
    const route = sessionId + '/optimize-draft'
    const response = await lab.api(route, { text: 'reword my draft' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ text: 'Revised with gemini-4-hydrogen/low' })
    expect((await lab.api(route, { text: 'change identity', providerId: 'unrelated' })).status).toBe(400)
    await client.turn('report-cwd')
    await client.wait(frame => frame.type === 'prompt_suggestion')
    expect(lab.calls('session/new')).toHaveLength(2)
    const helper = lab.calls('session/prompt').filter(call => call.sessionId === 'agy-2')
    expect(helper).toHaveLength(3)
    expect(helper[0]?.prompt?.[0]?.text).toContain('hello from fixture')
    expect(helper[1]?.prompt?.[0]?.text).toContain('reword my draft')
    expect(helper[1]?.prompt?.[0]?.text).not.toContain('hello from fixture')
    expect(helper[2]?.prompt?.[0]?.text).toContain('report-cwd')
    expect(helper[2]?.prompt?.[0]?.text).not.toContain('hello from fixture')
    const info = await lab.sessionService.getSessionLaunchInfo(sessionId)
    const log = await readFile(info!.filePath, 'utf8')
    for (const forbidden of ['reword my draft', 'Revised with', 'run the tests', 'agy-2']) expect(log).not.toContain(forbidden)
    expect(client.events.some(frame => frame.type === 'content_delta' && frame.text === 'run the tests')).toBeFalse()
    await settings.updateUserSettings({ nextPromptSuggestionsEnabled: false })
    await client.turn('hello')
    await lab.host.closeSession(sessionId, true)
    expect(lab.calls('session/prompt')).toHaveLength(6)
    expect(lab.calls('session/close').map(call => call.sessionId).sort()).toEqual(['agy-1', 'agy-2'])
  } finally {
    await lab.close()
  }
}, 18_000)

test('optimization cancels a suggestion, rejects duplicate requests and discards a cancelled helper without touching the main turn', async () => {
  const lab = await startAcpWorkspace({ ...options, FIXTURE_ASSIST: 'slow' })
  try {
    const { SettingsService } = await import('../services/settingsService.js')
    await new SettingsService().updateUserSettings({ nextPromptSuggestionsEnabled: true })
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId, true)
    await client.open()
    await client.turn('hello')
    await until(() => lab.calls('session/prompt').length === 2)
    const route = sessionId + '/optimize-draft'
    const controller = new AbortController()
    const pending = lab.api(route, { text: 'wait-for-cancel' }, 'POST', true, controller.signal).catch(() => null)
    try {
      await until(() => lab.calls('session/prompt').length === 3)
      expect((await lab.api(route, { text: 'duplicate' })).status).toBe(409)
    } finally {
      controller.abort()
      await pending
    }
    await until(() => lab.calls('session/close').length === 2)
    expect(lab.calls('session/cancel').map(call => call.sessionId)).toEqual(['agy-2', 'agy-3'])
    expect((await lab.api(route, { text: 'retry manually' })).status).toBe(200)
    expect(lab.host.getSession(sessionId).nativeSessionId).toBe('agy-1')
    expect(client.events.some(frame => frame.type === 'prompt_suggestion')).toBeFalse()
  } finally {
    await lab.close()
  }
}, 18_000)

test('disabling suggestions cancels a running helper and leaves explicit draft optimization available', async () => {
  const lab = await startAcpWorkspace({ ...options, FIXTURE_ASSIST: 'slow' })
  try {
    const { SettingsService } = await import('../services/settingsService.js')
    const settings = new SettingsService()
    await settings.updateUserSettings({ nextPromptSuggestionsEnabled: true })
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId, true)
    await client.open()
    await client.turn('hello')
    await until(() => lab.calls('session/prompt').length === 2)
    await settings.updateUserSettings({ nextPromptSuggestionsEnabled: false })
    await until(() => lab.calls('session/close').length === 1)
    expect(lab.calls('session/cancel')).toMatchObject([{ sessionId: 'agy-2' }])
    expect((await lab.api(sessionId + '/optimize-draft', { text: 'improve this' })).status).toBe(200)
    expect(client.events.some(frame => frame.type === 'prompt_suggestion')).toBeFalse()
    expect(lab.host.getSession(sessionId).nativeSessionId).toBe('agy-1')
  } finally {
    await lab.close()
  }
}, 15_000)

test('the assistant rejects all tools, denies permission and never lands an approval or its response on the parent', async () => {
  const lab = await startAcpWorkspace(options)
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    await client.open()
    const route = sessionId + '/optimize-draft'
    for (const text of ['request-a-tool', 'start-a-tool']) {
      const failed = await lab.api(route, { text })
      expect(failed.status).toBe(502)
      expect(await failed.text()).not.toContain('unsafe answer')
    }
    expect(lab.calls('assistant/outcome')).toEqual([{ outcome: 'cancelled' }])
    expect(client.events.some(frame => frame.type === 'permission_request' || frame.type === 'tool_use_complete')).toBeFalse()
    expect(lab.calls('session/close').map(call => call.sessionId)).toEqual(['agy-2', 'agy-3'])
    await client.turn('hello')
  } finally {
    await lab.close()
  }
}, 15_000)

test('explicit assistant model quota cools it down and selects the bound model on the same account', async () => {
  const lab = await startAcpWorkspace({ ...options, FIXTURE_ASSIST: 'quota' })
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    await client.open()
    const route = sessionId + '/optimize-draft'
    for (const text of ['first', 'second']) {
      const response = await lab.api(route, { text })
      expect(await response.json()).toEqual({ text: 'Revised with small/low' })
    }
    expect(lab.calls('session/prompt').map(call => call.sessionId)).toEqual(['agy-2', 'agy-3', 'agy-3'])
    expect(lab.calls('session/new')).toHaveLength(3)
  } finally {
    await lab.close()
  }
}, 15_000)

test('plan mode prevents suggestions and closing the last subscriber cancels a pending suggestion on its own session', async () => {
  const lab = await startAcpWorkspace({ ...options, FIXTURE_ASSIST: 'slow' })
  try {
    const { SettingsService } = await import('../services/settingsService.js')
    await new SettingsService().updateUserSettings({ nextPromptSuggestionsEnabled: true })
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId, true)
    await client.open()
    client.send({ type: 'set_permission_mode', mode: 'plan' })
    await client.wait(frame => frame.type === 'permission_mode_changed' && frame.mode === 'plan')
    await client.turn('hello')
    client.send({ type: 'set_permission_mode', mode: 'default' })
    await client.wait(frame => frame.type === 'permission_mode_changed' && frame.mode === 'default')
    expect(lab.calls('session/new')).toHaveLength(1)
    await client.turn('hello')
    await until(() => lab.calls('session/prompt').length === 3)
    client.socket.close()
    await until(() => lab.calls('session/close').length > 0)
    expect(lab.calls('session/cancel')).toEqual([{ sessionId: 'agy-2' }])
    expect(lab.host.hasSession(sessionId)).toBeTrue()
  } finally {
    await lab.close()
  }
}, 15_000)

test('a mismatched helper account never sees a draft, a prompt or the conversation', async () => {
  const lab = await startAcpWorkspace({ ...options, FIXTURE_ASSIST: 'mismatch' })
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    await client.open()
    const response = await lab.api(sessionId + '/optimize-draft', { text: 'user private' })
    expect(response.status).toBe(409)
    expect(lab.calls('session/prompt')).toHaveLength(0)
    expect(lab.calls('session/close')).toEqual([{ sessionId: 'agy-2' }])
  } finally {
    await lab.close()
  }
}, 15_000)
