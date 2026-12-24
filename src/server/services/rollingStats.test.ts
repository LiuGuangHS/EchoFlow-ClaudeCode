import { afterEach, beforeEach, expect, it, setSystemTime, spyOn } from 'bun:test'
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LOCAL_ACCESS_TOKEN_ENV } from '../localAccessAuth.js'
import { handleApiRequest } from '../router.js'
import { withHistoryReadBudget } from './boundedSessionHistory.js'
import { discoverActivityTranscriptSources, localIndexCoordinator } from './localIndex/coordinator.js'
import { openLocalIndexDatabase } from './localIndex/database.js'
import { createSessionIndex } from './localIndex/sessionIndex.js'
import { createSessionProjector } from './localIndex/sessionProjector.js'
import { getRollingStats } from './rollingStats.js'

const original = {
  HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  GEMINI_HOME: process.env.GEMINI_HOME, [LOCAL_ACCESS_TOKEN_ENV]: process.env[LOCAL_ACCESS_TOKEN_ENV],
}
const token = 'local-stats-fixture'
const now = Date.now()
const hour = 60 * 60 * 1000
let scope: string
let project: string

beforeEach(async () => {
  scope = await mkdtemp(join(tmpdir(), 'rolling-stats-'))
  project = join(scope, 'projects', 'one')
  await mkdir(project, { recursive: true })
  Object.assign(process.env, {
    HOME: scope, CLAUDE_CONFIG_DIR: scope, GEMINI_HOME: join(scope, 'native'), [LOCAL_ACCESS_TOKEN_ENV]: token,
  })
  setSystemTime(new Date(now))
})

afterEach(async () => {
  setSystemTime()
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(scope, { recursive: true, force: true })
})

function line(output: number, requestId?: string, age = hour, overrides = {}) {
  return JSON.stringify({
    type: 'assistant', timestamp: new Date(now - age).toISOString(), requestId,
    message: { id: 'same', model: 'local', content: [], usage: { output_tokens: output } }, ...overrides,
  }) + '\n'
}

async function request(source = 'all', credential = token) {
  const url = new URL('http://127.0.0.1/api/activity-stats/rolling?source=' + source)
  return handleApiRequest(new Request(url, {
    headers: credential ? { Authorization: 'Bearer ' + credential } : {},
  }), url)
}

async function read(source = 'all') {
  const response = await request(source)
  expect(response.status).toBe(200)
  return await response.json()
}

it('limits the rolling window to authenticated desktop reads and validates the source', async () => {
  expect((await request('all', '')).status).toBe(403)
  expect((await request('all', 'different')).status).toBe(403)
  expect((await request('other')).status).toBe(400)
  expect(await read()).toMatchObject({ windowHours: 5, totalTokens: 0, sessionCount: 0, turnCount: 0 })
})

it('releases a cancelled reader while another window waits on the same scan', async () => {
  await writeFile(join(project, 'live.jsonl'), line(12, 'live'))
  const gate = Promise.withResolvers<void>()
  const busy = [0, 1].map(() => withHistoryReadBudget(undefined, () => gate.promise, 'metadata'))
  const controller = new AbortController()
  const abandoned = getRollingStats('claude', controller.signal).catch(error => error)
  const remaining = getRollingStats('claude')
  controller.abort()
  try {
    const result = await Promise.race([abandoned, new Promise(resolve => setImmediate(() => resolve('waiting')))])
    expect(result).toBe(controller.signal.reason)
  } finally {
    gate.resolve()
    await Promise.all(busy)
    expect(await remaining).toMatchObject({ totalTokens: 12, turnCount: 1 })
  }
})

