import { join, resolve } from 'node:path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { SYNTHETIC_MODEL } from '../../utils/messages.js'
import {
  claimUsageIncrement,
  isBillableUsageRecord,
  sharedUsageKey,
  transcriptUsageSource,
  usageRecordKey,
  usageReports,
  type PricedTokens,
  type TranscriptUsage,
  type TranscriptUsageSource,
  type UsageLedger,
  type UsageRecordIdentity,
} from '../../utils/usageAccounting.js'
import { ApiError } from '../middleware/errorHandler.js'
import { nativeStatsRoot, plannerSessions } from './antigravityStats.js'
import { HISTORY_SEMANTIC_RECORD_BYTES, streamBoundedHistory, withHistoryReadBudget } from './boundedSessionHistory.js'
import { discoverActivityTranscriptSources, localIndexCoordinator, type ActivitySourceCandidate } from './localIndex/coordinator.js'
import { readSessionEntriesByLocator } from './localIndex/sessionEntries.js'
import { streamProjectedActivity } from './localIndex/sessionProjector.js'

const WINDOW_HOURS = 5
const WINDOW_MS = WINDOW_HOURS * 60 * 60 * 1000
const CACHE_MS = 30_000

type Source = 'all' | 'claude' | 'antigravity'
type Reply = {
  time: number
  identity: UsageRecordIdentity
  reports: ReturnType<typeof usageReports>
}

export type RollingStats = {
  source: Source
  windowHours: number
  generatedAt: string
  totalTokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  turnCount: number
  sessionCount: number
  byModel: Record<string, number>
}

async function readReplies(scope: string, file: ActivitySourceCandidate, signal: AbortSignal) {
  const replies: Reply[] = []
  const source: { provenance: TranscriptUsageSource } = { provenance: 'unknown' }
  function visit(entry: Record<string, unknown>) {
    source.provenance = transcriptUsageSource(source.provenance, entry)
    if (entry.type !== 'assistant' || (!file.isSubagent && entry.isSidechain === true)) return
    const message = entry.message as { id?: unknown; model?: string; usage?: TranscriptUsage } | undefined
    if (!message?.usage || message.model === SYNTHETIC_MODEL || typeof entry.timestamp !== 'string') return
    const time = Date.parse(entry.timestamp)
    const identity = {
      version: entry.version, sessionId: entry.sessionId, requestId: entry.requestId,
      forkedFrom: entry.forkedFrom, messageId: message.id,
    }
    if (!Number.isFinite(time) || !isBillableUsageRecord(identity)) return
    replies.push({ time, identity, reports: usageReports(message.model || 'unknown', message.usage) })
  }

  const page = !file.isSubagent && localIndexCoordinator.getSessionEntryLocators?.(file.path, ['session-meta', 'assistant'])
  const indexed = page && page.source.state === 'ready' && await readSessionEntriesByLocator({
    transcriptPath: file.path, projectsRoot: join(scope, 'projects'), expectedProjectDir: file.projectPath, page,
  })
  signal.throwIfAborted()
  if (indexed) {
    for (const entry of indexed.entries) visit(entry)
  } else {
    const read = await streamBoundedHistory(file.path, (entry, complete) => {
      if (complete) visit(entry)
    }, signal, { maxRecordBytes: HISTORY_SEMANTIC_RECORD_BYTES })
    if (read.oversizedRecords) {
      replies.length = 0
      source.provenance = 'unknown'
      await streamProjectedActivity(file, signal, visit)
    }
  }
  return source.provenance === 'antigravity' ? [] : replies
}

