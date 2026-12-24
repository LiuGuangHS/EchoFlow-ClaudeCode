import { api } from './client'
import { connectionSignal } from './connectionLifetime'

export type ActivityStatsRange = '7d' | '30d' | 'all'
export type ActivityStatsSource = 'all' | 'claude' | 'antigravity'

export type RollingStats = {
  source: ActivityStatsSource
  generatedAt: string
  windowHours: number
  totalTokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  turnCount: number
  sessionCount: number
  byModel: Record<string, number>
}

export type DailyActivity = {
  date: string
  messageCount: number
  sessionCount: number
  toolCallCount: number
}

export type DailyModelTokens = {
  date: string
  tokensByModel: Record<string, number>
}

export type StreakInfo = {
  currentStreak: number
  longestStreak: number
  currentStreakStart: string | null
  longestStreakStart: string | null
  longestStreakEnd: string | null
}

export type SessionStats = {
  sessionId: string
  duration: number
  messageCount: number
  timestamp: string
}

export type ModelUsage = {
  inputTokens?: number
  outputTokens?: number
  cacheReadInputTokens?: number
  cacheCreationInputTokens?: number
  webSearchRequests?: number
  /** Estimated dollars. Always 0 for models listed in `unpricedModels`. */
  costUSD?: number
}

export type ActivityStats = {
  totalSessions: number
  totalMessages: number
  totalDays: number
  activeDays: number
  streaks: StreakInfo
  dailyActivity: DailyActivity[]
  dailyModelTokens: DailyModelTokens[]
  longestSession: SessionStats | null
  modelUsage: Record<string, ModelUsage>
  /**
   * Models whose tokens count toward the totals but whose dollars don't, because no published
   * rates exist for them (third-party providers). The cost figure is a floor when this is
   * non-empty, and the UI has to say so rather than presenting it as the whole bill.
   */
  unpricedModels?: string[]
  toolUsage: Record<string, number>
  skillUsage: Record<string, number>
  firstSessionDate: string | null
  lastSessionDate: string | null
  peakActivityDay: string | null
  peakActivityHour: number | null
  totalSpeculationTimeSavedMs: number
}

export type ActivityStatsApiResponse = {
  stats: ActivityStats
  source?: ActivityStatsSource
  range: ActivityStatsRange
  generatedAt: string
}

export type ActivityStatsResponse = ActivityStats & {
  source?: ActivityStatsSource
  range: ActivityStatsRange
  generatedAt: string
}

export const activityStatsApi = {
  getRolling(source: ActivityStatsSource, signal?: AbortSignal): Promise<RollingStats> {
    return api.get<RollingStats>(`/api/activity-stats/rolling?source=${source}`, { signal, timeout: 120_000 })
  },

  async getStats(range: ActivityStatsRange = 'all', source: ActivityStatsSource = 'all'): Promise<ActivityStatsResponse> {
    const suffix = range === 'all' ? '' : `/${range}`
    const query = source === 'all' ? '' : `?source=${source}`
    const response = await api.get<ActivityStatsApiResponse>(`/api/activity-stats${suffix}${query}`, {
      timeout: 120_000, signal: connectionSignal(),
    })
    return {
      ...response.stats,
      source: response.source ?? 'all',
      range: response.range,
      generatedAt: response.generatedAt,
    }
  },
}
