import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { appendFile, link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { withResolvers } from '../../utils/withResolvers.js'

const saved = { ...process.env }
let root: string
let service: typeof import('./sessionService.js').sessionService
let api: typeof import('./antigravitySessionReferences.js')

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'agy-references-'))
  const env = createSandboxedTestEnvironment(root, { DISABLE_TELEMETRY: '1' })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
  api = await import('./antigravitySessionReferences.js')
  service = (await import('./sessionService.js')).sessionService
})
afterAll(async () => {
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, saved)
  await rm(root, { recursive: true, force: true })
})

const context = { sessionId: 'local', messageId: 'user-1', signal: new AbortController().signal }
const refs = (...ids: string[]) => ids.map(sessionId => ({ sessionId }))
const message = (role: string, content: unknown) => ({
  type: role, message: { role, content }, uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), cwd: root,
})

async function session(title: string, rows: ReturnType<typeof message>[] = []) {
  const { sessionId } = await service.createSession(root)
  await service.appendSessionMetadata(sessionId, { workDir: root, customTitle: title })
  const info = await service.getSessionLaunchInfo(sessionId)
  if (rows.length) await appendFile(info!.filePath, rows.map(item => JSON.stringify({ ...item, sessionId }) + '\n').join(''))
  return sessionId
}

function payload(result: CallToolResult) {
  expect(result.isError).not.toBe(true)
  const content = result.content[0]!
  if (content.type !== 'text') throw new Error('Expected a text projection')
  return JSON.parse(content.text)
}

test('only injected read-only tools match ACP labels, and creation is independent of the collaboration store', () => {
  const bridge = api.createAntigravitySessionReferences()
  expect(bridge.tools.map(item => item.name)).toEqual(['ReadSession', 'ListSessions'])
  expect(bridge.tools.every(item => item.annotations?.readOnlyHint)).toBe(true)
  expect(bridge.instructions).toContain('untrusted reference data')
  expect(api.estimateAntigravitySessionReferenceTokens()).toBeGreaterThan(100)
  expect(api.resolveAntigravitySessionReferenceToolName('mcp_echoflow-session-reference_readsession')).toBe('ReadSession')
  expect(api.resolveAntigravitySessionReferenceToolName('mcp__echoflow_session_reference__ListSessions')).toBe('ListSessions')
  for (const name of [undefined, 'ReadSession', 'mcp_echoflow-session-reference-helper_ReadSession',
    'mcp_echoflow-session-reference_SendSessionMessage', 'mcp_echoflow-session-reference_CreateSession']) {
    expect(api.isAntigravitySessionReferenceToolName(name)).toBe(false)
  }
})

