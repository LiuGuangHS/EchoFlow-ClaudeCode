import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, expect, it } from 'bun:test'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { handleActivityStatsApi } from '../api/activityStats.js'
import { LOCAL_ACCESS_TOKEN_ENV } from '../localAccessAuth.js'
import { mergeActivityStats } from './antigravityStats.js'
import type { ClaudeCodeStats } from '../../utils/stats.js'

let sandbox: string
let fixtureTime: number
const original = {
  HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  GEMINI_HOME: process.env.GEMINI_HOME, [LOCAL_ACCESS_TOKEN_ENV]: process.env[LOCAL_ACCESS_TOKEN_ENV],
}

beforeEach(async () => {
  fixtureTime = Math.floor(Date.now() / 1000)
  sandbox = await mkdtemp(join(tmpdir(), 'activity-native-'))
  process.env.HOME = sandbox
  process.env.CLAUDE_CONFIG_DIR = join(sandbox, 'local')
  delete process.env.GEMINI_HOME
})

afterEach(async () => {
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(sandbox, { recursive: true, force: true })
})

function varint(input: number | bigint): number[] {
  let value = BigInt(input)
  const result: number[] = []
  while (value > 127n) {
    result.push(Number(value & 127n) + 128)
    value >>= 7n
  }
  return result.concat(Number(value))
}

function field(tag: number, value: number | bigint | number[] | string): number[] {
  if (typeof value === 'number' || typeof value === 'bigint') return varint(tag * 8).concat(varint(value))
  const bytes = typeof value === 'string' ? [...Buffer.from(value)] : value
  return varint(tag * 8 + 2).concat(varint(bytes.length), bytes)
}

const root = (name = 'antigravity') => join(sandbox, '.gemini', name)
const dbFile = (id: string, name?: string) => join(root(name), 'conversations', id + '.db')

async function fixture(path: string, model: string) {
  await mkdir(dirname(path), { recursive: true })
  const db = new Database(path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB)')
  db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB)')
  db.run('INSERT INTO gen_metadata VALUES(0, ?)', [Buffer.from(field(1, field(19, model)))])
  return db
}

function step(db: Database, usage: number[], reference: number[] = [], status = 3, elapsed = 0) {
  const timestamp = fixtureTime - elapsed
  const bytes = field(1, field(1, timestamp)).concat(field(9, field(1, 99999).concat(usage)), field(20, reference))
  db.run('INSERT INTO steps(step_type, status, metadata) VALUES(15, ?, ?)', [status, Buffer.from(bytes)])
}

async function request(source = '', range = 'all') {
  const url = new URL('http://127.0.0.1/api/activity-stats/' + range + source)
  return handleActivityStatsApi(new Request(url), url, ['api', 'activity-stats', range])
}

async function stats(source = '', range = 'all') {
  const response = await request(source, range)
  expect(response.status).toBe(200)
  return await response.json() as { source: string; stats: ClaudeCodeStats }
}

it('routes all, Claude and Antigravity independently and counts only completed, owned planner steps', async () => {
  const path = dbFile('native')
  const db = await fixture(path, 'gemini-pro-orchestrator')
  try {
    step(db, [2, 4, 5, 9, 10].flatMap(tag => field(tag, tag)), [], 3, 120)
    step(db, field(3, 8).concat(field(9, 2), field(5, 2n ** 64n - 1n)), field(4, 'native'))
    step(db, field(2, 700), field(4, 'other'))
    step(db, field(2, 400), [], 1)
    db.run('INSERT INTO steps(step_type,status,metadata) VALUES(15,3,?)', [Buffer.from([10, 255])])
    db.run('INSERT INTO steps(step_type,status,metadata) VALUES(15,3,?)', [Buffer.from([0x4a, 2, 8, 1])])
  } finally { db.close() }
  const project = join(sandbox, 'local', 'projects', 'test')
  await mkdir(project, { recursive: true })
  await writeFile(join(project, 'local.jsonl'), JSON.stringify({
    type: 'assistant', timestamp: new Date().toISOString(),
    message: { id: 'm', role: 'assistant', content: [], model: 'local', usage: { output_tokens: 11 } },
  }) + '\n')
  const before = await readFile(path)
  const native = await stats('?source=antigravity', '7d')
  expect(native.source).toBe('antigravity')
  expect(native.stats.totalSessions).toBe(1)
  expect(native.stats.longestSession?.sessionId).toBe('antigravity:native')
  expect(native.stats.longestSession?.duration).toBe(120000)
  expect(native.stats.modelUsage).toMatchObject({
    'gemini-4-carbon': { inputTokens: 2, outputTokens: 27, cacheCreationInputTokens: 4, cacheReadInputTokens: 5 },
  })
  expect(native.stats.unpricedModels).toEqual(['gemini-4-carbon'])
  const combined = await stats()
  expect(combined.source).toBe('all')
  expect(combined.stats.totalSessions).toBe(2)
  expect(combined.stats.modelUsage.local?.outputTokens).toBe(11)
  expect(combined.stats.modelUsage['gemini-4-carbon']?.outputTokens).toBe(27)
  expect(Object.keys((await stats('?source=claude')).stats.modelUsage)).toEqual(['local'])
  expect((await request('?source=other')).status).toBe(400)
  expect(await readFile(path)).toEqual(before)
  expect(await readdir(dirname(path))).toEqual(['native.db'])
})

