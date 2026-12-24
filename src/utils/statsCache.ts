import { feature } from 'bun:bundle'
import { randomBytes } from 'crypto'
import { open } from 'fs/promises'
import { join } from 'path'
import { logForDebugging } from './debug.js'
import { getClaudeConfigHomeDir } from './envUtils.js'
import { errorMessage, isENOENT } from './errors.js'
import { getFsImplementation } from './fsOperations.js'
import { logError } from './log.js'
import { jsonParse, jsonStringify } from './slowOperations.js'
import { validUsageCount, type ModelUsage } from './usageAccounting.js'
import type {
  DailyActivity,
  DailyModelTokens,
  SessionStats,
  SkillUsageMap,
  ToolUsageMap,
} from './stats.js'

// v9 deduplicates usage copied between a parent and its workers. Earlier
// aggregate-only caches lack request identities and must be rebuilt from transcripts.
export const STATS_CACHE_VERSION = 9
const STATS_CACHE_FILENAME = 'stats-cache.json'

/**
 * Simple in-memory lock to prevent concurrent cache operations.
 */
let statsCacheLockPromise: Promise<void> | null = null

/**
 * Execute a function while holding the stats cache lock.
 * Only one operation can hold the lock at a time.
 */
export async function withStatsCacheLock<T>(fn: () => Promise<T>): Promise<T> {
  // Wait for any existing lock to be released
  while (statsCacheLockPromise) {
    await statsCacheLockPromise
  }

  // Create our lock
  let releaseLock: (() => void) | undefined
  statsCacheLockPromise = new Promise<void>(resolve => {
    releaseLock = resolve
  })

  try {
    return await fn()
  } finally {
    // Release the lock
    statsCacheLockPromise = null
    releaseLock?.()
  }
}

/**
 * Persisted stats cache stored on disk.
 * Contains aggregated historical stats that won't change.
 * All fields are bounded to prevent unbounded file growth.
 */
export type PersistedStatsCache = {
  version: number
  // Last date that was fully computed (YYYY-MM-DD format)
  // Stats up to and including this date are considered complete
  lastComputedDate: string | null
  // Daily aggregates needed for heatmap, streaks, trends (bounded by days)
  dailyActivity: DailyActivity[]
  dailyModelTokens: DailyModelTokens[]
  // Model usage aggregated (bounded by number of models)
  modelUsage: { [modelName: string]: ModelUsage }
  // Tool and skill usage aggregated from assistant tool_use blocks
  toolUsage: ToolUsageMap
  skillUsage: SkillUsageMap
  // Session aggregates (replaces unbounded sessionStats array)
  totalSessions: number
  totalMessages: number
  longestSession: SessionStats | null
  // First session date ever recorded
  firstSessionDate: string | null
  // Hour counts for peak hour calculation (bounded to 24 entries)
  hourCounts: { [hour: number]: number }
  // Speculation time saved across all sessions
  totalSpeculationTimeSavedMs: number
  // Shot distribution: map of shot count → number of sessions (ant-only)
  shotDistribution?: { [shotCount: number]: number }
}

export function getStatsCachePath(): string {
  return join(getClaudeConfigHomeDir(), STATS_CACHE_FILENAME)
}

function getEmptyCache(): PersistedStatsCache {
  return {
    version: STATS_CACHE_VERSION,
    lastComputedDate: null,
    dailyActivity: [],
    dailyModelTokens: [],
    modelUsage: {},
    toolUsage: {},
    skillUsage: {},
    totalSessions: 0,
    totalMessages: 0,
    longestSession: null,
    firstSessionDate: null,
    hourCounts: {},
    totalSpeculationTimeSavedMs: 0,
    shotDistribution: {},
  }
}

