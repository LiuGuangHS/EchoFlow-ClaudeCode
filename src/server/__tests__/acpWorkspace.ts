import { expect, spyOn } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createOfflineTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { createQualityGateSandbox } from '../../../scripts/quality-gate/sandbox.js'
import { createAntigravityDriver } from '../runtime/dshDriver.js'
import type { ServerMessage } from '../ws/events.js'

type Call = { method: string; params: Record<string, unknown> & { sessionId?: string; prompt?: Array<{ text?: string }> } }

export async function startAcpWorkspace(env: Record<string, string> = {}) {
  const original = { ...process.env }
  const fixture = join(import.meta.dir, '../runtime/__fixtures__/fixtureAcpAgent.ts')
  const sandbox = createQualityGateSandbox({
    label: 'acp-workspace', seedProviders: false,
    source: createOfflineTestEnvironment({}, original), sourceConfigDir: original.CLAUDE_CONFIG_DIR,
    envOverrides: { NODE_ENV: 'test', ECHOFLOW_LOCAL_ACCESS_TOKEN: 'fixture-desktop', ECHOFLOW_AGY_EXECUTABLE: fixture },
  })
  const restore = (values: NodeJS.ProcessEnv) => {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, values)
  }
  restore(sandbox.env)
  const sockets: WebSocket[] = []
  const service = await import('../serverRuntime.js')
  const { sessionService } = await import('../services/sessionService.js')
  const server = service.startServer(0, '127.0.0.1')
  const host = server.runtimeHost
  const marker = join(sandbox.home, 'acp.calls')
  const connect = host.connect.bind(host)
  const connection = spyOn(host, 'connect').mockImplementation(input => connect({
    ...input, env: {
      FIXTURE_CALLS_MARKER: marker,
      FIXTURE_AGENT_CAPABILITIES: JSON.stringify({ sessionCapabilities: { resume: {}, close: {} } }),
      ...env,
    },
  }))
  host.registerDriver(createAntigravityDriver({ resolveCommand: () => [process.execPath, fixture, 'acp', '--stdio'] }))
  const calls = (method: string) => !existsSync(marker) ? [] : readFileSync(marker, 'utf8').trim().split('\n')
    .map((line): Call => JSON.parse(line)).filter(call => call.method === method).map(call => call.params)

  async function api(route: string, body?: object, method = 'POST', local = true, signal?: AbortSignal) {
    return fetch('http://127.0.0.1:' + server.port + '/api/sessions/' + route, {
      method, body: body && JSON.stringify(body), signal,
      headers: { 'Content-Type': 'application/json', ...(local && { Authorization: 'Bearer fixture-desktop' }) },
    })
  }
  async function client(id: string, suggestions = false) {
    const socket = new WebSocket('ws://127.0.0.1:' + server.port + '/ws/' + id + '?localToken=fixture-desktop' +
      (suggestions ? '&suggestions=1' : ''))
    sockets.push(socket)
    const events: ServerMessage[] = []
    const send = (frame: object) => socket.send(JSON.stringify(frame))
    socket.onmessage = event => events.push(JSON.parse(String(event.data)))
    async function wait(predicate: (frame: ServerMessage) => boolean) {
      for (let attempt = 0; attempt < 500; attempt++) {
        const frame = events.find(predicate)
        if (frame) return frame
        const error = events.find(message => message.type === 'error')
        if (error) throw new Error(error.code + ': ' + error.message)
        await Bun.sleep(10)
      }
      throw new Error('Missing event after ' + events.map(event => event.type).join(','))
    }
    await wait(message => message.type === 'connected')
    const open = async () => {
      events.length = 0
      send({ type: 'open_antigravity' })
      await wait(frame => frame.type === 'antigravity_session' && frame.state === 'active')
    }
    const turn = async (content: string) => {
      events.length = 0
      send({ type: 'user_message', content })
      await wait(frame => frame.type === 'message_complete')
      await wait(frame => frame.type === 'status' && frame.state === 'idle')
      expect(events.filter(frame => frame.type === 'error')).toEqual([])
    }
    return { socket, events, send, wait, open, turn }
  }
  async function close() {
    for (const socket of sockets) socket.close()
    connection.mockRestore()
    try {
      await server.stop(true)
      await service.stopServerRuntimeForShutdown()
      expect(sandbox.detectUserStateMutations()).toEqual([])
    } finally {
      sandbox.cleanup()
      restore(original)
    }
  }
  return { home: sandbox.home, client, api, host, sessionService, calls, close }
}
