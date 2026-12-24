import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { trajectoryApi } from '../../api/trajectory'
import type { TrajectoryPage, TrajectoryRow, TrajectoryRowDetail } from '../../types/trajectory'
import { clearTrajectoryDataCache, useTrajectoryData } from './useTrajectoryData'
import { clearTrajectoryDetailCache, useRowDetail } from './useTrajectoryDetail'

vi.mock('../../api/trajectory', () => ({
  trajectoryApi: { getPage: vi.fn(), getRow: vi.fn() },
}))

const getPage = vi.mocked(trajectoryApi.getPage)
const getRow = vi.mocked(trajectoryApi.getRow)
const options = { sessionId: 'session', visible: true, running: false, activityKey: 0 }
const row: TrajectoryRow = {
  id: 'a:reply', kind: 'assistant', turn: 1, ts: '2026-10-04T10:01:00Z', preview: 'reply',
  requestId: 'round', loc: [[10, 50]],
}

function page(extra: Partial<TrajectoryPage> = {}): TrajectoryPage {
  return {
    rows: [row], historyComplete: true, olderCursor: null, tailToken: 'tail',
    turnBase: 0, omittedOversizedEntries: 0, ...extra,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('trajectory history readers', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    clearTrajectoryDataCache()
    clearTrajectoryDetailCache()
  })

  it('coalesces concurrent reads and holds a late metric until its older response arrives', async () => {
    const initial = deferred<TrajectoryPage>()
    getPage.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(page())
    const first = renderHook(() => useTrajectoryData(options))
    const second = renderHook(() => useTrajectoryData(options))
    first.unmount()
    expect(getPage).toHaveBeenCalledTimes(1)
    expect(getPage.mock.calls[0]![2]?.signal?.aborted).toBe(false)
    await act(async () => initial.resolve(page({
      rows: [], olderCursor: 'before', requestMetrics: [{ requestId: 'round', ttftMs: 120 }],
    })))
    await act(async () => { await second.result.current.loadOlder() })
    expect(second.result.current.state.rows.get(row.id)?.ttftMs).toBe(120)
  })

  it('ignores a superseded tail even if its transport resolves after abort', async () => {
    const stale = deferred<TrajectoryPage>()
    getPage.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(page({ tailToken: 'new' }))
    const view = renderHook(() => useTrajectoryData(options))
    await act(async () => { await view.result.current.reload() })
    await act(async () => stale.resolve(page({ tailToken: 'old' })))
    expect(view.result.current.state.tailToken).toBe('new')
  })

  it('starts a fresh generation for all subscribers when one view reloads a shared tail', async () => {
    const stale = deferred<TrajectoryPage>()
    getPage.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(page({ tailToken: 'new' }))
      .mockResolvedValueOnce(page({ rows: [], tailToken: 'next' }))
    const first = renderHook(() => useTrajectoryData(options))
    const second = renderHook(() => useTrajectoryData(options))
    act(() => { void first.result.current.reload() })
    expect(getPage).toHaveBeenCalledTimes(2)
    expect(getPage.mock.calls[0]![2]?.signal?.aborted).toBe(true)
    await act(async () => stale.resolve(page({ tailToken: 'old' })))
    expect(first.result.current.state.tailToken).toBe('new')
    expect(second.result.current.state.tailToken).toBe('new')
    first.unmount()
    second.unmount()
    const third = renderHook(() => useTrajectoryData(options))
    await waitFor(() => expect(third.result.current.state.tailToken).toBe('next'))
    expect(getPage.mock.calls[2]![1]?.after).toBe('new')
  })

  it('blocks pagination against a replaced cursor until the new tail resolves', async () => {
    const fresh = deferred<TrajectoryPage>()
    getPage.mockResolvedValueOnce(page({ olderCursor: 'obsolete' })).mockReturnValueOnce(fresh.promise)
      .mockResolvedValueOnce(page({ rows: [{ ...row, id: 'a:old' }] }))
    const view = renderHook(() => useTrajectoryData(options))
    await waitFor(() => expect(view.result.current.state.olderCursor).toBe('obsolete'))
    act(() => { void view.result.current.reload() })
    await act(async () => { expect(await view.result.current.loadOlder()).toBe(false) })
    expect(getPage).toHaveBeenCalledTimes(2)
    await act(async () => fresh.resolve(page({ rows: [] })))
    expect(view.result.current.state.rows.size).toBe(0)
  })

  it('cancels pagination on reload and cannot revive a removed row', async () => {
    const older = deferred<TrajectoryPage>()
    getPage.mockResolvedValueOnce(page({ olderCursor: 'before' })).mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce(page({ rows: [], tailToken: 'new' }))
    const view = renderHook(() => useTrajectoryData(options))
    await waitFor(() => expect(view.result.current.state.olderCursor).toBe('before'))
    act(() => { void view.result.current.loadOlder() })
    await act(async () => { await view.result.current.reload() })
    expect(getPage.mock.calls[1]![2]?.signal?.aborted).toBe(true)
    await act(async () => older.resolve(page()))
    expect(view.result.current.state.rows.size).toBe(0)
    expect(view.result.current.state.loadingOlder).toBe(false)
  })

  it('shares a row read until its last consumer leaves and rejects stale cache writes', async () => {
    const stale = deferred<TrajectoryRowDetail>()
    const fresh = { rowId: row.id, entries: [{ uuid: 'new' }], truncated: false }
    getRow.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(fresh)
    const show = () => renderHook(() => useRowDetail('session', 'worker', row))
    const first = show()
    const second = show()
    first.unmount()
    expect(getRow).toHaveBeenCalledTimes(1)
    expect(getRow.mock.calls[0]![4]?.signal?.aborted).toBe(false)
    second.unmount()
    expect(getRow.mock.calls[0]![4]?.signal?.aborted).toBe(true)
    const third = show()
    await waitFor(() => expect(third.result.current.value).toEqual(fresh))
    third.unmount()
    await act(async () => stale.resolve({ ...fresh, entries: [{ uuid: 'old' }] }))
    expect(show().result.current.value).toEqual(fresh)
    expect(getRow).toHaveBeenCalledTimes(2)
  })
})
