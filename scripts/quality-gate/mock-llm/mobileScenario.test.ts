import { expect, test } from 'bun:test'
import { ApiClient } from '../../../mobile/src/core/client'
import { startLocalRuntimeTest, type LocalRuntimeConnection, type LocalRuntimeTestState } from './mobileScenario'
import type { SocketLike } from '../../../mobile/src/core/sessionTransport'

const connection: LocalRuntimeConnection = {
  instanceId: 'test-core', port: 3456, credential: 'fixture-token',
  workDir: '/tmp/project', providerId: 'offline',
}
const model = { providerId: connection.providerId, modelId: 'mock-model' }
const input = { file_path: '/tmp/project/tasks.md', content: '# 待办清单\n\n- [ ] 确认本机运行\n' }
const approval = { type: 'permission_request', requestId: 'write', toolName: 'Write', input }
const complete = { type: 'message_complete', usage: { input_tokens: 1, output_tokens: 2 } }

function fixture(result: unknown, instanceId = connection.instanceId) {
  const requests: string[] = []
  const sent: Record<string, unknown>[] = []
  const states: LocalRuntimeTestState[] = []
  const socket: SocketLike = {
    readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null,
    send(data) { sent.push(JSON.parse(data)) },
    close() { this.readyState = 3 },
  }
  const host = { id: 'local-test-core', name: '此手机', auth: 'lan' as const, url: 'http://127.0.0.1:3456' }
  const client = new ApiClient(host, connection.credential, {
    localInstanceId: connection.instanceId,
    async fetch(url, init) {
      const path = new URL(url).pathname
      requests.push(init.method + ' ' + path)
      if (path === '/api/status') return Response.json({ status: 'ok', instanceId })
      if (path === '/api/sessions') {
        expect(JSON.parse(String(init.body))).toMatchObject({ workDir: connection.workDir, permissionMode: 'default' })
        return Response.json({ sessionId: 'session' })
      }
      return Response.json({ messages: [] })
    },
  })
  const run = startLocalRuntimeTest(connection, {
    async inspect() {
      requests.push('inspect')
      return result as { exists: boolean; matches: boolean }
    },
    client,
    socketFactory({ url, headers }) {
      expect(headers?.Authorization).toBe('Bearer fixture-token')
      expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:3456\/ws\/session\?media=ref&stream=[\w-]{22}$/)
      return socket
    },
    random: crypto,
    onState: state => states.push(state),
  })
  let seq = 0
  function receive(event: object) {
    socket.onmessage?.({ data: JSON.stringify({ seq: ++seq, ...event }) })
  }
  async function ready() {
    await Bun.sleep(0)
    expect(requests.slice(0, 2)).toEqual(['GET /api/status', 'POST /api/sessions'])
    socket.onopen!()
    receive({ type: 'stream_attached', v: 1, stream: 'fixture', epoch: 'one', resumed: false, next: 1, last: 0, cack: 0 })
    receive({ type: 'connected', sessionId: 'session' })
    receive({ type: 'session_state', turnState: 'idle', activeBackgroundTaskIds: [] })
    await Bun.sleep(0)
    expect(sent.map(m => m.type)).toEqual(['sync_state'])
    receive({ type: 'permission_requests_snapshot', toolRequestIds: [], computerUseRequestIds: [], turnActive: false })
    expect(sent.at(-1)).toMatchObject({ type: 'set_runtime_config', ...model })
  }
  return { run, states, sent, requests, receive, ready, socket }
}

