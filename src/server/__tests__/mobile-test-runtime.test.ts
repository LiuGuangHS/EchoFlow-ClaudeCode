import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { mkdir, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createQualityGateSandbox, realUserConfigDir } from '../../../scripts/quality-gate/sandbox.js'
import { resolveClaudeCliLauncher } from '../../utils/desktopBundledCli.js'
import { conversationService } from '../services/conversationService.js'
import { cronScheduler } from '../services/cronScheduler.js'
import * as desktop from '../services/desktopCliLauncherService.js'
import { H5AccessService } from '../services/h5AccessService.js'
import { ProviderService } from '../services/providerService.js'
import { startServer, stopServerRuntimeForShutdown } from '../serverRuntime.js'

const original = { ...process.env }
const execPath = process.execPath
const embedded = Bun.embeddedFiles
const BunSocket = WebSocket as typeof WebSocket & { new(url: string, options: Bun.WebSocketOptions): WebSocket }
const providerPort = ProviderService.getServerPort()
const instanceId = crypto.randomUUID()
const credential = crypto.randomUUID()
const headers = { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' }
let sandbox: ReturnType<typeof createQualityGateSandbox>
let project: string
let executable: string
let server: ReturnType<typeof startServer>
let base: string
let desktopStarts: number

function replaceEnv(env: Record<string, string | undefined>) {
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
}

beforeAll(async () => {
  sandbox = createQualityGateSandbox({
    label: 'mobile-test-runtime',
    source: { PATH: process.env.PATH, NODE_ENV: 'test' },
    sourceConfigDir: realUserConfigDir(),
    envOverrides: {
      NODE_ENV: 'test',
      ECHOFLOW_MOBILE_TEST_INSTANCE: instanceId,
      ECHOFLOW_LOCAL_ACCESS_TOKEN: credential,
      SERVER_AUTH_REQUIRED: '1',
      ANTHROPIC_API_KEY: 'model-key',
      ECHOFLOW_PET_ACCESS_TOKEN: 'pet-key',
      ECHOFLOW_SKIP_DOTENV: '1',
      FIXTURE_BUN: execPath,
    },
  })
  project = join(sandbox.home, 'project')
  executable = join(sandbox.home, 'libagentmates-sidecar.so')
  replaceEnv(sandbox.env)
  process.env.CLAUDE_APP_ROOT = sandbox.home
  await mkdir(project)
  process.execPath = executable
  Object.assign(Bun, { embeddedFiles: [new Blob(['compiled fixture'])] })
  const install = spyOn(desktop, 'ensureDesktopCliLauncherInstalled').mockRejectedValue(new Error('unexpected install'))
  const schedule = spyOn(cronScheduler, 'start').mockImplementation(() => {})
  try {
    server = startServer(0, '127.0.0.1')
    base = 'http://127.0.0.1:' + server.port
    desktopStarts = install.mock.calls.length + schedule.mock.calls.length
  } finally {
    install.mockRestore()
    schedule.mockRestore()
  }
})

afterAll(async () => {
  try {
    await server?.stop(true)
    await stopServerRuntimeForShutdown()
  } finally {
    process.execPath = execPath
    Object.assign(Bun, { embeddedFiles: embedded })
    replaceEnv(original)
    ProviderService.setServerPort(providerPort)
    const changes = sandbox.detectUserStateMutations()
    sandbox.cleanup()
    expect(changes).toEqual([])
  }
})

test('mobile startup skips desktop CLI installation and scheduling', () => {
  expect(desktopStarts).toBe(0)
})

test('mobile startup requires a launch UUID, the IPv4 loopback host and explicit process auth', async () => {
  let unexpected: typeof server | undefined
  try {
    process.env.ECHOFLOW_MOBILE_TEST_INSTANCE = 'bad-launch'
    expect(() => { unexpected = startServer(0) }).toThrow(/ECHOFLOW_MOBILE_TEST_INSTANCE/)
    process.env.ECHOFLOW_MOBILE_TEST_INSTANCE = instanceId
    expect(() => { unexpected = startServer(0, 'localhost') }).toThrow(/127\.0\.0\.1/)
    process.env.SERVER_AUTH_REQUIRED = '0'
    expect(() => { unexpected = startServer(0) }).toThrow(/SERVER_AUTH_REQUIRED/)
    process.env.SERVER_AUTH_REQUIRED = '1'
    delete process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN
    expect(() => { unexpected = startServer(0) }).toThrow(/ECHOFLOW_LOCAL_ACCESS_TOKEN/)
  } finally {
    await unexpected?.stop(true)
    Object.assign(process.env, sandbox.env)
  }
})

test('the mobile API requires the process bearer and excludes desktop routes before dispatch', async () => {
  const status = await fetch(base + '/api/status', { headers })
  expect(await status.json()).toMatchObject({ status: 'ok', instanceId })
  const { token } = await new H5AccessService().enable()
  for (const authorization of ['', 'Bearer model-key', 'Bearer pet-key', 'Bearer ' + token, 'Bearer ' + credential + ' extra']) {
    for (const path of ['/api/status', '/api/mobile-test/result', '/api/sessions', '/ws/' + instanceId]) {
      expect((await fetch(base + path, { headers: { Authorization: authorization } })).status).toBe(401)
    }
  }
  for (const path of ['/api/status?localToken=' + credential, '/ws/' + instanceId + '?token=' + credential]) {
    expect((await fetch(base + path)).status).toBe(401)
  }
  for (const path of [
    '/health', '/api/status/diagnostics', '/api/providers', '/api/h5-access', '/api/settings',
    '/api/public-access/status', '/api/public-access/p2p/endpoint', '/api/remote-host', '/api/runtime/migration/preview',
    '/api/scheduled-task-tools', '/api/sessions/recent-projects/messages', '/local-file/test',
    '/ws/extra/' + instanceId, '/sdk/extra/' + instanceId, '/m/', '/callback',
  ]) {
    expect((await fetch(base + path, { headers })).status, path).toBe(404)
  }
  for (const path of ['/api/status', '/api/mobile-test/result', '/api/providers/test']) {
    expect((await fetch(base + path, { method: 'POST', headers })).status).toBe(404)
  }
})

test('mobile API errors are JSON and local credentials do not authorize forwarded requests', async () => {
  const unauthenticated = await fetch(base + '/api/status')
  expect(await unauthenticated.json()).toMatchObject({ error: 'Unauthorized' })
  for (const extra of [{ Origin: 'https://other.invalid' }, { 'X-Forwarded-For': '192.0.2.1' }]) {
    const response = await fetch(base + '/api/status', { headers: { ...headers, ...extra } })
    expect(response.status).toBe(403)
  }
})

test('the write check reads only a regular tasks.md with exactly the expected bytes', async () => {
  const path = join(project, 'tasks.md')
  const expected = '# 待办清单\n\n- [ ] 确认本机运行\n'
  const result = async () => (await fetch(base + '/api/mobile-test/result', { headers })).json()
  expect(await result()).toEqual({ exists: false, matches: false })
  for (const content of [expected.trimEnd(), expected + '\n', expected + 'extra', expected.replace('确认', '检查'), expected]) {
    await writeFile(path, content)
    expect(await result()).toEqual({ exists: true, matches: content === expected })
  }
  if (process.platform !== 'win32') {
    const other = join(sandbox.home, 'other')
    await rename(path, other)
    await symlink(other, path)
    expect(await result()).toEqual({ exists: true, matches: false })
    await unlink(path)
    await rename(other, path)
    await rename(project, other)
    try {
      await symlink(other, project)
      expect(await result()).toMatchObject({ matches: false })
    } finally {
      await unlink(project)
      await rename(other, project)
    }
    await symlink(sandbox.home, other)
    try {
      process.env.CLAUDE_APP_ROOT = other
      expect(await result()).toMatchObject({ matches: false })
    } finally {
      process.env.CLAUDE_APP_ROOT = sandbox.home
      await unlink(other)
    }
  }
})

function openSocket(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new BunSocket(base.replace('http:', 'ws:') + path, { headers })
    socket.onopen = () => {
      socket.close()
      resolve()
    }
    socket.onerror = () => reject(new Error('WebSocket upgrade rejected'))
  })
}

