import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../api/client'
import { trajectoryApi } from '../../api/trajectory'
import { mergeRows } from '../../lib/trajectory/mergeRows'
import { createTrajectoryReader, trajectoryConnectionId } from '../../lib/trajectory/sharedRead'
import type { TrajectoryPage, TrajectoryRequestMetrics, TrajectoryRow } from '../../types/trajectory'

export type TrajectoryDataState = {
  status: 'loading' | 'ready' | 'error'
  error: string | null
  rows: ReadonlyMap<string, TrajectoryRow>
  pendingMetrics: ReadonlyMap<string, TrajectoryRequestMetrics>
  snapshots: readonly TrajectoryRow[]
  olderCursor: string | null
  tailToken: string | null
  historyComplete: boolean
  sourceMissing: boolean
  loadingOlder: boolean
  /** Bumps on every applied change, a cheap memo key for derived views. */
  version: number
}

const EMPTY_STATE: TrajectoryDataState = {
  status: 'loading',
  error: null,
  rows: new Map(),
  pendingMetrics: new Map(),
  snapshots: [],
  olderCursor: null,
  tailToken: null,
  historyComplete: false,
  sourceMissing: false,
  loadingOlder: false,
  version: 0,
}

/** Kept across unmounts so flipping between chat and trajectory is instant. */
const CACHE_LIMIT = 12
const cache = new Map<string, TrajectoryDataState>()
const pages = createTrajectoryReader<TrajectoryPage>()
const activeViews = new Map<string, { generation: number; tails: Set<() => Promise<void>> }>()

function remember(key: string, state: TrajectoryDataState) {
  cache.delete(key)
  cache.set(key, state.loadingOlder ? { ...state, loadingOlder: false } : state)
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
}

export function clearTrajectoryDataCache() {
  pages.clear()
  cache.clear()
}

export const APPEND_THROTTLE_MS = 1500
export const RUNNING_POLL_MS = 4000

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function applyPage(state: TrajectoryDataState, page: TrajectoryPage, mode: 'tail' | 'older' | 'append'): TrajectoryDataState {
  const base = mode === 'tail' ? EMPTY_STATE : state
  const rows = mergeRows(base.rows, page.rows)
  const pendingMetrics = new Map(base.pendingMetrics)
  for (const metrics of page.requestMetrics ?? []) {
    pendingMetrics.set(metrics.requestId, { ...pendingMetrics.get(metrics.requestId), ...metrics })
  }
  if (pendingMetrics.size) {
    for (const row of rows.values()) {
      if (row.kind !== 'assistant' || !row.requestId) continue
      const sample = pendingMetrics.get(row.requestId)
      if (sample && !row.isError) rows.set(row.id, { ...row, ...sample })
      pendingMetrics.delete(row.requestId)
      if (!pendingMetrics.size) break
    }
  }
  return {
    ...state,
    status: 'ready',
    error: null,
    rows,
    pendingMetrics,
    snapshots: page.snapshots ?? base.snapshots,
    olderCursor: mode === 'append' ? state.olderCursor : page.olderCursor,
    tailToken: mode === 'older' ? state.tailToken : page.tailToken,
    historyComplete: mode === 'append' ? state.historyComplete : page.historyComplete,
    sourceMissing: Boolean(page.sourceMissing),
    loadingOlder: mode === 'append' && state.loadingOlder,
    version: state.version + 1,
  }
}

/**
 * Loads one trajectory scope (the main transcript or one subagent) and keeps
 * it current while visible. Nothing is fetched while `visible` is false, so a
 * mounted-but-hidden view costs no requests.
 */
