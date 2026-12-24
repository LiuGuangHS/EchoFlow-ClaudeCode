import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { aggregateClaudeCodeStatsForRange } from '../stats.js'
import { isAntigravityWrapper, usageReports } from '../usageAccounting.js'
import { getStatsCachePath, getYesterdayDateString, loadStatsCache, saveStatsCache } from '../statsCache.js'

let directory: string
let previous: string | undefined

beforeEach(async () => {
  previous = process.env.CLAUDE_CONFIG_DIR
  directory = await mkdtemp(join(tmpdir(), 'stats-cache-upgrade-'))
  process.env.CLAUDE_CONFIG_DIR = directory
})

afterEach(async () => {
  if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previous
  await rm(directory, { recursive: true, force: true })
})

test('recomputes v8 parent and worker copies once and preserves cache extensions', async () => {
  const date = getYesterdayDateString()
  const project = join(directory, 'projects', 'fixture')
  const workers = join(project, 'parent', 'subagents')
  await mkdir(workers, { recursive: true })
  const entry = JSON.stringify({
    type: 'assistant', uuid: 'block', requestId: 'req', timestamp: date + 'T12:00:00.000Z',
    message: { id: 'reply', role: 'assistant', model: 'fixture', content: [], usage: { output_tokens: 7 } },
  }) + '\n'
  await writeFile(join(project, 'parent.jsonl'), entry)
  await writeFile(join(workers, 'agent-worker.jsonl'), entry)
  const extension = { future: { nested: ['keep'] } }
  const old = {
    ...await loadStatsCache(), version: 8, lastComputedDate: date, extension,
    totalSessions: 1, totalMessages: 1,
    dailyActivity: [{ date, sessionCount: 1, messageCount: 1, toolCallCount: 0, extension }],
    dailyModelTokens: [{ date, tokensByModel: { fixture: 14 }, extension }],
    modelUsage: { fixture: { outputTokens: 14, extension } },
  }
  await writeFile(getStatsCachePath(), JSON.stringify(old))
  for (const attempt of ['rebuild', 'reopen']) {
    const stats = await aggregateClaudeCodeStatsForRange('all')
    expect(stats.modelUsage.fixture?.outputTokens, attempt).toBe(7)
    expect(JSON.parse(await readFile(getStatsCachePath(), 'utf8'))).toMatchObject({
      version: 9, extension,
      dailyActivity: [{ date, extension }],
      dailyModelTokens: [{ date, tokensByModel: { fixture: 7 }, extension }],
      modelUsage: { fixture: { outputTokens: 7, extension } },
    })
  }
})

test('does not overwrite a future cache even if it arrived after the read', async () => {
  const cache = await loadStatsCache()
  const original = JSON.stringify({ ...cache, version: cache.version + 1, extension: 'future' }, null, 2)
  await writeFile(getStatsCachePath(), original)
  await saveStatsCache(cache)
  expect(await readFile(getStatsCachePath(), 'utf8')).toBe(original)
  await saveStatsCache(await loadStatsCache())
  expect(await readFile(getStatsCachePath(), 'utf8')).toBe(original)
})

test('rebuilds damaged daily rows without losing well-formed extensions', async () => {
  const empty = await loadStatsCache()
  const date = getYesterdayDateString()
  const activity = { date, sessionCount: 1, messageCount: 2, toolCallCount: 0 }
  const broken = {
    ...empty, lastComputedDate: date, extra: { retained: true },
    dailyActivity: [null, { ...activity, comment: 'retained' }],
    dailyModelTokens: [{ date, tokensByModel: { old: -4 } }],
  }
  await writeFile(getStatsCachePath(), JSON.stringify(broken))
  expect((await loadStatsCache()).lastComputedDate).toBeNull()
  await saveStatsCache({ ...empty, lastComputedDate: date, dailyActivity: [activity] })
  expect(JSON.parse(await readFile(getStatsCachePath(), 'utf8'))).toMatchObject({
    extra: broken.extra, dailyActivity: [{ ...activity, comment: 'retained' }], dailyModelTokens: [],
  })
})

test.each([
  { modelUsage: { opus: null } },
  { modelUsage: { opus: { inputTokens: '7' } } },
  { hourCounts: { 12: '3' } },
  { hourCounts: { 24: 1 } },
  { toolUsage: { Edit: -1 } },
  { skillUsage: [] },
])('rejects damaged cached counters %j before aggregation', async damaged => {
  const cache = { ...await loadStatsCache(), lastComputedDate: getYesterdayDateString(), ...damaged }
  await writeFile(getStatsCachePath(), JSON.stringify(cache))
  expect((await loadStatsCache()).lastComputedDate).toBeNull()
})

test('keeps independent counters when malformed usage precedes a valid cumulative block', () => {
  const invalid = JSON.parse('{"input_tokens":-10,"output_tokens":"99","cache_read_input_tokens":1e400,"cache_creation":{"ephemeral_5m_input_tokens":5,"ephemeral_1h_input_tokens":-1},"speed":false}')
  expect(usageReports('m', invalid)[0]).toEqual({
    model: 'm', speed: undefined, suffix: '',
    tokens: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 5, webSearchRequests: 0 },
  })
})

test('requires explicit Antigravity provenance to omit an ACP wrapper', () => {
  const native = { type: 'session-meta', runtimeProviderId: 'antigravity-acp' }
  expect(isAntigravityWrapper([native, { type: 'user' }])).toBe(true)
  expect(isAntigravityWrapper([{ type: 'session-meta', runtimeModelId: 'gemini-4-neon' }])).toBe(false)
  expect(isAntigravityWrapper([native, { type: 'session-meta', runtimeProviderId: null }])).toBe(false)
})