test('SDK upgrades require the process bearer and the owner of the exact session together', async () => {
  const token = crypto.randomUUID()
  const path = '/sdk/' + instanceId + '?token=' + token
  const authorize = spyOn(conversationService, 'authorizeSdkConnection')
    .mockImplementation((id, key) => id === instanceId && key === token)
  try {
    expect((await fetch(base + path)).status).toBe(401)
    await openSocket(path)
    for (const invalid of [path.replace(token, credential), path.replace(instanceId, crypto.randomUUID()), path + '&token=extra']) {
      expect((await fetch(base + invalid, { headers })).status).toBe(401)
    }
  } finally {
    authorize.mockRestore()
  }
})

test('only the authenticated messages proxy reaches the loopback provider with its own key', async () => {
  const received: Headers[] = []
  const upstream = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request) {
      received.push(request.headers)
      return Response.json({ id: 'msg_fixture', type: 'message', role: 'assistant', content: [] })
    },
  })
  try {
    const response = await fetch(base + '/api/providers', {
      method: 'POST', headers,
      body: JSON.stringify({
        presetId: 'custom', name: 'Mobile fixture', apiKey: 'mock-upstream', apiFormat: 'anthropic',
        authStrategy: 'api_key', supportsNestedToolResultMedia: false,
        baseUrl: 'http://127.0.0.1:' + upstream.port,
        models: { main: 'mock', haiku: 'mock', sonnet: 'mock', opus: 'mock' },
      }),
    })
    expect(response.status).toBe(201)
    const { provider } = await response.json() as { provider: { id: string } }
    const path = base + '/proxy/providers/' + provider.id + '/v1/messages'
    const body = JSON.stringify({ model: 'mock', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] })
    expect((await fetch(path, { method: 'POST', body })).status).toBe(401)
    expect((await fetch(path, { method: 'POST', headers: { Authorization: 'Bearer model-key' }, body })).status).toBe(401)
    expect(received).toHaveLength(0)
    expect((await fetch(path, { method: 'POST', headers, body })).status).toBe(200)
    expect(received).toHaveLength(1)
    expect(received[0]!.get('x-api-key')).toBe('mock-upstream')
    expect([...received[0]!.values()].join(' ')).not.toContain(credential)
  } finally {
    await upstream.stop(true)
  }
})

