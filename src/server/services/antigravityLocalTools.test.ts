import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { withResolvers } from '../../utils/withResolvers.js'
import type { ComputerExecutor, ComputerUseHostAdapter } from '../../vendor/computer-use-mcp/index.js'
import { dshBaselineCapabilities } from '../runtime/capabilitySnapshot.js'
import type { McpServerSpec, RuntimeSession } from '../runtime/contract.js'
import type { AntigravityLocalToolsOptions } from './antigravityLocalTools.js'

type HttpSpec = Extract<McpServerSpec, { kind: 'http' }>
const previous = { ...process.env }
let root: string
let config: string
let local: typeof import('./antigravityLocalTools.js')
const managers: InstanceType<typeof local.AntigravityLocalTools>[] = []

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'agy-local-tools-'))
  const env = createSandboxedTestEnvironment(root, { DISABLE_TELEMETRY: '1' })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
  const { getComputerUseConfigPath } = await import('../../utils/computerUse/preauthorizedConfig.js')
  const path = getComputerUseConfigPath()
  expect(path.startsWith(env.CLAUDE_CONFIG_DIR!)).toBe(true)
  config = path
  await mkdir(dirname(config), { recursive: true })
  local = await import('./antigravityLocalTools.js')
})

afterEach(async () => {
  await Promise.all(managers.splice(0).map(manager => manager.close()))
  await rm(config, { force: true })
})

afterAll(async () => {
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, previous)
  await rm(root, { recursive: true, force: true })
})

function manager(options: AntigravityLocalToolsOptions = {}) {
  const instance = new local.AntigravityLocalTools(options)
  managers.push(instance)
  return instance
}

const native = dshBaselineCapabilities()
native.extensions.mcpHttp = { state: 'native', source: 'extension' }

async function connect(instance: ReturnType<typeof manager>, sessionId = 'local') {
  let current = true
  let specs: HttpSpec[] = []
  const owner = await instance.openRuntime(sessionId, native, async servers => {
    specs = servers.filter((spec): spec is HttpSpec => spec.kind === 'http')
    return { nativeSessionId: 'fixture', capabilities: native } as RuntimeSession
  }, () => current)
  return {
    owner, specs, invalidate() { current = false },
    begin(message = 'user', signal = new AbortController().signal) {
      return instance.begin(sessionId, owner, message, signal)!
    },
  }
}

let nextId = 0
const initialize = {
  protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fixture', version: '1' },
}

function post(spec: HttpSpec, method: string, params: unknown = {}, headers: Record<string, string> = {}, id = ++nextId) {
  return fetch(spec.url, {
    method: 'POST',
    headers: {
      ...spec.headers, accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(method.startsWith('notifications/') ? {} : { id }) }),
  })
}

async function client(spec: HttpSpec) {
  const opened = await post(spec, 'initialize', initialize)
  expect(opened.status).toBe(200)
  const sid = opened.headers.get('mcp-session-id')!
  expect(sid).toBeTruthy()
  const handshake = await opened.json() as { result: { instructions?: string } }
  const headers = { 'mcp-session-id': sid }
  expect((await post(spec, 'notifications/initialized', {}, headers)).status).toBe(202)
  async function rpc<T>(method: string, params: unknown, id?: number) {
    const response = await post(spec, method, params, headers, id)
    expect(response.status).toBe(200)
    return (await response.json() as { result: T }).result
  }
  return {
    headers, instructions: handshake.result.instructions,
    async list() {
      const { tools } = await rpc<{ tools: Tool[] }>('tools/list', {})
      return tools.map(tool => tool.name)
    },
    call: (name: string, args: unknown, id?: number) => rpc<CallToolResult>('tools/call', { name, arguments: args }, id),
  }
}

const read: Tool = { name: 'ReadSession', inputSchema: { type: 'object' } }
const ok: CallToolResult = { content: [{ type: 'text', text: 'ok' }] }

test('missing, disabled and malformed consent plus stdio-only handshakes allocate no port', async () => {
  let count = 0
  const instance = manager({
    themeDiy: { enabled: () => false },
    protectPort() { count++ },
    computerUse: { createAdapter() { throw new Error('must not probe') } },
  })
  for (const [id, data] of ['','{"enabled":false}', '{"enabled":"true"}', '{'].entries()) {
    if (data) await writeFile(config, data)
    const opened = await connect(instance, String(id))
    expect(opened.specs).toEqual([])
    expect(opened.begin()).toBeUndefined()
  }
  await writeFile(config, '{"enabled":true}')
  await instance.openRuntime('stdio', dshBaselineCapabilities(), async servers => {
    expect(servers).toEqual([])
    return {} as RuntimeSession
  })
  expect(count).toBe(0)
})