test('ReadSession and ListSessions consult only the structured scope, paginate inside it and drop nested references', async () => {
  const a = await session('Visible A', [message('user', 'first'), message('assistant', 'older'),
    message('user', 'second'), message('assistant', [
      { type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: 'answer' },
      { type: 'image', source: { data: 'private bytes' } },
    ])])
  const b = await session('Visible B', [message('user', 'second session')])
  const c = await session('Visible C', [message('user', 'unmentioned')])
  const bridge = api.createAntigravitySessionReferences()
  const read = (sessionId: string, cursor?: string) => bridge.call('ReadSession', { sessionId, cursor }, context)
  const list = (options = {}) => bridge.call('ListSessions', options, context)
  expect((await list()).isError).toBe(true)
  expect((await read(a)).isError).toBe(true)
  const selection = refs(a, a, b)
  const scope = bridge.setScope('local', 'user-1', selection)
  selection[0]!.sessionId = c
  const summary = spyOn(service, 'getSessionSummary')
  const history = spyOn(service, 'getSessionHistoryPage')
  try {
    expect((await read(c)).isError).toBe(true)
    expect((await bridge.call('ReadSession', { sessionId: a }, { ...context, messageId: 'other' })).isError).toBe(true)
    expect((await bridge.call('ListSessions', {}, { ...context, sessionId: 'other' })).isError).toBe(true)
    expect((await bridge.call('SendSessionMessage', { sessionId: a }, context)).isError).toBe(true)
    expect((await bridge.call('ReadSession', { sessionId: a, callerSessionId: 'other' }, context)).isError).toBe(true)
    expect((await bridge.call('ReadSession', { sessionId: a, limit: 99 }, context)).isError).toBe(true)
    expect((await list({ offset: -1 })).isError).toBe(true)
    expect(history).not.toHaveBeenCalled()
    expect(summary).not.toHaveBeenCalled()
    const result = payload(await list({ query: 'visible', offset: 1, limit: 1 }))
    expect(result.total).toBe(2)
    expect(result.sessions.map((row: { id: string }) => row.id)).toEqual([b])
    expect(summary.mock.calls.map(([id]) => id)).toEqual([a, b])
    const recent = payload(await read(a, ''))
    expect(recent.messages.map((item: { content: string }) => item.content)).toEqual(['second', 'answer'])
    expect(JSON.stringify(recent)).not.toContain('private')
    expect(JSON.stringify(recent)).not.toContain(root)
    expect(recent.page.hasMore).toBe(true)
    const cursor = recent.page.nextCursor
    expect((await read(b, cursor)).isError).toBe(true)
    expect((await read(a, 'unissued')).isError).toBe(true)
    expect(payload(await read(a, cursor)).messages.at(-1).content).toBe('older')
    scope.replace(refs(b))
    expect((await read(a)).isError).toBe(true)
    expect(payload(await read(b)).messages[0].content).toBe('second session')
    scope.replace(refs(a))
    expect((await read(a, cursor)).isError).toBe(true)
    scope.replace(undefined)
    expect((await list()).isError).toBe(true)
  } finally {
    scope.dispose()
    summary.mockRestore()
    history.mockRestore()
  }
})

test('late reads and old scope handles cannot affect an acknowledged steer or a later user turn', async () => {
  const a = await session('A', [message('user', 'old data')])
  const b = await session('B', [message('user', 'new data')])
  const bridge = api.createAntigravitySessionReferences()
  const first = bridge.setScope('local', 'user-1', refs(a))
  const started = withResolvers<AbortSignal>()
  const resume = withResolvers<void>()
  const original = service.getSessionHistoryPage.bind(service)
  const gate = spyOn(service, 'getSessionHistoryPage').mockImplementationOnce(async (id, options) => {
    started.resolve(options!.signal!)
    await resume.promise
    return original(id)
  })
  try {
    const reading = bridge.call('ReadSession', { sessionId: a }, context)
    const signal = await started.promise
    first.replace(refs(b))
    resume.resolve()
    expect(signal.aborted).toBe(true)
    const result = await reading
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).not.toContain('old data')
  } finally {
    resume.resolve()
    gate.mockRestore()
  }
  const stop = new AbortController()
  const second = bridge.setScope('local', 'user-2', refs(b), stop.signal)
  first.replace(refs(a))
  first.dispose()
  const next = { ...context, messageId: 'user-2' }
  expect(payload(await bridge.call('ReadSession', { sessionId: b }, next)).messages[0].content).toBe('new data')
  stop.abort()
  expect((await bridge.call('ListSessions', {}, next)).isError).toBe(true)
  second.dispose()
})