test.skipIf(process.platform === 'win32')('a spawned sidecar reaches the real SDK session through RemoteIO', async () => {
  expect(resolveClaudeCliLauncher()?.command).toBe(executable)
  const created = await fetch(base + '/api/sessions', {
    method: 'POST', headers, body: JSON.stringify({ workDir: project }),
  })
  expect(created.status).toBe(201)
  const { sessionId } = await created.json() as { sessionId: string }
  expect((await fetch(base + '/api/sessions', { headers })).status).toBe(200)
  expect((await fetch(base + '/api/sessions/' + sessionId + '/messages?media=ref', { headers })).status).toBe(200)
  await openSocket('/ws/' + sessionId + '?media=ref')

  // Emulate only the compiled entry point. ConversationService supplies the command,
  // cwd and credentials, and the child uses the real CLI transport.
  await writeFile(executable, '#!/bin/sh\nexec "$FIXTURE_BUN" --no-env-file --no-install "$CLAUDE_APP_ROOT/cli.ts" "$@"\n', { mode: 0o700 })
  await writeFile(join(sandbox.home, 'cli.ts'), `
    import assert from 'node:assert/strict'
    import { join } from 'node:path'
    const root = process.env.CLAUDE_APP_ROOT
    assert.deepEqual(process.argv.slice(2, 5), ['cli', '--app-root', root])
    assert.equal(process.cwd(), join(root, 'project'))
    await import(${JSON.stringify(new URL('../../../preload.ts', import.meta.url).href)})
    process.execPath = join(root, 'libagentmates-sidecar.so')
    Bun.embeddedFiles = [new Blob(['compiled fixture'])]
    const { RemoteIO } = await import(${JSON.stringify(new URL('../../cli/remoteIO.ts', import.meta.url).href)})
    new RemoteIO(process.argv[process.argv.indexOf('--sdk-url') + 1])
  `)
  const attached = spyOn(conversationService, 'attachSdkConnection')
  try {
    const sdk = base.replace('http:', 'ws:') + '/sdk/' + sessionId + '?token=' + crypto.randomUUID()
    await conversationService.startSession(sessionId, project, sdk, { cliRuntimeId: 'bundled' })
    expect(attached.mock.calls.map(([id]) => id)).toEqual([sessionId])
  } finally {
    attached.mockRestore()
    await conversationService.stopAllSessionsAndWait(1_000)
  }
  expect(conversationService.getProcessIds()).toHaveLength(0)
}, 15_000)