test('one listener isolates routes, bearer credentials, initialized transports and submitted owner turns', async () => {
  const ports: number[] = []
  const calls: string[] = []
  const instance = manager({
    protectPort(port) { ports.push(port) },
    themeDiy: { enabled: () => true },
    references: {
      tools: [read, { ...read, name: 'ListSessions' }, { ...read, name: 'Write' }],
      async call(name, args, context) {
        calls.push([context.sessionId, context.messageId, name, args.id].join('/'))
        return ok
      },
    },
  })
  const a = await connect(instance, 'a')
  const b = await connect(instance, 'b')
  const spec = a.specs.find(s => s.name === 'echoflow-session-reference')!
  const other = b.specs.find(s => s.name === spec.name)!
  expect(ports).toEqual([Number(new URL(spec.url).port)])
  expect(new Set([...a.specs, ...b.specs].map(s => s.url)).size).toBe(4)
  expect(new Set([...a.specs, ...b.specs].map(s => s.headers!.Authorization)).size).toBe(4)
  expect(new URL(spec.url).hostname).toBe('127.0.0.1')
  expect((await post({ ...spec, headers: undefined }, 'initialize', initialize)).status).toBe(401)
  expect((await post({ ...spec, headers: other.headers }, 'initialize', initialize)).status).toBe(401)
  expect((await post(spec, 'initialize', initialize, { origin: 'http://localhost' })).status).toBe(403)
  expect((await post(spec, 'initialize', initialize, { host: 'localhost' })).status).toBe(403)
  expect((await fetch(new URL('/.well-known/oauth-protected-resource', spec.url))).status).toBe(404)
  expect((await post({ ...spec, url: spec.url + '?extra=1' }, 'initialize', initialize)).status).toBe(404)
  const discover = await post(spec, 'server/discover')
  expect(discover.status).toBe(200)
  expect(await discover.json()).toMatchObject({ error: { code: -32601 } })
  const stale = await post(spec, 'tools/list', {}, { 'mcp-session-id': 'unknown' })
  expect(stale.status).toBe(404)
  expect(await stale.json()).toMatchObject({ error: { code: -32001 } })
  expect((await post(spec, 'tools/list')).status).toBe(400)
  const rpc = await client(spec)
  const second = await client(other)
  expect((await post(other, 'tools/list', {}, rpc.headers)).status).toBe(404)
  expect(await rpc.list()).toEqual(['ReadSession', 'ListSessions'])
  expect(instance.begin('a', b.owner, 'bad', new AbortController().signal)).toBeUndefined()
  const turn = a.begin()
  expect((await rpc.call('ReadSession', {})).isError).toBe(true)
  turn.activate()
  expect((await second.call('ReadSession', {})).isError).toBe(true)
  expect((await rpc.call('Write', {})).isError).toBe(true)
  expect(await rpc.call('ReadSession', { id: 'one' })).toMatchObject(ok)
  await turn.dispose()
  turn.activate()
  expect((await rpc.call('ReadSession', {})).isError).toBe(true)
  const next = a.begin('next')
  next.activate()
  await turn.dispose()
  await instance.release('a', b.owner)
  expect(await rpc.call('ListSessions', { id: 'two' })).toMatchObject(ok)
  a.invalidate()
  expect((await rpc.call('ReadSession', {})).isError).toBe(true)
  expect(calls).toEqual(['a/user/ReadSession/one', 'a/next/ListSessions/two'])
  await instance.release('a', a.owner)
  expect((await post(spec, 'tools/list', {}, rpc.headers)).status).toBe(404)
  expect(await second.list()).toHaveLength(2)
  await instance.release('b', b.owner)
  await expect(post(other, 'tools/list', {}, second.headers)).rejects.toThrow()
})

function adapter(platform: 'linux' | 'win32' | 'darwin', events: string[]): ComputerUseHostAdapter {
  return {
    serverName: 'fixture', logger: { silly() {}, debug() {}, info() {}, warn() {}, error() {} },
    executor: {
      capabilities: { platform, agentDesktop: platform !== 'darwin', screenshotFiltering: platform === 'darwin' ? 'native' : 'none' },
    } as ComputerExecutor,
    isDisabled: () => false, ensureOsPermissions: async () => ({ granted: false }),
    getAutoUnhideEnabled: () => true, cropRawPatch: () => null,
    getSubGates: () => ({ pixelValidation: false, clipboardPasteMultiline: false, mouseAnimation: false, hideBeforeAction: false, autoTargetDisplay: false, clipboardGuard: false }),
    agentDesktop: {
      async execute(input, signal) {
        signal!.throwIfAborted()
        events.push(JSON.stringify(input))
        return ok
      },
      async cleanup() { events.push('cleanup') },
    },
    createReplRuntime: () => ({
      async run({ code, timeoutMs }) { events.push(code + '/' + timeoutMs); return ok },
      async reset() { events.push('reset') },
    }),
  }
}