for (const action of ['allow', 'deny'] as const) {
  test(`local ${action} sends one request after model confirmation and checks the file after message_complete`, async () => {
    const allowed = action === 'allow'
    const result = { exists: allowed, matches: allowed }
    const { run, states, sent, requests, receive, ready, socket } = fixture(result)
    try {
      await ready()
      expect(run.decide(action)).toBe(false)
      receive({ type: 'runtime_config_applied', ...model })
      receive({ type: 'runtime_config_applied', ...model })
      expect(sent.filter(m => m.type === 'user_message')).toMatchObject([{ content: '请把待办清单写入 tasks.md' }])
      receive({ type: 'content_start', blockType: 'text' })
      receive({ type: 'content_delta', text: '准备写入' })
      receive(approval)
      expect(states.at(-1)).toMatchObject({ phase: 'approval', request: approval })
      expect(states.at(-1)?.chat?.items.at(-1)?.text).toBe('准备写入')
      expect(run.decide(action)).toBe(true)
      expect(run.decide(action)).toBe(false)
      expect(sent.filter(m => m.type === 'permission_response')).toMatchObject([{ requestId: 'write', allowed }])
      expect(sent.at(-1)).not.toHaveProperty('rule')
      receive({ type: 'permission_resolved', requestId: 'write', permissionType: 'tool', allowed })
      receive({ type: 'status', state: 'idle' })
      expect(requests).not.toContain('inspect')
      receive(complete)
      await Bun.sleep(0)
      expect(states.at(-1)).toMatchObject({ phase: 'done', result })
      expect(requests.filter(path => path === 'inspect')).toEqual(['inspect'])
    } finally {
      run.dispose()
    }
    expect(socket.readyState).toBe(3)
  })
}

test('failed verification and disposal during verification both prevent session creation', async () => {
  const failed = fixture(null, 'wrong-instance')
  const cancelled = fixture(null)
  cancelled.run.dispose()
  await Bun.sleep(0)
  expect(failed.states.at(-1)?.phase).toBe('failed')
  expect(JSON.stringify(failed.states)).not.toContain(connection.credential)
  expect(failed.requests).toEqual(['GET /api/status'])
  expect(cancelled.requests).toEqual(['GET /api/status'])
  failed.run.dispose()
})

test('disposing during file verification suppresses late success and closes the stream', async () => {
  const { run, states, socket, receive, ready } = fixture({ exists: true, matches: true })
  try {
    await ready()
    receive({ type: 'runtime_config_applied', ...model })
    receive(approval)
    expect(run.decide('allow')).toBe(true)
    receive({ type: 'permission_resolved', requestId: 'write', permissionType: 'tool' })
    receive(complete)
    run.dispose()
    await Bun.sleep(0)
    expect(states.at(-1)?.phase).toBe('checking')
    expect(socket.readyState).toBe(3)
  } finally {
    run.dispose()
  }
})

test('another model or file never receives the test message or an approval', async () => {
  for (const wrongModel of [true, false]) {
    const { run, states, sent, receive, ready } = fixture(null)
    try {
      await ready()
      receive({ type: 'runtime_config_applied', ...model, modelId: wrongModel ? 'other' : model.modelId })
      if (wrongModel) expect(sent.some(m => m.type === 'user_message')).toBe(false)
      else receive({ ...approval, input: { ...input, file_path: '/other/tasks.md' } })
      expect(states.at(-1)?.phase).toBe('failed')
      expect(run.decide('allow')).toBe(false)
    } finally {
      run.dispose()
    }
  }
})

test('a completion alone, wrong contents, a file after denial and a malformed result all fail', async () => {
  for (const [decision, result] of [
    [null, { exists: true, matches: true }],
    ['allow', { exists: true, matches: false }],
    ['deny', { exists: true, matches: true }],
    ['deny', {}],
  ] as const) {
    const { run, states, receive, ready } = fixture(result)
    try {
      await ready()
      receive({ type: 'runtime_config_applied', ...model })
      if (decision) {
        receive(approval)
        run.decide(decision)
        receive({ type: 'permission_resolved', requestId: 'write', permissionType: 'tool' })
      }
      receive(complete)
      await Bun.sleep(0)
      expect(states.at(-1)?.phase).toBe('failed')
    } finally {
      run.dispose()
    }
  }
})