// Keep extensions on the same date, model or session without restoring stale counts.
function preserveCacheExtensions(previous: PersistedStatsCache, next: PersistedStatsCache): PersistedStatsCache {
  function mergeDays<T extends { date: string }>(oldDays: T[], newDays: T[]) {
    if (!Array.isArray(oldDays)) return newDays
    const byDate = new Map(oldDays.filter(day => typeof day?.date === 'string').map(day => [day.date, day]))
    return newDays.map(day => ({ ...byDate.get(day.date), ...day }))
  }

  const longest = next.longestSession
  return {
    ...previous,
    ...next,
    dailyActivity: mergeDays(previous.dailyActivity, next.dailyActivity),
    dailyModelTokens: mergeDays(previous.dailyModelTokens, next.dailyModelTokens),
    modelUsage: Object.fromEntries(Object.entries(next.modelUsage).map(([model, usage]) =>
      [model, { ...previous.modelUsage?.[model], ...usage }],
    )),
    longestSession: longest && longest.sessionId === previous.longestSession?.sessionId
      ? { ...previous.longestSession, ...longest }
      : longest,
    shotDistribution: next.shotDistribution,
  }
}

function validCounts(value: unknown): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.values(value).every(validUsageCount)
}

function validModelUsage(usage: ModelUsage): boolean {
  return !!usage && validUsageCount(usage.inputTokens) && validUsageCount(usage.outputTokens) &&
    validUsageCount(usage.cacheCreationInputTokens) && validUsageCount(usage.cacheReadInputTokens) &&
    validUsageCount(usage.webSearchRequests) && validUsageCount(usage.contextWindow) &&
    validUsageCount(usage.maxOutputTokens) && Number.isFinite(usage.costUSD) && usage.costUSD >= 0
}

/**
 * Load the stats cache from disk.
 * Returns an empty cache if the file doesn't exist or is invalid.
 */
export async function loadStatsCache(): Promise<PersistedStatsCache> {
  const fs = getFsImplementation()
  const cachePath = getStatsCachePath()

  try {
    const content = await fs.readFile(cachePath, { encoding: 'utf-8' })
    const parsed = jsonParse(content) as PersistedStatsCache

    if (parsed.version !== STATS_CACHE_VERSION) {
      logForDebugging(`Stats cache v${parsed.version} cannot supply v${STATS_CACHE_VERSION} usage totals`)
      return getEmptyCache()
    }

    // Validate each day before consumers spread it into the cumulative totals.
    if (
      !Array.isArray(parsed.dailyActivity) ||
      !parsed.dailyActivity.every(day => typeof day?.date === 'string' &&
        validUsageCount(day.sessionCount) && validUsageCount(day.messageCount) && validUsageCount(day.toolCallCount)) ||
      !Array.isArray(parsed.dailyModelTokens) ||
      !parsed.dailyModelTokens.every(day => typeof day?.date === 'string' &&
        validCounts(day.tokensByModel)) ||
      !parsed.modelUsage || typeof parsed.modelUsage !== 'object' || Array.isArray(parsed.modelUsage) ||
      !Object.values(parsed.modelUsage).every(validModelUsage) ||
      !validCounts(parsed.hourCounts) ||
      !Object.keys(parsed.hourCounts).every(hour => /^(?:[0-9]|1[0-9]|2[0-3])$/.test(hour)) ||
      !validCounts(parsed.toolUsage) || !validCounts(parsed.skillUsage) ||
      (parsed.shotDistribution !== undefined && !validCounts(parsed.shotDistribution)) ||
      !validUsageCount(parsed.totalSessions) ||
      !validUsageCount(parsed.totalMessages)
    ) {
      logForDebugging(
        'Stats cache has invalid structure, returning empty cache',
      )
      return getEmptyCache()
    }

    // If SHOT_STATS is enabled but cache doesn't have shotDistribution,
    // force full recomputation to get historical shot data
    if (feature('SHOT_STATS') && !parsed.shotDistribution) {
      logForDebugging(
        'Stats cache missing shotDistribution, forcing recomputation',
      )
      return getEmptyCache()
    }

    return parsed
  } catch (error) {
    logForDebugging(`Failed to load stats cache: ${errorMessage(error)}`)
    return getEmptyCache()
  }
}

/**
 * Save the stats cache to disk atomically.
 * Uses a temp file + rename pattern to prevent corruption.
 */