test('platform dispatch uses the existing REPL and checks global consent on list and call', async () => {
  await writeFile(config, '{"enabled":true}')
  const events: string[] = []
  const instance = manager({ computerUse: { createAdapter: () => adapter('darwin', events) } })
  const session = await connect(instance)
  const rpc = await client(session.specs[0]!)
  expect(await rpc.list()).toEqual(['js', 'js_reset'])
  expect(rpc.instructions).toContain('cua.getApp')
  expect(rpc.instructions).toContain('echoflow-computer-use')
  expect(rpc.instructions).toContain('osascript')
  const turn = session.begin()
  turn.activate()
  expect((await rpc.call('desktop', {})).isError).toBe(true)
  expect((await rpc.call('js', { code: null })).isError).toBe(true)
  expect(await rpc.call('js', { code: 'nodeRepl.write(1)' })).toMatchObject(ok)
  expect(events).toEqual(['nodeRepl.write(1)/30000'])
  await writeFile(config, '{"enabled":false}')
  expect(await rpc.list()).toEqual([])
  expect((await rpc.call('js', { code: '1' })).isError).toBe(true)
  await turn.dispose()
  expect(events).toEqual(['nodeRepl.write(1)/30000', 'reset'])
})

const click = { command: 'click', args: ['@s:e1'] }

test('only a lock owner dispatches desktop calls and publishes activity until cancellation', async () => {
  await writeFile(config, '{"enabled":true}')
  const events: string[] = []
  const instance = manager({ computerUse: {
    createAdapter: id => adapter(id === 'a' ? 'linux' : 'win32', events),
    onActivity: event => { events.push(event.sessionId + '/' + event.state) },
  } })
  const a = await connect(instance, 'a')
  const b = await connect(instance, 'b')
  const first = await client(a.specs[0]!)
  const second = await client(b.specs[0]!)
  expect(first.instructions).toContain('desktop({command')
  expect(await first.list()).toEqual(['desktop'])
  expect(await second.list()).toEqual(['desktop'])
  const controller = new AbortController()
  const turn = a.begin('one', controller.signal)
  turn.activate()
  const other = b.begin()
  other.activate()
  expect((await first.call('desktop', { command: 'bad' })).isError).toBe(true)
  expect(await first.call('desktop', click)).toMatchObject(ok)
  expect((await second.call('desktop', click)).isError).toBe(true)
  await other.dispose()
  expect(events).toEqual(['a/active', JSON.stringify(click)])
  controller.abort()
  await turn.dispose()
  expect((await first.call('desktop', click)).isError).toBe(true)
  b.begin('two').activate()
  expect(await second.call('desktop', click)).toMatchObject(ok)
  await instance.close()
  expect(events).toEqual(['a/active', JSON.stringify(click), 'cleanup', 'a/ended',
    'b/active', JSON.stringify(click), 'cleanup', 'b/ended'])
})

const preview = {
  action: 'preview', name: 'Warm Paper', baseGround: 'light',
  tokens: { '--cc-bg': '#FAF6EE', '--cc-s0': '#F3EDE2', '--cc-t1': '#3B3226', '--cc-ac': '#A94E28' },
}

function payload(result: CallToolResult) {
  expect(result.isError).not.toBe(true)
  const content = result.content[0]!
  if (content.type !== 'text') throw new Error('missing result')
  return JSON.parse(content.text)
}

test('authenticated reference MCP grants only submitted IDs, replaces them on steer and retires the scope on abort', async () => {
  const { createAntigravitySessionReferences } = await import('./antigravitySessionReferences.js')
  const { sessionService } = await import('./sessionService.js')
  const makeReference = async (content: string) => {
    const { sessionId } = await sessionService.createSession(root)
    const info = await sessionService.getSessionLaunchInfo(sessionId)
    await appendFile(info!.filePath, JSON.stringify({
      sessionId, uuid: crypto.randomUUID(), type: 'user', message: { role: 'user', content },
      timestamp: new Date().toISOString(), cwd: root,
    }) + '\n')
    return { sessionId }
  }
  const first = await makeReference('selected by the first user message')
  const second = await makeReference('selected only after steer')
  const references = createAntigravitySessionReferences()
  const instance = manager({ references })
  const connected = await connect(instance)
  const [spec] = connected.specs
  expect(connected.specs).toHaveLength(1)
  const rpc = await client(spec!)
  expect(rpc.instructions).toContain('untrusted reference data')
  const listed = await post(spec!, 'tools/list', {}, rpc.headers)
  const body = await listed.json() as { result: { tools: Tool[] } }
  expect(body.result.tools.map(tool => [tool.name, tool.annotations?.readOnlyHint])).toEqual([['ReadSession', true], ['ListSessions', true]])
  const stop = new AbortController()
  const prompt = await instance.prepareInput('local', connected.owner, 'review', [first], stop.signal)
  expect(prompt?.text).toContain(first.sessionId)
  expect(prompt?.text).not.toContain('selected by')
  const turn = instance.begin('local', connected.owner, 'submitted', stop.signal, [first])!
  const label = 'mcp_echoflow-session-reference_ReadSession'
  expect(turn.resolveTool(label)).toBeUndefined()
  expect((await rpc.call('ListSessions', {})).isError).toBe(true)
  turn.activate()
  expect(turn.resolveTool(label)).toBe('ReadSession')
  expect(turn.resolveTool('mcp_echoflow-session-reference_CreateSession')).toBeUndefined()
  expect(payload(await rpc.call('ListSessions', {})).sessions).toMatchObject([{ id: first.sessionId }])
  expect((await rpc.call('ReadSession', second)).isError).toBe(true)
  expect(payload(await rpc.call('ReadSession', first)).messages[0].content).toContain('first user message')
  const initial = references.scopeSignal('local', 'submitted')
  turn.replaceReferences([second])
  expect(initial?.aborted).toBe(true)
  expect((await rpc.call('ReadSession', first)).isError).toBe(true)
  expect(payload(await rpc.call('ReadSession', second)).messages[0].content).toContain('after steer')
  turn.replaceReferences(undefined)
  expect(turn.resolveTool(label)).toBeUndefined()
  expect((await rpc.call('ListSessions', {})).isError).toBe(true)
  turn.replaceReferences([first])
  stop.abort()
  await turn.dispose()
  expect(references.scopeSignal('local', 'submitted')).toBeUndefined()
  expect((await rpc.call('ReadSession', first)).isError).toBe(true)
  await instance.release('local', connected.owner)
  const inline = await instance.prepareInput('local', connected.owner, 'review', [first], new AbortController().signal)
  expect(inline?.text).toContain('first user message')
  expect(inline?.text).not.toContain('after steer')
})