it('reads active WAL through a symlink, deduplicates roots, and invalidates same-session totals on a new step', async () => {
  const real = join(sandbox, 'separate', 'active.db')
  const db = await fixture(real, 'Claude Opus 5.5 (High)')
  try {
    await mkdir(dirname(dbFile('shared')), { recursive: true })
    await symlink(real, dbFile('shared'))
    const other = await fixture(dbFile('SHARED', 'antigravity-cli'), 'Claude Opus 5.5 (High)')
    step(other, field(2, 33))
    other.close()
    step(db, field(2, 33))
    const source = '?source=antigravity'
    const [one, two] = await Promise.all([stats(source), stats(source)])
    expect(one.stats.totalSessions).toBe(1)
    expect(one.stats.modelUsage['claude-opus-5-5']?.inputTokens).toBe(33)
    expect(two.stats).toEqual(one.stats)
    step(db, field(2, 4))
    const next = await stats(source)
    expect(next.stats.modelUsage['claude-opus-5-5']?.inputTokens).toBe(37)
    expect(next.stats.modelUsage['claude-opus-5-5']?.costUSD).toBeGreaterThan(0)
  } finally { db.close() }
})

it('combines actual hourly distributions and leaves an ambiguous peak unknown', async () => {
  const { stats: empty } = await stats('?source=antigravity')
  const base = { ...empty, totalSessions: 6, peakActivityHour: 1, hourCounts: { 1: 3, 2: 2, 3: 1 } }
  const native = { ...empty, totalSessions: 5, peakActivityHour: 3, hourCounts: { 2: 2, 3: 3 } }
  expect(mergeActivityStats(base, native, new Date()).peakActivityHour).toBe(2)
  const legacy = { ...empty, totalSessions: 6, peakActivityHour: 1 }
  expect(mergeActivityStats(legacy, native, new Date()).peakActivityHour).toBeNull()
})

it('combines native planner tokens with local requests inside five hours only', async () => {
  const db = await fixture(dbFile('rolling'), 'native')
  try {
    step(db, field(2, 1000).concat(field(3, 500), field(5, 3000)))
    step(db, field(2, 9999), [], 3, 6 * 3600)
  } finally { db.close() }
  const project = join(sandbox, 'local', 'projects', 'test')
  await mkdir(project, { recursive: true })
  await writeFile(join(project, 'local.jsonl'), JSON.stringify({
    type: 'assistant', timestamp: new Date().toISOString(), requestId: 'one',
    message: { id: 'm', model: 'local', usage: { input_tokens: 1100, output_tokens: 400, cache_read_input_tokens: 500 } },
  }) + '\n')
  process.env[LOCAL_ACCESS_TOKEN_ENV] = 'rolling-fixture'
  const rolling = async (source: string) => {
    const url = new URL('http://127.0.0.1/api/activity-stats/rolling?source=' + source)
    const req = new Request(url, { headers: { Authorization: 'Bearer rolling-fixture' } })
    const response = await handleActivityStatsApi(req, url, ['api', 'activity-stats', 'rolling'])
    expect(response.status).toBe(200)
    return await response.json()
  }
  expect(await rolling('antigravity')).toMatchObject({ totalTokens: 4500, sessionCount: 1, turnCount: 1 })
  expect(await rolling('all')).toMatchObject({
    totalTokens: 6500, inputTokens: 2100, outputTokens: 900, cacheReadTokens: 3500,
    byModel: { local: 2000, native: 4500 }, sessionCount: 2, turnCount: 2,
  })
})

it('joins legacy generation usage to the next planner index and falls past an empty full transcript', async () => {
  const db = await fixture(dbFile('old'), 'unused')
  const generation = field(4, field(2, 7).concat(field(10, 13))).concat(
    field(20, [0xff]),
    field(20, field(1, 'last_step_index').concat(field(2, '2'))),
    field(20, field(1, 'unknown')),
    field(21, 'Gemini 4 Neon (High)'),
  )
  db.run('INSERT INTO gen_metadata VALUES(1,?)', [Buffer.from(field(1, generation))])
  db.close()
  const logs = join(root(), 'brain', 'old', '.system_generated', 'logs')
  await mkdir(logs, { recursive: true })
  const row = JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 3, created_at: '2021-05-01T00:00:00Z' })
  await writeFile(join(logs, 'transcript_full.jsonl'), '')
  await writeFile(join(logs, 'transcript.jsonl'), [row, 'broken', row].join('\n'))
  const source = '?source=antigravity'
  const legacy = await stats(source)
  expect(legacy.stats.dailyModelTokens).toEqual([{ date: '2021-05-01', tokensByModel: { 'gemini-4-neon': 20 } }])
  expect((await stats(source, '30d')).stats.totalSessions).toBe(0)
})

it('fills gaps in a partial full log without charging the same legacy generation twice', async () => {
  const db = await fixture(dbFile('partial'), 'unused')
  try {
    for (const index of [1, 2]) {
      const entry = field(4, field(2, index)).concat(
        field(20, field(1, 'last_step_index').concat(field(2, String(index)))),
        field(21, 'legacy'),
      )
      db.run('INSERT INTO gen_metadata VALUES(?,?)', [index, Buffer.from(field(1, entry))])
    }
  } finally { db.close() }
  const logs = join(root(), 'brain', 'partial', '.system_generated', 'logs')
  await mkdir(logs, { recursive: true })
  const rows = [2, 3].map(step_index => JSON.stringify({
    type: 'PLANNER_RESPONSE', step_index, created_at: '2021-05-01T00:00:00Z',
  }))
  await writeFile(join(logs, 'transcript_full.jsonl'), rows[0]!)
  await writeFile(join(logs, 'transcript.jsonl'), rows.join('\n'))
  const result = await stats('?source=antigravity')
  expect(result.stats.modelUsage.legacy?.inputTokens).toBe(3)
  expect(result.stats.totalMessages).toBe(2)
})