it('accounts only for window deltas, preserves legacy file scope and distinguishes unrelated requests', async () => {
  const agents = join(project, 'parent', 'subagents', 'run')
  await mkdir(agents, { recursive: true })
  const parent = join(project, 'parent.jsonl')
  await writeFile(parent, line(3, 'copied', 6 * hour) + line(60, 'shadow', hour, { isSidechain: true }))
  await utimes(parent, new Date(now - 6 * hour), new Date(now - 6 * hour))
  const file = join(agents, 'agent-worker.jsonl')
  await writeFile(file, line(7, 'copied', hour, { isSidechain: true }) + line(7, 'copied') +
    line(2, 'next') + line(3) + line(3) + line(99, 'fork', hour, { forkedFrom: { sessionId: 'p', messageUuid: 'm' } }))
  await writeFile(join(agents, 'agent-old.jsonl'), line(3))
  await writeFile(join(project, 'other.jsonl'), line(7, 'copied') + line(99, 'future', -hour) + line(99, 'past', 6 * hour))
  await writeFile(join(project, 'wrapper.jsonl'), line(99, 'mirror') +
    JSON.stringify({ type: 'session-meta', executionBinding: { driverId: 'antigravity-acp' } }) + '\n')
  expect(await read('claude')).toMatchObject({
    source: 'claude', totalTokens: 19, outputTokens: 19, sessionCount: 2, turnCount: 5, byModel: { local: 19 },
  })
  expect(await read('antigravity')).toMatchObject({ totalTokens: 0 })
})

it('coalesces a live indexed read, expires the first sample and falls back if a locator became stale', async () => {
  const path = join(project, 'example.jsonl')
  await writeFile(path, line(9, 'expiring', 5 * hour - 5000))
  const database = openLocalIndexDatabase({ path: join(scope, 'index.sqlite') })
  const index = createSessionIndex(database)
  const spy = spyOn(localIndexCoordinator, 'getSessionEntryLocators').mockImplementation(index.getSessionEntryLocators)
  try {
    const source = await discoverActivityTranscriptSources(scope, new AbortController().signal)
    await createSessionProjector({ database, index, scope }).projectSource(source.candidates[0]!)
    const pair = await Promise.all([read(), read()])
    expect(pair[0]).toEqual(pair[1])
    expect(pair[0]).toMatchObject({ totalTokens: 9 })
    expect(spy).toHaveBeenCalledTimes(1)
    await appendFile(path, line(4, 'new'))
    expect(await read()).toMatchObject({ totalTokens: 9 })
    setSystemTime(new Date(now + 6000))
    expect(await read()).toMatchObject({ totalTokens: 4 })
    await appendFile(path, line(2, 'later'))
    setSystemTime(new Date(now + 37000))
    expect(await read()).toMatchObject({ totalTokens: 6 })
  } finally {
    spy.mockRestore()
    database.close()
  }
})

it('reads past oversized media, discards malformed and partial lines, and includes cache and advisor calls', async () => {
  const reply = line(0, 'bill', hour, { message: {
    id: 'bill', model: 'local', usage: {
      input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 5,
      cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 3 },
      iterations: [{ type: 'advisor_message', model: 'advisor', output_tokens: 6 }],
    },
  } })
  const head = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(9 * 1024 * 1024) } })
  await writeFile(join(project, 'huge.jsonl'), head + '\ninvalid\nnull\n' + reply + reply + line(20, 'pending').trim())
  expect(await read()).toMatchObject({
    totalTokens: 30, inputTokens: 10, outputTokens: 8, cacheReadTokens: 5, cacheCreationTokens: 7,
    byModel: { local: 24, advisor: 6 }, sessionCount: 1, turnCount: 1,
  })
})

it('retains usage at the end of an oversized tool input on the unindexed path', async () => {
  const body = line(0, 'oversized', hour, { message: {
    id: 'large', model: 'local', content: [{ type: 'tool_use', name: 'Write', input: { content: 'x'.repeat(9 * 1024 * 1024) } }],
    usage: { output_tokens: 8 },
  } })
  await writeFile(join(project, 'tool.jsonl'), line(3, 'start') + body + line(4, 'end'))
  expect(await read()).toMatchObject({ totalTokens: 15, turnCount: 3, sessionCount: 1 })
})