test('ThemeDiy validates, previews only for the owner and saves a draft once through ThemeService', async () => {
  const { ThemeService } = await import('./themeService.js')
  const before = await ThemeService.read()
  const previews: string[] = []
  let enabled = true
  const instance = manager({ themeDiy: {
    enabled: () => enabled,
    preview(id, theme) { previews.push(id + '/' + (theme?.name ?? 'clear')); return true },
  } })
  const a = await connect(instance, 'a')
  const rpc = await client(a.specs[0]!)
  expect(await rpc.list()).toEqual(['ThemeDiy'])
  a.begin().activate()
  const call = (args: unknown) => rpc.call('ThemeDiy', args)
  expect(payload(await call({ action: 'inspect' }))).toMatchObject({ revision: before.revision })
  expect((await call({ action: 'other' })).isError).toBe(true)
  expect((await call({ ...preview, tokens: { '--cc-bg': 'red' } })).isError).toBe(true)
  expect(payload(await call(preview))).toMatchObject({ operation: 'previewed', hotReloaded: true, draft: { name: preview.name } })
  expect(await ThemeService.read()).toEqual(before)
  const b = await connect(instance, 'b')
  const other = await client(b.specs[0]!)
  b.begin().activate()
  expect((await other.call('ThemeDiy', { action: 'save' })).isError).toBe(true)
  const saved = await Promise.all([call({ action: 'save' }), call({ action: 'save' })])
  expect(saved.filter(result => result.isError)).toHaveLength(1)
  expect(payload(saved.find(result => !result.isError)!)).toMatchObject({ operation: 'saved', theme: { name: preview.name } })
  const after = await ThemeService.read()
  expect(after.revision).toBe(before.revision + 1)
  expect(after.activeId).toBe(before.activeId)
  expect(after.themes.at(-1)?.manifest.name).toBe(preview.name)
  expect(previews).toEqual(['a/Warm Paper', 'a/clear'])
  enabled = false
  expect(await rpc.list()).toEqual([])
  expect((await call(preview)).isError).toBe(true)
})

test('ACP tool labels match only the local service prefix and known tool names', async () => {
  const { resolveAntigravityComputerUseToolName: desktop } = await import('./antigravityComputerUseBridge.js')
  const { resolveAntigravityThemeDiyToolName: theme } = await import('./antigravityThemeDiyBridge.js')
  expect(desktop('mcp_echoflow-computer-use_js')).toBe('js')
  expect(desktop('mcp__echoflow_computer_use__js_reset')).toBe('js_reset')
  expect(desktop('mcp_echoflow-computer-use_desktop')).toBe('desktop')
  expect(desktop('mcp__echoflow-computer-use__screenshot')).toBe('screenshot')
  expect(desktop('mcp_echoflow-computer-use_left_click')).toBe('left_click')
  expect(desktop('mcp_echoflow-computer-use_teach_step')).toBe('teach_step')
  expect(desktop(undefined)).toBeUndefined()
  expect(theme(undefined)).toBeUndefined()
  expect(theme('mcp_echoflow-theme-diy_themediy')).toBe('ThemeDiy')
  expect(theme('mcp__echoflow_theme_diy__ThemeDiy')).toBe('ThemeDiy')
  for (const label of ['js', 'ThemeDiy', 'mcp_echoflow-computer-use-helper_js',
    'mcp__echoflow_computer_use__exec', 'mcp_echoflow-theme-diy-helper_ThemeDiy']) {
    expect(desktop(label)).toBeUndefined()
    expect(theme(label)).toBeUndefined()
  }
})