async function measure(source: Source, scope: string, nativeRoot: string, now: number, signal: AbortSignal) {
  const start = now - WINDOW_MS
  const stats: RollingStats = {
    source, windowHours: WINDOW_HOURS, generatedAt: new Date(now).toISOString(),
    totalTokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
    turnCount: 0, sessionCount: 0, byModel: Object.create(null),
  }
  let expires = now + CACHE_MS
  function add(time: number, model: string, tokens: PricedTokens) {
    const total = tokens.inputTokens + tokens.outputTokens + tokens.cacheCreationInputTokens + tokens.cacheReadInputTokens
    if (!total || time <= start || time > now) return false
    stats.inputTokens += tokens.inputTokens
    stats.outputTokens += tokens.outputTokens
    stats.cacheReadTokens += tokens.cacheReadInputTokens
    stats.cacheCreationTokens += tokens.cacheCreationInputTokens
    stats.totalTokens += total
    stats.byModel[model] = (stats.byModel[model] ?? 0) + total
    expires = Math.min(expires, time + WINDOW_MS)
    return true
  }

  if (source !== 'antigravity') {
    const { candidates, complete } = await discoverActivityTranscriptSources(scope, signal)
    signal.throwIfAborted()
    if (!complete) throw ApiError.conflict('Activity sources changed during discovery')
    const families = new Map<string, ActivitySourceCandidate[]>()
    for (const file of candidates) {
      const key = join(file.projectPath, file.sessionId)
      const family = families.get(key) ?? []
      family.push(file)
      families.set(key, family)
    }
    // The newest member selects the family. An older parent can still establish
    // the baseline for a cumulative reply copied to an active worker.
    for (const files of families.values()) {
      if (files[0]!.modifiedAtMs <= start) continue
      files.sort((a, b) => Number(a.isSubagent) - Number(b.isSubagent) || a.path.localeCompare(b.path))
      const shared: UsageLedger = new Map()
      const turns = new Set<string>()
      const before = stats.totalTokens
      for (const file of files) {
        const local: UsageLedger = new Map()
        const replies = await withHistoryReadBudget(signal, () => readReplies(scope, file, signal), 'metadata')
        for (const { time, identity, reports } of replies) {
          if (time > now) {
            expires = Math.min(expires, time)
            continue
          }
          let counted = false
          for (const report of reports) {
            const key = sharedUsageKey(identity, report.suffix)
            const { delta } = claimUsageIncrement(key ? shared : local, key ?? usageRecordKey(identity, report.suffix), report.tokens)
            if (add(time, report.model, delta)) counted = true
          }
          if (!counted) continue
          const id = usageRecordKey(identity)
          if (id === null) stats.turnCount++
          else turns.add(sharedUsageKey(identity) ?? file.path + '\0' + id)
        }
      }
      stats.turnCount += turns.size
      if (stats.totalTokens > before) stats.sessionCount++
    }
  }

  if (source !== 'claude') {
    for (const session of await plannerSessions(nativeRoot, signal)) {
      const before = stats.totalTokens
      for (const step of session.steps) {
        if (step.time > now) expires = Math.min(expires, step.time)
        if (add(step.time, step.model, step)) stats.turnCount++
      }
      if (stats.totalTokens > before) stats.sessionCount++
    }
  }
  signal.throwIfAborted()
  if (scope !== resolve(getClaudeConfigHomeDir()) || nativeRoot !== nativeStatsRoot()) {
    throw ApiError.conflict('Activity profile changed during read')
  }
  return { stats, expires }
}

type Measurement = Awaited<ReturnType<typeof measure>>
type Read = { controller: AbortController; readers: number; promise: Promise<Measurement> }
const snapshots = new Map<string, Measurement>()
const pending = new Map<string, Read>()

export async function getRollingStats(source: Source = 'all', signal?: AbortSignal): Promise<RollingStats> {
  signal?.throwIfAborted()
  const scope = resolve(getClaudeConfigHomeDir())
  const nativeRoot = nativeStatsRoot()
  const key = JSON.stringify([scope, nativeRoot, source])
  const now = Date.now()
  const snapshot = snapshots.get(key)
  if (snapshot && now >= Date.parse(snapshot.stats.generatedAt) && now < snapshot.expires) return snapshot.stats
  let read = pending.get(key)
  if (!read) {
    const controller = new AbortController()
    const promise = measure(source, scope, nativeRoot, now, controller.signal).then(value => {
      if (!controller.signal.aborted) {
        snapshots.set(key, value)
        if (snapshots.size > 12) snapshots.delete(snapshots.keys().next().value!)
      }
      return value
    }).finally(() => {
      if (pending.get(key)?.controller === controller) pending.delete(key)
    })
    read = { controller, readers: 0, promise }
    pending.set(key, read)
  }
  const active = read
  active.readers++
  const cancelled = Promise.withResolvers<never>()
  const onAbort = () => cancelled.reject(signal?.reason)
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const value = await Promise.race([active.promise, cancelled.promise])
    signal?.throwIfAborted()
    return value.stats
  } finally {
    signal?.removeEventListener('abort', onAbort)
    if (--active.readers === 0 && pending.get(key) === active) {
      pending.delete(key)
      active.controller.abort()
    }
  }
}
