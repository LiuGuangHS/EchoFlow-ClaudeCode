import { constants, Database } from 'bun:sqlite'
import { createReadStream } from 'node:fs'
import { copyFile, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import {
  countUtcCalendarDaysInclusive, processedStatsToClaudeCodeStats, resolveStatsDateRange,
  type ClaudeCodeStats, type DailyActivity, type ProcessedStats, type StatsDateRange,
} from '../../utils/stats.js'
import { activeGapMs, estimateCostUSD, type PricedTokens } from '../../utils/usageAccounting.js'

type WireField = number | Uint8Array
type Message = {
  number(tag: number): number
  text(tag: number): string
  child(tag: number): Message | undefined
  attributes: Uint8Array[]
}
type Step = PricedTokens & { model: string; time: number }
type Generation = { model: string; usage?: PricedTokens; nextStep?: number }
type Session = { id: string; steps: Step[] }

// Read only the scalar and nested fields needed for accounting. Unknown fixed
// fields are skipped. A truncated field invalidates its own row, never the file.
function fields(bytes: Uint8Array): Message {
  const values = new Map<number, WireField>()
  const attributes: Uint8Array[] = []
  let offset = 0
  const integer = () => {
    let value = 0
    for (let shift = 0; shift < 70 && offset < bytes.length; shift += 7) {
      const byte = bytes[offset++]!
      value += (byte & 127) * 2 ** shift
      if (byte < 128) return Number.isSafeInteger(value) ? value : 0
    }
    throw new Error('Incomplete planner integer')
  }
  while (offset < bytes.length) {
    const key = integer()
    const tag = Math.floor(key / 8)
    if (!tag) throw new Error('Invalid planner field')
    switch (key % 8) {
      case 0:
        values.set(tag, integer())
        break
      case 2: {
        const size = integer()
        const part = bytes.subarray(offset, offset + size)
        offset += size
        if (tag === 20) attributes.push(part)
        values.set(tag, part)
        break
      }
      case 1: offset += 8; break
      case 5: offset += 4; break
      default: throw new Error('Unsupported planner field')
    }
    if (offset > bytes.length) throw new Error('Incomplete planner field')
  }
  return {
    attributes,
    number(tag: number) {
      const value = values.get(tag)
      return typeof value === 'number' ? value : 0
    },
    text(tag: number) {
      const value = values.get(tag)
      return value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : ''
    },
    child(tag: number) {
      const value = values.get(tag)
      return value instanceof Uint8Array ? fields(value) : undefined
    },
  }
}

function usageOf(record: Message | undefined): PricedTokens | undefined {
  if (!record) return
  const inputTokens = record.number(2)
  const cacheCreationInputTokens = record.number(4)
  const cacheReadInputTokens = record.number(5)
  // Billed output already includes thinking when there is no visible-output split.
  const outputTokens = record.number(10) ? record.number(10) + record.number(9) : record.number(3) || record.number(9)
  if (!inputTokens && !cacheCreationInputTokens && !cacheReadInputTokens && !outputTokens) return
  return { inputTokens, outputTokens, cacheCreationInputTokens, cacheReadInputTokens }
}

const modelAliases = new Map([
  ['gemini-pro-orchestrator', 'gemini-4-carbon'],
  ['gemini-pro-orchestrator-neon', 'gemini-4-neon'],
  ['gemini-pro-orchestrator-g1-pro', 'gemini-4-argon'],
  ['gemini-flash-worker-agy', 'gemini-4-hydrogen'],
])

function modelId(raw: string) {
  let name = raw.trim().replace(/^models\//i, '').replace(/\s*\((?:x?high|low|medium|thinking|max)\)$/i, '')
    .toLowerCase().replace(/\s+/g, '-')
  if (name.startsWith('claude-')) name = name.replace(/(\d)\.(\d)/g, '$1-$2')
  if (!name || name.length > 256 || Object.hasOwn(Object.prototype, name)) return 'unknown'
  return modelAliases.get(name) ?? name
}

function readPlanner(db: Database, sessionId: string) {
  const generations = new Map<number, Generation>()
  const steps: Step[] = []
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all()
  if (tables.some(table => table.name === 'gen_metadata')) {
    for (const row of db.query<{ idx: number; data: Uint8Array }, []>(
      'SELECT idx, data FROM gen_metadata WHERE length(data) BETWEEN 1 AND 4194304',
    ).iterate()) {
      try {
        const info = fields(row.data).child(1)
        if (!info) continue
        let nextStep: number | undefined
        for (const bytes of info.attributes) {
          try {
            const attr = fields(bytes)
            if (attr.text(1) !== 'last_step_index') continue
            const index = attr.text(2)
            if (!/^\d+$/.test(index) || !Number.isSafeInteger(Number(index) + 1)) continue
            nextStep = Number(index) + 1
            break
          } catch { /* A malformed sibling does not invalidate the other attributes. */ }
        }
        generations.set(row.idx, {
          model: modelId(info.text(21) || info.text(19)),
          usage: usageOf(info.child(4)),
          nextStep,
        })
      } catch { /* Skip an incomplete generation. */ }
    }
  }
  if (tables.some(table => table.name === 'steps')) {
    for (const row of db.query<{ metadata: Uint8Array }, []>(`
      SELECT metadata FROM steps WHERE step_type = 15 AND status = 3
        AND length(metadata) BETWEEN 1 AND 4194304 ORDER BY idx
    `).iterate()) {
      try {
        const meta = fields(row.metadata)
        const ref = meta.child(20)
        const owner = ref?.text(4)
        if (owner && owner.toLowerCase() !== sessionId.toLowerCase()) continue
        const time = (meta.child(1)?.number(1) ?? 0) * 1000
        const usage = usageOf(meta.child(9))
        if (!time || !Number.isFinite(new Date(time).getTime()) || !usage) continue
        const model = generations.get(ref?.number(3) ?? 0)?.model ?? 'unknown'
        steps.push({ model, time, ...usage })
      } catch { /* Later complete steps are still usable. */ }
    }
  }
  return { generations, steps }
}

async function legacySteps(logs: string[], generations: Map<number, Generation>) {
  const byIndex = new Map<number, Generation>()
  for (const item of generations.values()) {
    if (item.nextStep !== undefined && item.usage) byIndex.set(item.nextStep, item)
  }
  const steps: Step[] = []
  if (!byIndex.size) return steps
  for (const file of logs) {
    const stream = createReadStream(file, { encoding: 'utf8' })
    try {
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        let entry
        try { entry = JSON.parse(line) } catch { continue }
        if (entry?.type !== 'PLANNER_RESPONSE' || typeof entry.created_at !== 'string') continue
        const item = byIndex.get(entry.step_index)
        const time = Date.parse(entry.created_at)
        if (!item?.usage || !Number.isFinite(time)) continue
        steps.push({ model: item.model, time, ...item.usage })
        byIndex.delete(entry.step_index)
        if (!byIndex.size) break
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    } finally {
      stream.destroy()
    }
    if (!byIndex.size) break
  }
  return steps.sort((a, b) => a.time - b.time)
}

async function fileStamp(file: string) {
  try {
    const info = await stat(file, { bigint: true })
    return info.isFile() && info.size ? [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':') : ''
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

async function readSession(path: string, id: string, logs: string[], wal: boolean) {
  // immutable avoids creating an SHM/WAL on an idle source. An active WAL is
  // replayed by SQLite on a private copy, never checkpointed into the original.
  const scratch = wal ? await mkdtemp(join(tmpdir(), 'agy-stats-')) : undefined
  let db: Database | undefined
  try {
    if (scratch) {
      const copy = join(scratch, 'snapshot.db')
      await copyFile(path, copy)
      await copyFile(path + '-wal', copy + '-wal')
      db = new Database(copy, { readonly: true })
    } else {
      db = new Database(pathToFileURL(path).href + '?immutable=1', constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI)
    }
    const { generations, steps } = readPlanner(db, id)
    return steps.length ? steps : await legacySteps(logs, generations)
  } finally {
    db?.close()
    if (scratch) await rm(scratch, { recursive: true, force: true })
  }
}

const cachedSessions = new Map<string, { stamp: string; steps: Step[] }>()
const pendingReads = new Map<string, Promise<Step[]>>()

async function loadSession(root: string, id: string): Promise<Step[]> {
  const path = await realpath(join(root, 'conversations', id + '.db'))
  const logs = ['transcript_full.jsonl', 'transcript.jsonl'].map(name =>
    join(root, 'brain', id, '.system_generated', 'logs', name))
  const stamps = () => Promise.all([path, path + '-wal', ...logs].map(fileStamp))
  const before = await stamps()
  if (!before[0]) return []
  const stamp = before.join('|')
  const key = JSON.stringify([root, id, path])
  const cached = cachedSessions.get(key)
  if (cached?.stamp === stamp) return cached.steps
  const requestKey = key + stamp
  const pending = pendingReads.get(requestKey)
  if (pending) return pending
  const request = (async () => {
    let snapshot = before
    for (let attempt = 0; attempt < 2; attempt++) {
      const expected = snapshot.join('|')
      let steps: Step[]
      try {
        steps = await readSession(path, id, logs, Boolean(snapshot[1]))
      } catch (error) {
        snapshot = await stamps()
        if (snapshot.join('|') === expected) throw error
        continue
      }
      snapshot = await stamps()
      if (snapshot.join('|') !== expected) continue
      cachedSessions.set(key, { stamp: expected, steps })
      if (cachedSessions.size > 512) cachedSessions.delete(cachedSessions.keys().next().value!)
      return steps
    }
    throw new Error('Native activity changed during read')
  })()
  pendingReads.set(requestKey, request)
  try { return await request } finally { pendingReads.delete(requestKey) }
}

export function nativeStatsRoot(): string {
  return process.env.GEMINI_HOME || join(process.env.HOME || homedir(), '.gemini')
}

export async function plannerSessions(gemini: string, signal?: AbortSignal) {
  const sessions = new Map<string, Session>()
  for (const folder of ['antigravity', 'antigravity-cli']) {
    const root = join(gemini, folder)
    const files = await readdir(join(root, 'conversations')).catch(() => [])
    for (const name of files) {
      signal?.throwIfAborted()
      if (!/^[A-Za-z0-9_-]+\.db$/.test(name)) continue
      const id = name.slice(0, -3)
      const key = id.toLowerCase()
      if (sessions.has(key)) continue
      try {
        const steps = await loadSession(root, id)
        if (steps.length) sessions.set(key, { id: `antigravity:${id}`, steps })
      } catch { /* A busy or unrecognized native DB is retried on the next request. */ }
    }
  }
  return sessions.values()
}

export async function aggregateAntigravityStats(range: StatsDateRange, now: Date): Promise<ClaudeCodeStats> {
  const gemini = nativeStatsRoot()
  const { fromDate, toDate } = resolveStatsDateRange(range, now)
  const activity = new Map<string, DailyActivity>()
  const tokens = new Map<string, Record<string, number>>()
  const stats: ProcessedStats = {
    dailyActivity: [], dailyModelTokens: [], modelUsage: Object.create(null), sessionStats: [], hourCounts: {},
    toolUsage: {}, skillUsage: {}, totalMessages: 0, totalSpeculationTimeSavedMs: 0,
  }
  for (const { id, steps } of await plannerSessions(gemini)) {
    const days = new Set<string>()
    let first: number | undefined
    let previous: number | null = null
    let duration = 0
    let messageCount = 0
    for (const step of steps) {
      const date = new Date(step.time).toISOString().slice(0, 10)
      if ((fromDate && date < fromDate) || (toDate && date > toDate)) continue
      first ??= step.time
      duration += activeGapMs(previous, step.time)
      previous = step.time
      messageCount++
      const day = activity.get(date) ?? { date, messageCount: 0, sessionCount: 0, toolCallCount: 0 }
      day.messageCount++
      if (!days.has(date)) day.sessionCount++
      days.add(date)
      activity.set(date, day)
      const totals = tokens.get(date) ?? Object.create(null)
      totals[step.model] = (totals[step.model] ?? 0) + step.inputTokens + step.outputTokens +
        step.cacheCreationInputTokens + step.cacheReadInputTokens
      tokens.set(date, totals)
      const model = stats.modelUsage[step.model] ??= {
        inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
        costUSD: 0, webSearchRequests: 0, contextWindow: 0, maxOutputTokens: 0,
      }
      model.inputTokens += step.inputTokens
      model.outputTokens += step.outputTokens
      model.cacheReadInputTokens += step.cacheReadInputTokens
      model.cacheCreationInputTokens += step.cacheCreationInputTokens
      model.costUSD += estimateCostUSD(step.model, step) ?? 0
    }
    if (first === undefined) continue
    const hour = new Date(first).getHours()
    stats.hourCounts[hour] = (stats.hourCounts[hour] ?? 0) + 1
    stats.totalMessages += messageCount
    stats.sessionStats.push({ sessionId: id, timestamp: new Date(first).toISOString(), messageCount, duration })
  }
  stats.dailyActivity = [...activity.values()]
  stats.dailyModelTokens = [...tokens].map(([date, tokensByModel]) => ({ date, tokensByModel }))
  return processedStatsToClaudeCodeStats(stats, now)
}

export function mergeActivityStats(base: ClaudeCodeStats, native: ClaudeCodeStats, now: Date): ClaudeCodeStats {
  if (!native.totalSessions) return base
  if (!base.totalSessions && !base.dailyActivity.length) return native
  const daily = new Map(base.dailyActivity.map(day => [day.date, { ...day }]))
  for (const day of native.dailyActivity) {
    const previous = daily.get(day.date)
    if (previous) {
      previous.messageCount += day.messageCount
      previous.sessionCount += day.sessionCount
      previous.toolCallCount += day.toolCallCount
    } else daily.set(day.date, day)
  }
  const tokens = new Map(base.dailyModelTokens.map(day => [day.date, { ...day.tokensByModel }]))
  for (const day of native.dailyModelTokens) {
    const totals = tokens.get(day.date) ?? {}
    for (const [model, count] of Object.entries(day.tokensByModel)) {
      totals[model] = (totals[model] ?? 0) + count
    }
    tokens.set(day.date, totals)
  }
  const modelUsage = { ...base.modelUsage }
  for (const [name, usage] of Object.entries(native.modelUsage)) {
    const previous = modelUsage[name]
    if (previous) {
      const sum = { ...previous }
      for (const field of ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'costUSD', 'webSearchRequests'] as const) {
        sum[field] += usage[field]
      }
      modelUsage[name] = sum
    } else modelUsage[name] = usage
  }
  const dates = [base.firstSessionDate, native.firstSessionDate, base.lastSessionDate, native.lastSessionDate]
    .filter((date): date is string => Boolean(date)).sort()
  const firstSessionDate = dates[0] ?? null
  const lastSessionDate = dates.at(-1) ?? null
  const hourCounts: Record<number, number> = {}
  // The peak alone cannot reconstruct either distribution.
  const hasHours = [base, native].every(source =>
    source.hourCounts && Object.values(source.hourCounts).reduce((sum, count) => sum + count, 0) === source.totalSessions)
  if (hasHours) {
    for (const source of [base, native]) {
      for (const [hour, count] of Object.entries(source.hourCounts!)) {
        hourCounts[Number(hour)] = (hourCounts[Number(hour)] ?? 0) + count
      }
    }
  }
  const combined = processedStatsToClaudeCodeStats({
    dailyActivity: [...daily.values()],
    dailyModelTokens: [...tokens].map(([date, tokensByModel]) => ({ date, tokensByModel })),
    modelUsage, hourCounts, toolUsage: base.toolUsage, skillUsage: base.skillUsage,
    totalMessages: base.totalMessages + native.totalMessages,
    totalSpeculationTimeSavedMs: base.totalSpeculationTimeSavedMs,
    sessionStats: [base.longestSession, native.longestSession].filter(session => session !== null),
  }, now, { shotStatsEnabled: false })
  return {
    ...base, ...combined, firstSessionDate, lastSessionDate,
    hourCounts: hasHours ? hourCounts : undefined,
    peakActivityHour: hasHours || base.peakActivityHour !== native.peakActivityHour
      ? combined.peakActivityHour
      : base.peakActivityHour,
    totalSessions: base.totalSessions + native.totalSessions,
    totalDays: countUtcCalendarDaysInclusive(firstSessionDate, lastSessionDate),
  }
}