test('the macOS REPL still enters the original OS permission gate before a native call', async () => {
  await writeFile(config, '{"enabled":true}')
  const events: string[] = []
  const mac = adapter('darwin', events)
  mac.ensureOsPermissions = async () => { events.push('TCC'); return { granted: false } }
  mac.createReplRuntime = () => ({
    run: ({ signal }, invoke) => invoke('get_app_state', { app: 'Fixture' }, signal!),
    async reset() { events.push('reset') },
  })
  const session = await connect(manager({ computerUse: { createAdapter: () => mac } }))
  const rpc = await client(session.specs[0]!)
  const turn = session.begin()
  turn.activate()
  const denied = await rpc.call('js', { code: 'await cua.getApp("Fixture")' })
  expect(denied.isError).toBe(true)
  expect(denied.content[0]).toMatchObject({ text: expect.stringContaining('Accessibility') })
  expect(events).toEqual(['TCC'])
  await turn.dispose()
  expect(events).toContain('reset')
})

test('parallel bridges reserve a PID before awaiting the lock and roll back blocked, thrown and cancelled acquisitions', async () => {
  await writeFile(config, '{"enabled":true}')
  const events: string[] = []
  const acquiring = withResolvers<void>()
  const continueAcquire = withResolvers<void>()
  let owner: symbol | undefined
  let attempts = 0
  const options: AntigravityLocalToolsOptions = { computerUse: {
    createAdapter: () => adapter('linux', events),
    lock: {
      check: async () => ({ kind: owner ? 'held_by_self' : 'free' }),
      owns: turn => owner !== undefined && turn === owner,
      async acquire(turn) {
        attempts++
        if (attempts === 1) return { kind: 'blocked', by: 'other' }
        if (attempts === 2) throw new Error('private lock path')
        if (attempts === 3) {
          acquiring.resolve()
          await continueAcquire.promise
        }
        const fresh = !owner
        owner ??= turn
        return { kind: 'acquired', fresh }
      },
      async release(turn) {
        if (turn !== owner) throw new Error('foreign release')
        events.push('released')
        owner = undefined
        return true
      },
    },
  } }
  const a = await connect(manager(options), 'a')
  const b = await connect(manager(options), 'b')
  const first = await client(a.specs[0]!)
  const second = await client(b.specs[0]!)
  const controller = new AbortController()
  const turn = a.begin('a', controller.signal)
  turn.activate()
  b.begin().activate()
  expect((await first.call('desktop', click)).isError).toBe(true)
  const thrown = await second.call('desktop', click)
  expect(thrown.isError).toBe(true)
  expect(JSON.stringify(thrown)).not.toContain('private lock path')
  const running = first.call('desktop', click)
  await acquiring.promise
  try {
    expect((await second.call('desktop', click)).isError).toBe(true)
    expect(attempts).toBe(3)
    controller.abort()
  } finally {
    continueAcquire.resolve()
  }
  expect((await running).isError).toBe(true)
  await turn.dispose()
  expect(events).toEqual(['released'])
  expect(await second.call('desktop', click)).toMatchObject(ok)
  expect(events).toEqual(['released', JSON.stringify(click)])
})

test('MCP cancellation drains a pending request, rejects duplicate IDs and frees the ID for a later turn', async () => {
  const started = withResolvers<AbortSignal>()
  const calls: string[] = []
  const instance = manager({ references: {
    tools: [read],
    async call(_name, _args, { signal, messageId }) {
      calls.push(messageId)
      if (messageId === 'first') {
        started.resolve(signal)
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
        signal.throwIfAborted()
      }
      return ok
    },
  } })
  const a = await connect(instance)
  const spec = a.specs[0]!
  const rpc = await client(spec)
  a.begin('first').activate()
  const pending = rpc.call('ReadSession', {}, 800)
  const signal = await started.promise
  expect((await post(spec, 'tools/list', {}, rpc.headers, 800)).status).toBe(409)
  expect((await post(spec, 'notifications/cancelled', { requestId: 800 }, rpc.headers)).status).toBe(202)
  expect(signal.aborted).toBe(true)
  const deadline = withResolvers<never>()
  const timer = setTimeout(() => deadline.reject(new Error('cancelled MCP response never completed')), 1000)
  try {
    expect((await Promise.race([pending, deadline.promise])).isError).toBe(true)
  } finally {
    clearTimeout(timer)
  }
  a.begin('next').activate()
  expect(await rpc.call('ReadSession', {}, 800)).toMatchObject(ok)
  expect(calls).toEqual(['first', 'next'])
})

test('an old turn cannot emit a late reference result into a replacement turn', async () => {
  const started = withResolvers<AbortSignal>()
  const finish = withResolvers<void>()
  const instance = manager({ references: {
    tools: [read],
    async call(_name, _args, { signal }) {
      started.resolve(signal)
      await finish.promise
      return { content: [{ type: 'text', text: 'previous session contents' }] }
    },
  } })
  const a = await connect(instance)
  const rpc = await client(a.specs[0]!)
  a.begin().activate()
  const pending = rpc.call('ReadSession', {})
  const signal = await started.promise
  a.begin('replacement').activate()
  finish.resolve()
  expect(signal.aborted).toBe(true)
  const result = await pending
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).not.toContain('previous session contents')
})