export function useTrajectoryData(options: {
  sessionId: string
  agentId?: string
  visible: boolean
  running: boolean
  /** Changes whenever the chat sees new activity; drives throttled appends. */
  activityKey: string | number
}) {
  const { sessionId, agentId, visible, running, activityKey } = options
  const key = JSON.stringify([trajectoryConnectionId(), sessionId, agentId])
  const [state, setState] = useState<TrajectoryDataState>(() => cache.get(key) ?? EMPTY_STATE)
  const stateRef = useRef(state)
  const keyRef = useRef(key)
  const inflight = useRef<AbortController | null>(null)
  const refreshing = useRef(false)
  const older = useRef<AbortController | null>(null)

  const commit = useCallback((forKey: string, update: (previous: TrajectoryDataState) => TrajectoryDataState) => {
    if (keyRef.current !== forKey) return
    const next = update(stateRef.current)
    stateRef.current = next
    remember(forKey, next)
    setState(next)
  }, [])

  useEffect(() => {
    keyRef.current = key
    const cached = cache.get(key) ?? EMPTY_STATE
    stateRef.current = cached
    setState(cached)
    return () => {
      refreshing.current = false
      inflight.current?.abort()
      inflight.current = null
      older.current?.abort()
      older.current = null
    }
  }, [key, visible])

  const read = useCallback((params: { cursor?: string; after?: string }, signal: AbortSignal) =>
    pages.read(JSON.stringify([key, activeViews.get(key)?.generation, params]), signal, sharedSignal =>
      trajectoryApi.getPage(sessionId, { ...params, agentId }, { signal: sharedSignal })), [agentId, key, sessionId])

  const loadTail = useCallback(async () => {
    const forKey = key
    inflight.current?.abort()
    older.current?.abort()
    older.current = null
    refreshing.current = true
    const controller = new AbortController()
    inflight.current = controller
    try {
      const page = await read({}, controller.signal)
      if (controller.signal.aborted) return
      commit(forKey, (previous) => applyPage(previous, page, 'tail'))
    } catch (error) {
      if (controller.signal.aborted || isAbort(error)) return
      commit(forKey, (previous) => ({ ...previous, loadingOlder: false, status: previous.version ? previous.status : 'error', error: errorMessage(error) }))
    } finally {
      if (inflight.current === controller) {
        inflight.current = null
        refreshing.current = false
      }
    }
  }, [commit, key, read])

  useEffect(() => {
    if (!visible) return
    const views = activeViews.get(key) ?? { generation: 0, tails: new Set<() => Promise<void>>() }
    activeViews.set(key, views)
    views.tails.add(loadTail)
    return () => {
      views.tails.delete(loadTail)
      if (!views.tails.size) activeViews.delete(key)
    }
  }, [key, loadTail, visible])

  const reload = useCallback(async () => {
    const views = activeViews.get(key)
    if (!views) return
    // A rewritten transcript invalidates every cursor for this scope. Share
    // the replacement tail without joining any previous in-flight request.
    views.generation++
    cache.delete(key)
    await Promise.all([...views.tails].map(refresh => refresh()))
  }, [key])

  const append = useCallback(async () => {
    const forKey = key
    const token = stateRef.current.tailToken
    if (inflight.current) return
    if (!token) return loadTail()
    const controller = new AbortController()
    inflight.current = controller
    try {
      const page = await read({ after: token }, controller.signal)
      if (controller.signal.aborted) return
      commit(forKey, (previous) => applyPage(previous, page, 'append'))
    } catch (error) {
      if (controller.signal.aborted || isAbort(error)) return
      if (inflight.current === controller) inflight.current = null
      // The transcript was rewritten (rewind, compaction rewrite): start over.
      if (error instanceof ApiError && error.status === 409) return reload()
      commit(forKey, (previous) => ({ ...previous, error: errorMessage(error) }))
    } finally {
      if (inflight.current === controller) inflight.current = null
    }
  }, [commit, key, loadTail, read, reload])

  const loadOlder = useCallback(async () => {
    const forKey = key
    const cursor = stateRef.current.olderCursor
    if (!visible || refreshing.current || !cursor || stateRef.current.loadingOlder) return false
    const controller = new AbortController()
    older.current = controller
    commit(forKey, (previous) => ({ ...previous, loadingOlder: true }))
    try {
      const page = await read({ cursor }, controller.signal)
      if (controller.signal.aborted) return false
      commit(forKey, (previous) => applyPage(previous, page, 'older'))
      return true
    } catch (error) {
      if (controller.signal.aborted || isAbort(error)) return false
      if (error instanceof ApiError && error.status === 409) {
        commit(forKey, (previous) => ({ ...previous, loadingOlder: false }))
        await reload()
        return false
      }
      commit(forKey, (previous) => ({ ...previous, loadingOlder: false, error: errorMessage(error) }))
      return false
    } finally {
      if (older.current === controller) older.current = null
    }
  }, [commit, key, read, reload, visible])

  // First load, and a refresh of cached data when the view becomes visible.
  useEffect(() => {
    if (!visible) return
    if (stateRef.current.version === 0) void loadTail()
    else void append()
  }, [visible, key, loadTail, append])

  // Activity-driven appends, trailing-throttled.
  const lastActivity = useRef(activityKey)
  useEffect(() => {
    if (!visible || lastActivity.current === activityKey) return
    lastActivity.current = activityKey
    const timer = setTimeout(() => { void append() }, APPEND_THROTTLE_MS)
    return () => clearTimeout(timer)
  }, [activityKey, append, visible])

  // Fallback poll while a turn runs, plus one final read when it ends.
  const wasRunning = useRef(running)
  useEffect(() => {
    if (!visible) return
    if (wasRunning.current && !running) void append()
    wasRunning.current = running
    if (!running) return
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void append()
    }, RUNNING_POLL_MS)
    return () => clearInterval(timer)
  }, [append, running, visible])

  return { state, loadOlder, reload }
}