export async function saveStatsCache(
  cache: PersistedStatsCache,
): Promise<void> {
  const fs = getFsImplementation()
  const cachePath = getStatsCachePath()
  const tempPath = `${cachePath}.${randomBytes(8).toString('hex')}.tmp`

  try {
    // Ensure the directory exists
    const configDir = getClaudeConfigHomeDir()
    try {
      await fs.mkdir(configDir)
    } catch {
      // Directory already exists or other error - proceed
    }

    if (cache.version !== STATS_CACHE_VERSION) return
    let snapshot = cache
    try {
      // Recheck the file at write time: a newer client may have upgraded it during the scan.
      const previous = jsonParse(await fs.readFile(cachePath, { encoding: 'utf-8' })) as PersistedStatsCache
      if (!Number.isSafeInteger(previous.version) || previous.version < 1 || previous.version > STATS_CACHE_VERSION) return
      snapshot = preserveCacheExtensions(previous, cache)
    } catch (error) {
      if (!isENOENT(error)) throw error
    }

    // Write to temp file with fsync for atomic write safety
    const content = jsonStringify(snapshot, null, 2)
    const handle = await open(tempPath, 'w', 0o600)
    try {
      await handle.writeFile(content, { encoding: 'utf-8' })
      await handle.sync()
    } finally {
      await handle.close()
    }

    // Atomic rename
    await fs.rename(tempPath, cachePath)
    logForDebugging(
      `Stats cache saved successfully (lastComputedDate: ${cache.lastComputedDate})`,
    )
  } catch (error) {
    logError(error)
    // Clean up temp file
    try {
      await fs.unlink(tempPath)
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Merge new stats into an existing cache.
 * Used when incrementally adding new days to the cache.
 */
export function mergeCacheWithNewStats(
  existingCache: PersistedStatsCache,
  newStats: {
    dailyActivity: DailyActivity[]
    dailyModelTokens: DailyModelTokens[]
    modelUsage: { [modelName: string]: ModelUsage }
    toolUsage: ToolUsageMap
    skillUsage: SkillUsageMap
    sessionStats: SessionStats[]
    hourCounts: { [hour: number]: number }
    totalSpeculationTimeSavedMs: number
    shotDistribution?: { [shotCount: number]: number }
  },
  newLastComputedDate: string,
): PersistedStatsCache {
  const mergeUsageCounts = (
    existingCounts: Record<string, number>,
    nextCounts: Record<string, number>,
  ) => {
    const merged = { ...existingCounts }
    for (const [name, count] of Object.entries(nextCounts)) {
      if (typeof count !== 'number' || count <= 0) continue
      merged[name] = (merged[name] || 0) + count
    }
    return merged
  }

  // Merge daily activity - combine by date
  const dailyActivityMap = new Map<string, DailyActivity>()
  for (const day of existingCache.dailyActivity) {
    dailyActivityMap.set(day.date, { ...day })
  }
  for (const day of newStats.dailyActivity) {
    const existing = dailyActivityMap.get(day.date)
    if (existing) {
      existing.messageCount += day.messageCount
      existing.sessionCount += day.sessionCount
      existing.toolCallCount += day.toolCallCount
    } else {
      dailyActivityMap.set(day.date, { ...day })
    }
  }

  // Merge daily model tokens - combine by date
  const dailyModelTokensMap = new Map<string, { [model: string]: number }>()
  for (const day of existingCache.dailyModelTokens) {
    dailyModelTokensMap.set(day.date, { ...day.tokensByModel })
  }
  for (const day of newStats.dailyModelTokens) {
    const existing = dailyModelTokensMap.get(day.date)
    if (existing) {
      for (const [model, tokens] of Object.entries(day.tokensByModel)) {
        existing[model] = (existing[model] || 0) + tokens
      }
    } else {
      dailyModelTokensMap.set(day.date, { ...day.tokensByModel })
    }
  }

  // Merge model usage
  const modelUsage = { ...existingCache.modelUsage }
  for (const [model, usage] of Object.entries(newStats.modelUsage)) {
    if (modelUsage[model]) {
      modelUsage[model] = {
        inputTokens: modelUsage[model]!.inputTokens + usage.inputTokens,
        outputTokens: modelUsage[model]!.outputTokens + usage.outputTokens,
        cacheReadInputTokens:
          modelUsage[model]!.cacheReadInputTokens + usage.cacheReadInputTokens,
        cacheCreationInputTokens:
          modelUsage[model]!.cacheCreationInputTokens +
          usage.cacheCreationInputTokens,
        webSearchRequests:
          modelUsage[model]!.webSearchRequests + usage.webSearchRequests,
        costUSD: modelUsage[model]!.costUSD + usage.costUSD,
        contextWindow: Math.max(
          modelUsage[model]!.contextWindow,
          usage.contextWindow,
        ),
        maxOutputTokens: Math.max(
          modelUsage[model]!.maxOutputTokens,
          usage.maxOutputTokens,
        ),
      }
    } else {
      modelUsage[model] = { ...usage }
    }
  }

  const toolUsage = mergeUsageCounts(existingCache.toolUsage, newStats.toolUsage)
  const skillUsage = mergeUsageCounts(
    existingCache.skillUsage,
    newStats.skillUsage,
  )

  // Merge hour counts
  const hourCounts = { ...existingCache.hourCounts }
  for (const [hour, count] of Object.entries(newStats.hourCounts)) {
    const hourNum = parseInt(hour, 10)
    hourCounts[hourNum] = (hourCounts[hourNum] || 0) + count
  }

  // Update session aggregates
  const totalSessions =
    existingCache.totalSessions + newStats.sessionStats.length
  const totalMessages =
    existingCache.totalMessages +
    newStats.sessionStats.reduce((sum, s) => sum + s.messageCount, 0)

  // Find longest session (compare existing with new)
  let longestSession = existingCache.longestSession
  for (const session of newStats.sessionStats) {
    if (!longestSession || session.duration > longestSession.duration) {
      longestSession = session
    }
  }

  // Find first session date
  let firstSessionDate = existingCache.firstSessionDate
  for (const session of newStats.sessionStats) {
    if (!firstSessionDate || session.timestamp < firstSessionDate) {
      firstSessionDate = session.timestamp
    }
  }

  const result: PersistedStatsCache = {
    version: STATS_CACHE_VERSION,
    lastComputedDate: newLastComputedDate,
    dailyActivity: Array.from(dailyActivityMap.values()).sort((a, b) =>
      a.date.localeCompare(b.date),
    ),
    dailyModelTokens: Array.from(dailyModelTokensMap.entries())
      .map(([date, tokensByModel]) => ({ date, tokensByModel }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    modelUsage,
    toolUsage,
    skillUsage,
    totalSessions,
    totalMessages,
    longestSession,
    firstSessionDate,
    hourCounts,
    totalSpeculationTimeSavedMs:
      existingCache.totalSpeculationTimeSavedMs +
      newStats.totalSpeculationTimeSavedMs,
  }

  if (feature('SHOT_STATS')) {
    const shotDistribution: { [shotCount: number]: number } = {
      ...(existingCache.shotDistribution || {}),
    }
    for (const [count, sessions] of Object.entries(
      newStats.shotDistribution || {},
    )) {
      const key = parseInt(count, 10)
      shotDistribution[key] = (shotDistribution[key] || 0) + sessions
    }
    result.shotDistribution = shotDistribution
  }

  return result
}

/**
 * Extract the date portion (YYYY-MM-DD) from a Date object.
 */
export function toDateString(date: Date): string {
  const parts = date.toISOString().split('T')
  const dateStr = parts[0]
  if (!dateStr) {
    throw new Error('Invalid ISO date string')
  }
  return dateStr
}

/**
 * Get today's date in YYYY-MM-DD format.
 */
export function getTodayDateString(): string {
  return toDateString(new Date())
}

/**
 * Get yesterday's date in YYYY-MM-DD format.
 */
export function getYesterdayDateString(): string {
  const yesterday = new Date()
  yesterday.setUTCDate(yesterday.getUTCDate() - 1)
  return toDateString(yesterday)
}

/**
 * Check if a date string is before another date string.
 * Both should be in YYYY-MM-DD format.
 */
export function isDateBefore(date1: string, date2: string): boolean {
  return date1 < date2
}