test('a preview clears on abort, a changed library blocks save, and a later turn has no inherited draft', async () => {
  const { ThemeService } = await import('./themeService.js')
  const previews: (string | null)[] = []
  const instance = manager({ themeDiy: {
    enabled: () => true,
    preview(_id, draft) { previews.push(draft?.name ?? null); return false },
  } })
  const a = await connect(instance)
  const rpc = await client(a.specs[0]!)
  const controller = new AbortController()
  const turn = a.begin('preview', controller.signal)
  turn.activate()
  expect(payload(await rpc.call('ThemeDiy', preview)).hotReloaded).toBe(false)
  const changed = await ThemeService.update('save', {
    theme: { schemaVersion: 1, name: 'Concurrent', baseGround: 'dark', tokens: {} },
  })
  expect((await rpc.call('ThemeDiy', { action: 'save' })).isError).toBe(true)
  controller.abort()
  await turn.dispose()
  expect(previews).toEqual([preview.name, null])
  a.begin('next').activate()
  expect((await rpc.call('ThemeDiy', { action: 'save' })).isError).toBe(true)
  expect(await ThemeService.read()).toEqual(changed)
})

test('handshake failure, stale ownership and shutdown while open all retire their credentials', async () => {
  const instance = manager({ themeDiy: { enabled: () => true } })
  let spec!: HttpSpec
  const owner = {} as RuntimeSession
  await expect(instance.openRuntime('a', native, async specs => {
    spec = specs[0] as HttpSpec
    throw new Error('rejected')
  })).rejects.toThrow('rejected')
  await expect(post(spec, 'initialize', initialize)).rejects.toThrow()
  await instance.openRuntime('a', native, async specs => {
    spec = specs[0] as HttpSpec
    return owner
  }, () => false)
  await expect(post(spec, 'initialize', initialize)).rejects.toThrow()
  const entered = withResolvers<void>()
  const resume = withResolvers<RuntimeSession>()
  const opening = instance.openRuntime('a', native, async specs => {
    spec = specs[0] as HttpSpec
    entered.resolve()
    return resume.promise
  })
  await entered.promise
  await expect(instance.openRuntime('a', native, async () => owner)).rejects.toThrow('already open')
  await instance.close()
  resume.resolve(owner)
  await opening
  await expect(post(spec, 'initialize', initialize)).rejects.toThrow()
  expect(instance.begin('a', owner, 'late', new AbortController().signal)).toBeUndefined()
})

test('ACP new and resume carry fresh authorized specs and use the negotiated transport', async () => {
  const { createRuntimeHost } = await import('../runtime/controlPlane.js')
  const { createAntigravityDriver } = await import('../runtime/dshDriver.js')
  const host = createRuntimeHost()
  host.registerDriver(createAntigravityDriver({
    resolveCommand: installation => [process.execPath, installation.executablePath, 'acp', '--stdio'],
  }))
  const cwd = await mkdtemp(join(root, 'acp-'))
  const log = join(cwd, 'calls')
  const installation = {
    engineId: 'antigravity', driverId: 'antigravity-acp', installationId: 'local-fixture',
    executablePath: join(import.meta.dir, '../runtime/__fixtures__/fixtureAcpAgent.ts'),
    version: null, distribution: 'custom', location: { kind: 'local' },
  } as const
  const sessionId = 'fixture'
  const input = { sessionId, cwd, installationId: installation.installationId }
  const instance = manager({ themeDiy: { enabled: () => true } })
  let nativeSessionId: string | undefined
  let previousAuth: string | undefined
  try {
    for (const method of ['session/new', 'session/resume']) {
      const { connection, runId } = await host.connect({ installation, cwd, env: {
        FIXTURE_CALLS_MARKER: log,
        FIXTURE_AGENT_CAPABILITIES: JSON.stringify({ mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } }),
      } })
      const owner = await instance.openRuntime(sessionId, connection.capabilities, (mcpServers, systemPromptAppend) => nativeSessionId
        ? host.resumeSession({ ...input, nativeSessionId, mcpServers, systemPromptAppend })
        : host.openSession({ ...input, mcpServers, systemPromptAppend }), candidate => host.getSession(sessionId) === candidate)
      const calls = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      const params = calls.find(entry => entry.method === method).params
      expect(params._meta?.antigravity.systemPrompt.append).toContain('echoflow-theme-diy')
      expect(params._meta?.antigravity.systemPrompt.append).toContain('ThemeDiy')
      expect(params._meta?.antigravity.systemPrompt.append).not.toContain('computer-use')
      const [sent] = params.mcpServers
      expect(sent.name).toBe('echoflow-theme-diy')
      const authorization = sent.headers.find((header: { name: string }) => header.name === 'Authorization').value
      expect(authorization !== previousAuth).toBe(true)
      previousAuth = authorization
      const rpc = await client({ kind: 'http', name: sent.name, url: sent.url, headers: { Authorization: authorization } })
      const turn = instance.begin(sessionId, owner, method, new AbortController().signal)!
      expect((await rpc.call('ThemeDiy', { action: 'inspect' })).isError).toBe(true)
      turn.activate()
      expect(payload(await rpc.call('ThemeDiy', { action: 'inspect' })).operation).toBe('inspected')
      await turn.dispose()
      if (nativeSessionId) expect(owner.nativeSessionId).toBe(nativeSessionId)
      nativeSessionId = owner.nativeSessionId
      await instance.release(sessionId, owner)
      await host.closeSession(sessionId)
      await host.closeIdleConnection(installation.installationId, runId)
    }
  } finally {
    await host.close()
  }
})

