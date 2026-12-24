import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { createOfflineTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { createQualityGateSandbox } from '../../../scripts/quality-gate/sandbox.js'
import { RemoteHostManager } from '../../../desktop/electron/services/remoteHostManager.js'
import { RemoteHostProfiles } from '../../../desktop/electron/services/remoteHostProfiles.js'
import { createRemoteHostApi } from '../api/remoteHost.js'
import { PublicAccessServer } from '../publicAccess.js'
import { handleApiRequest } from '../router.js'
import { BrowserUseService } from '../services/browserUseService.js'
import type { BrowserSessions } from '../services/browserSessions.js'
import { remoteHostIdentity } from '../services/remoteHostDiagnostics.js'
import type { WebSocketData } from '../ws/handler.js'
import { deleteEnvWithLegacy, readLegacyProductEnv } from '../../shared/brandCompatibility.js'

// The project also loads lib.dom, whose constructor lacks Bun's native header option.
const BunSocket = WebSocket as typeof WebSocket & { new(url: string, options: Bun.WebSocketOptions): WebSocket }

test('two approved loopback hosts isolate same-name sockets, verify the original delivery and revoke the original device', async () => {
  const sandbox = createQualityGateSandbox({ label: 'remote-host', source: createOfflineTestEnvironment({}, process.env) })
  const previous = readLegacyProductEnv('LOCAL_ACCESS_TOKEN')
  process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN = 'local-fixture'
  const cleanups: Array<() => void> = []
  let now = Date.now()
  function server(name: string) {
    const origin = 'https://' + name + '.test'
    const directory = join(sandbox.home, name)
    mkdirSync(directory)
    let opened: WebSocketData | undefined
    const deliveries: string[] = []
    const manual: string[] = []
    const page = new BrowserUseService(
      { hostId: 'local', sessionId: 'same', messageId: 'message', turnId: 'turn' },
      { signal: new AbortController().signal, allowed: () => true },
      { frameIntervalMs: 75, drivers: { builtin: async () => ({
        tabId: 'tab', closed: new AbortController().signal, dispose() {},
        run: async action => {
          if (action.action === 'manual') manual.push(action.input.kind)
          return {
            documentId: 1, url: 'http://127.0.0.1/', width: 640, height: 480,
            ...(action.action === 'screenshot' && { image: Buffer.from(name).toString('base64') }),
          }
        },
      }) } },
    )
    cleanups.push(() => page.dispose())
    const browserSessions = {
      signal: page.signal,
      active: (id: string) => id === 'same' ? page : undefined,
      replay: (id: string, run: string, tab: string) => id === 'same' && run === page.owner.runId ? [...page.replay(tab)] : [],
    } as BrowserSessions
    const remoteHostApi = createRemoteHostApi({
      identity: () => remoteHostIdentity(directory),
      diagnostics: async () => ({ systemBrowser: true, chineseFonts: 'available', headless: true }),
    })
    const gateway = new PublicAccessServer({
      browserSessions,
      storePath: join(directory, 'devices.json'), now: () => now, serverPort: () => 3456,
      handleStatic: async () => null,
      handleApiRequest: (req, url, context) => handleApiRequest(req, url, { ...context, remoteHostApi }),
      websocket: {
        open(socket) { opened = socket.data },
        message(socket, value) {
          const message = String(value)
          if (message !== 'sync_state') deliveries.push(message)
          socket.send(JSON.stringify({ name, id: socket.data.sessionId, deliveries }))
        },
      },
    })
    const { port } = gateway.enable(origin)
    cleanups.push(() => gateway.disable())
    const control = (name: string, input = {}) => gateway.control(new Request('http://localhost/api/public-access/' + name, {
      method: 'POST', headers: { Authorization: 'Bearer local-fixture' }, body: JSON.stringify(input),
    }))
    const url = 'http://127.0.0.1:' + port
    function socket(token: string) {
      const ws = new BunSocket('ws://127.0.0.1:' + port + '/ws/same', {
        headers: { Origin: origin, Authorization: 'Bearer ' + token },
      })
      cleanups.push(() => ws.close())
      return ws
    }
    return { gateway, name, origin, url, control, socket, deliveries, opened: () => opened, page, manual }
  }

  try {
    const hosts = [server('one'), server('two')]
    const store = new RemoteHostProfiles(sandbox.configDir, {
      isEncryptionAvailable: () => false, encryptString: () => { throw new Error() }, decryptString: () => { throw new Error() },
    })
    const manager = new RemoteHostManager({
      store: () => store,
      transport: async (address, init) => {
        const target = new URL(address)
        const server = hosts.find(host => host.origin === target.origin)!
        return fetch(server.url + target.pathname + target.search, init)
      },
      view: () => { throw new Error() }, local: async () => { throw new Error() }, open: async () => {}, changed: () => {},
    })
    cleanups.push(() => manager.reset())
    for (const host of hosts) {
      const { secret } = await (await host.control('pairing')).json() as { secret: string }
      const result = await manager.request({
        action: 'pair', link: host.origin + '/remote#pair=' + secret, name: host.name, attempt: host.name,
      })
      expect(result.pairing).toBe('pending')
      expect((await manager.request({ action: 'claim', attempt: host.name })).pairing).toBe('pending')
      await host.control('approve', { id: host.gateway.status().pending[0]!.id })
      expect((await manager.request({ action: 'claim', attempt: host.name })).pairing).toBe('approved')
    }
    const [one, two] = hosts as [ReturnType<typeof server>, ReturnType<typeof server>]
    const [a, b] = store.list()
    expect(a!.hostId).not.toBe(b!.hostId)
    const headers = { Origin: two.origin, Authorization: 'Bearer ' + store.token(a!.id)!, 'X-EchoFlow-Protocol': '1' }
    expect((await fetch(two.url + '/api/remote-host', { headers })).status).toBe(401)
    expect(await (await fetch(two.url + '/api/public-access/session', { headers })).json()).toEqual({ authenticated: false })
    const select = (id: string) => manager.request({ action: 'switch', id, generation: manager.status().generation })
    const send = (socket: WebSocket, text: string) => new Promise<{ id: string; name: string; deliveries: string[] }>((resolve, reject) => {
      socket.onopen = () => socket.send(text)
      socket.onmessage = event => resolve(JSON.parse(String(event.data)))
      socket.onerror = () => reject(new Error('Fixture socket failed'))
    })
    await select(a!.id)
    const socketA = one.socket(store.token(a!.id)!)
    const old = send(socketA, 'accepted-a')
    await select(b!.id)
    const received = await send(two.socket(store.token(b!.id)!), 'accepted-b')
    expect(received).toEqual({ name: 'two', id: 'same', deliveries: ['accepted-b'] })
    expect(await old).toEqual({ name: 'one', id: 'same', deliveries: ['accepted-a'] })
    expect(manager.status().hello?.hostId).toBe(b!.hostId!)
    expect(one.opened()?.localRuntimeControl).not.toBe(true)
    expect(two.opened()?.remoteDeviceId).toBe(store.get(b!.id)?.deviceId!)
    socketA.close()
    await select(a!.id)
    const original = await send(one.socket(store.token(a!.id)!), 'sync_state')
    expect(original.deliveries).toEqual(['accepted-a'])
    expect(two.deliveries).toEqual(['accepted-b'])
    for (const { page } of hosts) await page.execute({ action: 'open', url: 'http://127.0.0.1/' })
    const viewer = (host: typeof one, token: string, action?: 'resume' | 'takeover', revision?: number) => {
      const path = '/api/sessions/same/workspace/browser?tabId=tab&runId=' + one.page.owner.runId
      return fetch(host.url + path, {
        headers: { Origin: host.origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        method: action ? 'POST' : 'GET', body: action && JSON.stringify({ action, revision }),
        signal: AbortSignal.timeout(5000),
      })
    }
    const firstToken = store.token(a!.id)!
    const stream = await viewer(one, firstToken)
    expect(stream.headers.get('Content-Type')).toContain('text/event-stream')
    expect((await viewer(one, firstToken, 'takeover', 1)).status).toBe(200)
    expect((await viewer(two, store.token(b!.id)!, 'resume', 2)).status).toBe(409)
    expect((await viewer(one, firstToken, 'resume', 1)).status).toBe(409)
    expect((await viewer(one, firstToken, 'resume', 2)).status).toBe(200)
    expect(two.page.replay('tab').map(event => event.action)).toEqual(['open'])
    const live = (await viewer(one, firstToken)).body!.getReader()
    let buffered = ''
    const next = async () => {
      while (!buffered.includes('\n\n')) {
        const chunk = await live.read()
        if (chunk.done) throw new Error('Unexpected end of live stream')
        buffered += new TextDecoder().decode(chunk.value)
      }
      const end = buffered.indexOf('\n\n')
      const packet = JSON.parse(buffered.slice(6, end))
      buffered = buffered.slice(end + 2)
      return packet
    }
    const post = (host: typeof one, token: string, body: object) => fetch(host.url +
      '/api/sessions/same/workspace/browser?tabId=tab&runId=' + host.page.owner.runId, {
      headers: { Origin: host.origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    })
    const { viewerId } = await next()
    expect(typeof viewerId).toBe('string')
    expect((await next()).event.state).toBe('active')
    expect((await post(one, firstToken, { action: 'takeover', revision: 3, viewerId })).status).toBe(200)
    let packet = await next()
    while (!packet.canInput) packet = await next()
    const { documentId, sequence, revision } = packet.event
    const click = { viewerId, revision, sequence, documentId, action: 'input', input: { kind: 'click', x: 0.5, y: 0.25 } }
    expect((await post(two, store.token(b!.id)!, click)).status).toBe(409)
    expect((await post(one, firstToken, click)).status).toBe(200)
    expect((await post(one, firstToken, click)).status).toBe(409)
    expect(one.manual).toEqual(['click'])
    expect(two.manual).toEqual([])
    await one.control('revoke', { id: store.get(a!.id)!.deviceId })
    while (packet.type !== 'revoked') packet = await next()
    expect((await live.read()).done).toBe(true)
    expect((await post(one, firstToken, click)).status).toBe(401)
    expect(one.manual).toEqual(['click'])
    const events = (await stream.text()).trim().split('\n\n').map(line => JSON.parse(line.slice(6)))
    expect(events[0]).toMatchObject({ type: 'history', canControl: true })
    expect(events.at(-1)).toEqual({ type: 'revoked' })
    expect(events).toContainEqual(expect.objectContaining({ event: expect.objectContaining({ state: 'paused' }) }))
    expect((await viewer(one, firstToken, 'takeover', 3)).status).toBe(401)
    expect((await select(a!.id)).connection.error).toBe('expired')
    expect((await select(b!.id)).connection.hello?.hostId).toBe(b!.hostId!)
    now += 31 * 86400000
    expect((await select(b!.id)).connection.error).toBe('expired')
    expect(manager.activeId).toBe(b!.id)
    expect((await select('local')).connection.activeId).toBe('local')
  } finally {
    for (const cleanup of cleanups.reverse()) cleanup()
    if (previous === undefined) deleteEnvWithLegacy(process.env, 'LOCAL_ACCESS_TOKEN')
    else process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN = previous
    const mutations = sandbox.detectUserStateMutations()
    sandbox.cleanup()
    expect(mutations).toEqual([])
  }
}, 20_000)