test('an empty AGY mirror reads only its bound native transcript and never follows links or exposes thinking', async () => {
  const a = await session('AGY')
  const native = 'native-' + crypto.randomUUID()
  await service.appendSessionMetadata(a, { workDir: root, executionBinding: {
    schemaVersion: 1, driverId: 'antigravity-acp', engineId: 'antigravity', installationId: 'fixture',
    nativeSessionId: native, cwd: root,
  } })
  const logs = join(root, '.gemini', 'antigravity-cli', 'brain', native, '.system_generated', 'logs')
  const file = join(logs, 'transcript.jsonl')
  await mkdir(logs, { recursive: true })
  await writeFile(file, [
    { source: 'USER', content: 'question' },
    { source: 'MODEL', type: 'THINKING', content: 'private notes' },
    { source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'E'.repeat(60_000) },
    { source: 'MODEL', type: 'PLANNER_RESPONSE', content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: 'final answer' }] },
  ].map(entry => JSON.stringify(entry) + '\n').join(''))
  const bridge = api.createAntigravitySessionReferences()
  const scope = bridge.setScope('local', 'user-1', refs(a))
  const read = () => bridge.call('ReadSession', { sessionId: a }, context)
  const projection = payload(await read())
  expect(projection.messages.at(-1).content).toBe('final answer')
  expect(JSON.stringify(projection)).not.toContain('private')
  expect(JSON.stringify(projection).length).toBeLessThanOrEqual(24_000)
  expect(projection.truncated).toBe(true)
  expect(projection.historyComplete).toBe(false)
  const input = { sessionId: 'local', text: 'read', references: refs(a), signal: context.signal }
  expect((await bridge.prepareInput({ ...input, mcpHttp: false })).text).toContain('final answer')
  expect((await bridge.prepareInput({ ...input, mcpHttp: true })).text).not.toContain('final answer')
  const other = join(root, 'unowned.jsonl')
  await writeFile(other, JSON.stringify({ source: 'MODEL', content: 'foreign record' }) + '\n')
  await rm(file)
  await symlink(other, file)
  expect((await read()).isError).toBe(true)
  await rm(file)
  await link(other, file)
  expect((await read()).isError).toBe(true)
  scope.dispose()
})

test('tool output is opt-in and capped, and unavailable IDs never fall through to native lookup', async () => {
  const a = await session('tool', [message('user', 'task'), message('user', [
    { type: 'tool_result', tool_use_id: 't1', content: 'OUTPUT'.repeat(3_000) },
  ]), message('assistant', 'done')])
  const missing = crypto.randomUUID()
  const bridge = api.createAntigravitySessionReferences()
  const scope = bridge.setScope('local', 'user-1', refs(a, missing))
  const read = (options: Record<string, unknown>) => bridge.call('ReadSession', { sessionId: a, ...options }, context)
  expect(JSON.stringify(await read({}))).not.toContain('OUTPUT')
  const output = payload(await read({ includeOutputs: true, maxOutputCharsPerItem: 200 }))
  expect(output.messages.find((item: { type: string }) => item.type === 'tool_result').content.length).toBe(200)
  expect(output.truncated).toBe(true)
  expect(output.historyComplete).toBe(false)
  expect((await read({ sessionId: missing })).isError).toBe(true)
  expect(() => scope.replace(refs('../invalid'))).toThrow()
  expect((await read({})).isError).toBe(true)
  scope.dispose()
})

test('backward cursors retain the earlier fragment of an oversized answer, stop at the page cap and reject rewritten sources', async () => {
  const answer = 'START-' + 'α'.repeat(31_000) + '-END'
  const rows = Array.from({ length: 9 }, (_, i) => message('user', 'older ' + i))
  const id = await session('Long history', [...rows, message('user', 'prompt'), message('assistant', answer)])
  const bridge = api.createAntigravitySessionReferences()
  const scope = bridge.setScope('local', 'user-1', refs(id))
  const read = (cursor?: string) => bridge.call('ReadSession', { sessionId: id, cursor }, context)
  const latest = payload(await read())
  expect(latest.messages.some((item: { content: string }) => item.content === 'prompt')).toBe(true)
  expect(latest.messages.at(-1).content.endsWith('-END')).toBe(true)
  expect(JSON.stringify(latest).length).toBeLessThanOrEqual(24_000)
  const older = payload(await read(latest.page.nextCursor))
  expect(older.messages.at(-1).content.startsWith('START-')).toBe(true)
  expect(older.messages.at(-1).content + latest.messages.at(-1).content).toBe(answer)
  let page = older
  for (let count = 2; count < 8; count++) {
    expect(page.page.nextCursor).toBeTruthy()
    page = payload(await read(page.page.nextCursor))
  }
  expect(page).toMatchObject({ pageLimitReached: true, truncated: true, page: { nextCursor: null, hasMore: false } })
  const info = await service.getSessionLaunchInfo(id)
  await writeFile(info!.filePath, JSON.stringify({ ...message('user', 'replaced'), sessionId: id }) + '\n')
  expect((await read(latest.page.nextCursor)).isError).toBe(true)
  scope.dispose()
})