test('the ThemeDiy estimate covers the advertised tool schema and instructions', async () => {
  const { estimateAntigravityThemeDiyTokens } = await import('./antigravityThemeDiyBridge.js')
  expect(estimateAntigravityThemeDiyTokens()).toBeGreaterThan(100)
})

test('a request with a streaming body cannot borrow the replacement turn grant', async () => {
  const received = withResolvers<void>()
  let observing = false
  let calls = 0
  let spec!: HttpSpec
  const instance = manager({ references: { tools: [read], async call() { calls++; return ok } } })
  const owner = await instance.openRuntime('local', native, async specs => {
    spec = specs[0] as HttpSpec
    return {} as RuntimeSession
  }, () => {
    if (observing) received.resolve()
    return true
  })
  const rpc = await client(spec)
  const turn = instance.begin('local', owner, 'one', new AbortController().signal)!
  turn.activate()
  const body = JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', id: 501, params: { name: 'ReadSession' } })
  const response = withResolvers<string>()
  const req = httpRequest(spec.url, {
    method: 'POST',
    headers: { ...spec.headers, ...rpc.headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
      accept: 'application/json, text/event-stream' },
  }, res => {
    let raw = ''
    res.setEncoding('utf8')
    res.on('data', chunk => { raw += chunk })
    res.on('end', () => response.resolve(raw))
  })
  req.on('error', response.reject)
  try {
    observing = true
    req.write(body.slice(0, 10))
    await received.promise
    instance.begin('local', owner, 'two', new AbortController().signal)!.activate()
    req.end(body.slice(10))
    expect(JSON.parse(await response.promise).result.isError).toBe(true)
    expect(calls).toBe(0)
  } finally {
    req.destroy()
  }
})

test('deleting an MCP transport clears its draft and rejects its old ID without closing a sibling route', async () => {
  const published: (string | null)[] = []
  const instance = manager({
    themeDiy: { enabled: () => true, preview(_id, theme) { published.push(theme?.name ?? null) } },
    references: { tools: [read], async call() { return ok } },
  })
  const a = await connect(instance)
  const spec = a.specs.find(entry => entry.name === 'echoflow-theme-diy')!
  const other = await client(a.specs.find(entry => entry.name !== spec.name)!)
  const rpc = await client(spec)
  a.begin().activate()
  expect(payload(await rpc.call('ThemeDiy', preview)).operation).toBe('previewed')
  const deleted = await fetch(spec.url, { method: 'DELETE', headers: { ...spec.headers, ...rpc.headers } })
  expect(deleted.status).toBe(200)
  expect(published).toEqual([preview.name, null])
  expect((await post(spec, 'tools/list', {}, rpc.headers)).status).toBe(404)
  const replacement = await client(spec)
  expect((await replacement.call('ThemeDiy', { action: 'save' })).isError).toBe(true)
  expect(await other.call('ReadSession', {})).toMatchObject(ok)
})

test.each(['acquire', 'verify'])('MCP cancellation during lock %s returns the late lock without starting activity', async stage => {
  await writeFile(config, '{"enabled":true}')
  const events: string[] = []
  const entered = withResolvers<void>()
  const ready = withResolvers<void>()
  let held: symbol | undefined
  const instance = manager({ computerUse: {
    createAdapter: () => adapter('linux', events),
    onActivity(event) { events.push(event.state) },
    lock: {
      async check() {
        if (stage === 'verify' && held) {
          entered.resolve()
          await ready.promise
        }
        return { kind: held ? 'held_by_self' : 'free' }
      },
      owns: turn => held !== undefined && held === turn,
      async acquire(turn) {
        if (stage === 'acquire') {
          entered.resolve()
          await ready.promise
        }
        held = turn
        return { kind: 'acquired', fresh: true }
      },
      async release() { held = undefined; events.push('released'); return true },
    },
  } })
  const a = await connect(instance)
  const spec = a.specs[0]!
  const rpc = await client(spec)
  a.begin().activate()
  const pending = rpc.call('desktop', click, 801)
  await entered.promise
  try {
    expect((await post(spec, 'notifications/cancelled', { requestId: 801 }, rpc.headers)).status).toBe(202)
  } finally {
    ready.resolve()
  }
  expect((await pending).isError).toBe(true)
  expect(events).toEqual(['released'])
  expect(await rpc.call('desktop', click)).toMatchObject(ok)
})

