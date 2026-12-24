import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openRemoteWorkspace } from '../../../desktop/electron/services/remoteWorkspaceView.js'
import { REMOTE_HOST_HEADER, REMOTE_PROTOCOL_HEADER } from '../services/remoteHostProtocol.js'
import type { ServerMessage } from '../ws/events.js'
import { startAcpWorkspace } from './acpWorkspace.js'

const BunSocket = WebSocket as typeof WebSocket & { new(url: string, options: Bun.WebSocketOptions): WebSocket }
const origin = 'https://paired.example.test'

async function pairDesktop(lab: Awaited<ReturnType<typeof startAcpWorkspace>>, sessionId: string) {
  const summary = await lab.api(sessionId + '/summary', undefined, 'GET')
  expect(summary.status).toBe(200)
  const base = new URL(summary.url).origin
  const local = (path: string, body?: object, method = body ? 'POST' : 'GET') => fetch(base + '/api/' + path, {
    method, headers: { Authorization: 'Bearer fixture-desktop', 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  const { port } = await (await local('public-access/enable', { publicUrl: origin })).json() as { port: number }
  const gateway = 'http://127.0.0.1:' + port
  const pair = (action: string, input: object) => fetch(gateway + '/api/public-access/' + action, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
  async function approve(clientType: 'native' | 'browser') {
    const { secret } = await (await local('public-access/pairing', {})).json() as { secret: string }
    const claim = await (await pair('pair', { name: 'Paired ' + clientType, clientType, secret })).json() as { id: string; claimSecret: string }
    expect((await local('public-access/approve', { id: claim.id })).ok).toBe(true)
    return pair('claim', claim)
  }
  const { token, deviceId } = await (await approve('native')).json() as { token: string; deviceId: string }
  return { gateway, token, deviceId, local, approve }
}

// Exercise both production webRequest hooks. Only the Electron surface and the HTTPS tunnel are simulated.
function openGuest(gateway: string, token: string) {
  type Details = { url: string; resourceType: string; webContentsId: number; requestHeaders: Record<string, string> }
  type Hook = (request: Details, done: (response: { cancel?: boolean; requestHeaders?: Record<string, string> }) => void) => void
  let before: Hook
  let authorize: Hook
  let address = ''
  const session = Object.assign(new EventEmitter(), {
    webRequest: {
      onBeforeRequest(fn: Hook) { before = fn },
      onBeforeSendHeaders(fn: Hook) { authorize = fn },
      onCompleted() {},
    },
    setPermissionCheckHandler() {}, setPermissionRequestHandler() {},
    async closeAllConnections() {}, async clearStorageData() {},
  })
  const webContents = Object.assign(new EventEmitter(), {
    id: 24, session, isDestroyed: () => false, setWindowOpenHandler() {}, close() {},
    async loadURL(url: string) { address = url },
  })
  const owner = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, contentView: { addChildView() {}, removeChildView() {} },
  })
  const view = openRemoteWorkspace(owner as never, () => ({ webContents, setVisible() {} }) as never,
    origin, token, () => {}, () => {})
  function headers(path: string, resourceType: 'mainFrame' | 'xhr' | 'webSocket', method = 'GET') {
    const socket = resourceType === 'webSocket'
    const url = (socket ? origin.replace('https:', 'wss:') : origin) + path
    const details = {
      url, method, resourceType, webContentsId: webContents.id,
      requestHeaders: {
        'Sec-Fetch-Site': 'same-origin', Cookie: 'stale-fixture', authorization: 'Bearer fixture-desktop',
        ...((socket || method !== 'GET') && { Origin: origin }),
        ...(method !== 'GET' && { 'Content-Type': 'application/json' }),
      },
    }
    let outgoing: Record<string, string> | undefined
    before(details, result => {
      if (!result.cancel) authorize(details, sent => { outgoing = sent.requestHeaders })
    })
    if (!outgoing) throw new Error('Guest request denied ' + path)
    return outgoing
  }
  return {
    address, close: view.close,
    get: (path: string) => fetch(gateway + path, { headers: headers(path, path === '/remote' ? 'mainFrame' : 'xhr') }),
    put: (path: string, data: object) => fetch(gateway + path, {
      method: 'PUT', headers: headers(path, 'xhr', 'PUT'), body: JSON.stringify(data),
    }),
    socket: (path: string) => new BunSocket(gateway.replace('http:', 'ws:') + path, { headers: headers(path, 'webSocket') }),
  }
}

test('the deployed H5 and native host routes share a grant, leaving local control and the original ACP owner on the desktop', async () => {
  const lab = await startAcpWorkspace({ FIXTURE_CATALOG: '1' })
  let view: ReturnType<typeof openGuest> | undefined
  let ws: WebSocket | undefined
  try {
    const dist = join(lab.home, 'h5')
    mkdirSync(dist)
    process.env.CLAUDE_H5_DIST_DIR = dist
    writeFileSync(join(dist, 'index.html'), '<main>Remote workspace fixture</main>')
    const project = join(lab.home, 'fixture-project')
    mkdirSync(project)
    execFileSync('git', ['init', '-q'], { cwd: project, env: { PATH: process.env.PATH, HOME: lab.home, GIT_CONFIG_NOSYSTEM: '1' } })
    writeFileSync(join(project, 'new.txt'), 'modified fixture')
    const { sessionId } = await lab.sessionService.createSession(project)
    const desktop = await lab.client(sessionId)
    await desktop.open()
    const owner = lab.host.getSession(sessionId)
    const { gateway, token, deviceId, local, approve } = await pairDesktop(lab, sessionId)
    const headers = { Origin: origin, Authorization: 'Bearer ' + token }
    view = openGuest(gateway, token)
    expect(view.address).toBe(origin + '/remote')
    const guest = view.get
    const native = (path: string, hostId?: string, body?: object) => fetch(gateway + '/api/remote-host' + path, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: {
        ...headers, [REMOTE_PROTOCOL_HEADER]: '1', ...(hostId && { [REMOTE_HOST_HEADER]: hostId }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
    })
    expect((await fetch(gateway + '/api/remote-host', { headers })).status).toBe(426)
    const hello = await (await native('')).json() as { hostId: string }
    expect(hello).toMatchObject({ deviceId, capabilities: { localRuntimeControl: false, login: false, extensions: false } })
    expect(await (await guest('/remote')).text()).toContain('Remote workspace fixture')
    expect(await (await guest('/health')).json()).toMatchObject({ status: 'ok' })
    expect(await (await guest('/api/public-access/session')).json()).toMatchObject({ authenticated: true })
    expect((await guest('/api/settings/user')).ok).toBe(true)
    expect((await view.put('/api/settings/user', { chatSendBehavior: 'modifierEnter' })).ok).toBe(true)
    expect((await view.put('/api/settings/user', { skipAutoPermissionPrompt: true })).status).toBe(400)
    expect(await (await guest('/api/settings/user')).json()).toMatchObject({ chatSendBehavior: 'modifierEnter' })
    expect((await guest('/api/sessions/' + sessionId + '/summary')).ok).toBe(true)
    const cookie = (await approve('browser')).headers.get('Set-Cookie')!.split(';')[0]!
    const browser = (path: string) => fetch(gateway + path, { headers: { Cookie: cookie, [REMOTE_PROTOCOL_HEADER]: '1' } })
    expect((await browser('/api/sessions/' + sessionId + '/summary')).ok).toBe(true)
    expect((await browser('/api/remote-host')).status).toBe(403)
    const workspace = await (await native('/workspace', hello.hostId)).json() as { items: unknown[] }
    expect(workspace.items).toContainEqual(expect.objectContaining({
      sessionId, directory: project, engine: 'antigravity', model: 'small', changedFiles: 1,
    }))
    expect((await guest('/api/browser-use')).status).toBe(403)
    expect((await native('/grants', hello.hostId)).status).toBe(403)
    expect((await native('/sync/export', hello.hostId)).status).toBe(403)
    expect((await native('/im', hello.hostId)).status).toBe(403)
    expect((await native('/login/start', hello.hostId, { provider: 'claude', port: 12345 })).status).toBe(403)
    expect((await local('remote-host/sync/export')).ok).toBe(true)
    const skill = { kind: 'skill', name: 'fixture-skill', data: '# Fixture' }
    const preview = async () => (await native('/sync/preview', hello.hostId, skill)).json()
    expect(await preview()).toEqual({ status: 'unsupported' })
    const change = { deviceId, grant: 'extensions', enabled: true }
    expect((await local('remote-host/grants', change, 'PUT')).ok).toBe(true)
    expect(await (await native('', hello.hostId)).json()).toMatchObject({ capabilities: { login: false, extensions: true } })
    expect(await preview()).toEqual({ status: 'ready' })
    expect((await local('remote-host/grants', { ...change, enabled: false }, 'PUT')).ok).toBe(true)
    expect(await preview()).toEqual({ status: 'unsupported' })
    const socket = view.socket('/ws/' + sessionId + '?suggestions=1')
    ws = socket
    const received: ServerMessage[] = []
    socket.onmessage = event => received.push(JSON.parse(String(event.data)))
    const waitFor = async (predicate: (message: ServerMessage) => boolean) => {
      for (let i = 0; i < 500; i++) {
        const frame = received.find(predicate)
        if (frame) return frame
        await Bun.sleep(10)
      }
      throw new Error('Missing remote event after ' + received.map(item => item.type).join(','))
    }
    const state = await waitFor(frame => frame.type === 'antigravity_session' && frame.state === 'active')
    expect(state).toMatchObject({ modelId: 'small', canConfigure: false })
    expect(state).not.toHaveProperty('workDir')
    socket.send(JSON.stringify({
      type: 'set_antigravity_config', key: 'model', value: 'large', revision: owner.snapshot!.configuration!.revision,
    }))
    await waitFor(frame => frame.type === 'antigravity_session' && frame.configStatus === 'failed')
    socket.send(JSON.stringify({ type: 'open_antigravity' }))
    await waitFor(frame => frame.type === 'antigravity_session' && frame.state === 'failed')
    socket.send(JSON.stringify({ type: 'sync_state' }))
    await waitFor(frame => frame.type === 'session_state')
    expect(owner.modelId).toBe('small')
    expect(lab.calls('session/set_config_option')).toHaveLength(0)
    const closed = new Promise<number>(resolve => { socket.onclose = event => resolve(event.code) })
    expect((await local('public-access/revoke', { id: deviceId })).ok).toBe(true)
    expect(await closed).toBe(1008)
    expect((await native('', hello.hostId)).status).toBe(401)
    expect(await (await guest('/api/public-access/session')).json()).toEqual({ authenticated: false })
    expect((await guest('/api/sessions/' + sessionId + '/summary')).status).toBe(401)
    expect((await browser('/api/sessions/' + sessionId + '/summary')).ok).toBe(true)
    expect(await (await local('remote-host/grants')).json()).toEqual({ devices: [] })
    expect(lab.host.getSession(sessionId)).toBe(owner)
    await desktop.turn('current-mode')
    expect(lab.calls('session/prompt')).toHaveLength(1)
  } finally {
    ws?.close()
    view?.close()
    await lab.close()
  }
}, 30_000)

test('a paired remote workspace cannot select a local CLI runtime on a new session', async () => {
  const lab = await startAcpWorkspace()
  let view: ReturnType<typeof openGuest> | undefined
  let ws: WebSocket | undefined
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const before = await lab.sessionService.getSessionLaunchInfo(sessionId)
    const { gateway, token } = await pairDesktop(lab, sessionId)
    view = openGuest(gateway, token)
    const socket = view.socket('/ws/' + sessionId)
    ws = socket
    const decision = await new Promise<ServerMessage>((resolve, reject) => {
      socket.onopen = () => socket.send(JSON.stringify({ type: 'set_cli_runtime', cliRuntimeId: 'bundled' }))
      socket.onmessage = event => {
        const frame: ServerMessage = JSON.parse(String(event.data))
        if (frame.type === 'error' || frame.type === 'cli_runtime_applied') resolve(frame)
      }
      socket.onerror = () => reject(new Error('Remote binding fixture failed'))
    })
    expect(decision.type).toBe('error')
    expect((await lab.sessionService.getSessionLaunchInfo(sessionId))?.cliRuntimeId).toBe(before?.cliRuntimeId)
  } finally {
    ws?.close()
    view?.close()
    await lab.close()
  }
}, 30_000)