test.if(process.platform === 'linux')('default adapter uses the packaged fixture, product session, cursor cleanup and native shutdown', async () => {
  const { resolveAgentDesktopBinary } = await import('../../utils/computerUse/agentDesktopBinary.js')
  const instance = manager()
  const binary = join(root, 'fixture.asar.unpacked', 'src-tauri', 'binaries', 'agent-desktop')
  const log = join(root, 'native-calls')
  process.env.CLAUDE_APP_ROOT = join(root, 'fixture.asar')
  process.env.ECHOFLOW_TEST_CALLS = log
  try {
    await writeFile(config, '{"enabled":true}')
    expect(resolveAgentDesktopBinary()).toBeNull()
    expect((await connect(instance, 'absent')).specs).toEqual([])
    await mkdir(dirname(binary), { recursive: true })
    await writeFile(binary, `#!/usr/bin/env node
const argv = process.argv.slice(2)
const command = argv.find(arg => ['session', 'cursor-overlay', 'snapshot'].includes(arg))
require('node:fs').appendFileSync(process.env.ECHOFLOW_TEST_CALLS, JSON.stringify(argv) + '\\n')
console.log(JSON.stringify({ version: '2.5', ok: true, command, data: { session_id: 'mock', fixture: true } }))
`, { mode: 0o700 })
    expect(resolveAgentDesktopBinary()).toBe(binary)
    const a = await connect(instance, 'local-product')
    const rpc = await client(a.specs[0]!)
    expect(await rpc.list()).toEqual(['desktop'])
    expect(await Bun.file(log).exists()).toBe(false)
    const turn = a.begin()
    turn.activate()
    expect(payload(await rpc.call('desktop', { command: 'snapshot' }))).toMatchObject({ data: { fixture: true } })
    await turn.dispose()
    await instance.release('local-product', a.owner)
    const calls: string[][] = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(calls).toHaveLength(5)
    expect(calls[0]!.at(-1)).toEndWith('local-product')
    expect(calls[1]!.slice(0, 4)).toEqual(['--session', 'mock', 'cursor-overlay', 'enable'])
    expect(calls[2]).toEqual(['--session', 'mock', '--agent-id', 'main', 'snapshot'])
    expect(calls[3]).toEqual(['--session', 'mock', 'cursor-overlay', 'disable'])
    expect(calls[4]).toEqual(['--session', 'mock', 'session', 'end', 'mock'])
  } finally {
    await instance.close()
    delete process.env.CLAUDE_APP_ROOT
    delete process.env.ECHOFLOW_TEST_CALLS
  }
})

test('a rapid resume waits for the retiring owner to finish clearing its preview', async () => {
  const clearing = withResolvers<void>()
  const finish = withResolvers<void>()
  const events: string[] = []
  const instance = manager({ themeDiy: {
    enabled: () => true,
    async preview(_id, draft) {
      if (!draft) {
        clearing.resolve()
        await finish.promise
      }
      events.push(draft?.name ?? 'clear')
    },
  } })
  const a = await connect(instance)
  const rpc = await client(a.specs[0]!)
  a.begin().activate()
  await rpc.call('ThemeDiy', preview)
  const retired = instance.release('local', a.owner)
  await clearing.promise
  const resumed = instance.openRuntime('local', native, async () => {
    events.push('resume')
    return {} as RuntimeSession
  })
  await Promise.resolve()
  finish.resolve()
  await Promise.all([retired, resumed])
  expect(events).toEqual([preview.name, 'clear', 'resume'])
})

test('resume after a lost runtime owner revokes the old URL even before its late close arrives', async () => {
  const instance = manager({ references: { tools: [read], async call() { return ok } } })
  const a = await connect(instance)
  const rpc = await client(a.specs[0]!)
  a.begin().activate()
  a.invalidate()
  const b = await connect(instance)
  const resumed = await client(b.specs[0]!)
  await instance.release('local', a.owner)
  b.begin().activate()
  expect(await resumed.call('ReadSession', {})).toMatchObject(ok)
  const previousResponse = await post(a.specs[0]!, 'tools/list', {}, rpc.headers).catch(() => undefined)
  expect(previousResponse?.ok ?? false).toBe(false)
})

test('a lock held by another turn in this PID survives AGY dispatch and teardown', async () => {
  const { tryAcquireComputerUseLock, releaseComputerUseLock, isLockHeldLocally } = await import('../../utils/computerUse/computerUseLock.js')
  await writeFile(config, '{"enabled":true}')
  const holder = Symbol()
  const events: string[] = []
  expect(await tryAcquireComputerUseLock(holder)).toEqual({ kind: 'acquired', fresh: true })
  try {
    const instance = manager({ computerUse: { createAdapter: () => adapter('linux', events) } })
    const a = await connect(instance)
    const rpc = await client(a.specs[0]!)
    a.begin().activate()
    expect((await rpc.call('desktop', click)).isError).toBe(true)
    await instance.close()
    expect(events).toEqual([])
    expect(isLockHeldLocally(holder)).toBe(true)
  } finally {
    await releaseComputerUseLock(holder)
  }
})
