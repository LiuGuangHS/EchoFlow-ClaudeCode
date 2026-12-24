import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { reviewApi, type GitHead } from '@/api/review'
import { useWorkspaceReviewStore } from '@/stores/workspaceReviewStore'
import { GitReviewStatus } from './GitReviewStatus'

vi.mock('@/i18n', () => ({
  useTranslation: () => (key: string, params: Record<string, string> = {}) =>
    [key.replace('workspace.review.git.', ''), ...Object.values(params)].join(' '),
}))

const first: GitHead = {
  state: 'ok', branch: 'feature/one', headSha: 'a'.repeat(40), revision: 'rev-a', repository: 'org/repo',
}
const second: GitHead = { ...first, branch: 'feature/two', headSha: 'b'.repeat(40), revision: 'rev-b' }
const pr = {
  state: 'ok', number: 2, merge: 'conflicts', review: 'approved',
  checks: { passed: 12, failed: 1, pending: 3, unknown: 0 },
} as const

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('requests PR and CI only on demand and discards a late PR after a branch switch', async () => {
  let finish!: (value: GitHead & { pr: typeof pr }) => void
  const pending = new Promise<GitHead & { pr: typeof pr }>(resolve => { finish = resolve })
  const get = vi.spyOn(reviewApi, 'getGitStatus')
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ ...second, pr: { ...pr, number: 3 } })
  const view = render(<GitReviewStatus sessionId="s" head={first} active />)
  expect(screen.getByText('feature/one')).toBeInTheDocument()
  expect(screen.getByTitle(first.headSha!)).toHaveTextContent('aaaaaaaaaa')
  expect(get).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'query' }))
  const signal = get.mock.calls[0]![2]!.signal!
  expect(get.mock.calls[0]!.slice(0, 2)).toEqual(['s', 'rev-a'])
  view.rerender(<GitReviewStatus sessionId="s" head={second} active />)
  expect(signal.aborted).toBe(true)
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('pr 3 approved'))
  expect(screen.getByRole('status')).toHaveTextContent('conflicts')
  expect(screen.getByRole('status')).toHaveTextContent('checks 12 1 3 0')
  await act(async () => { finish({ ...first, pr }); await pending })
  expect(screen.getByRole('status')).toHaveTextContent('pr 3 approved')
  expect(screen.queryByText('feature/one')).not.toBeInTheDocument()
  view.unmount()
  expect(get.mock.calls[1]![2]!.signal!.aborted).toBe(true)
})

it('invalidates the review when the server observes a different SHA during the request', async () => {
  const invalidate = vi.spyOn(useWorkspaceReviewStore.getState(), 'invalidateSession')
  vi.spyOn(reviewApi, 'getGitStatus').mockResolvedValue({ ...first, headSha: second.headSha, pr })
  render(<GitReviewStatus sessionId="s" head={first} active />)
  fireEvent.click(screen.getByRole('button', { name: 'query' }))
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith('s'))
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})

it('stops checking inactive reviews and reports offline status on return', async () => {
  vi.useFakeTimers()
  const get = vi.spyOn(reviewApi, 'getGitStatus')
    .mockResolvedValueOnce({ ...first, pr: { state: 'none' } })
    .mockResolvedValue({ ...first, pr: { state: 'offline' } })
  const view = render(<GitReviewStatus sessionId="s" head={first} active />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'query' })) })
  expect(screen.getByRole('status')).toHaveTextContent('noPr')
  view.rerender(<GitReviewStatus sessionId="s" head={first} active={false} />)
  await act(async () => vi.advanceTimersByTimeAsync(120_000))
  expect(get).toHaveBeenCalledTimes(1)
  await act(async () => { view.rerender(<GitReviewStatus sessionId="s" head={first} active />) })
  expect(screen.getByRole('alert')).toHaveTextContent('offline')
  await act(async () => vi.advanceTimersByTimeAsync(60_000))
  expect(get).toHaveBeenCalledTimes(3)
})

it.each([{ branch: null }, { headSha: null }, { repository: null }])('keeps the head local for %o', override => {
  const get = vi.spyOn(reviewApi, 'getGitStatus')
  render(<GitReviewStatus sessionId="s" head={{ ...first, ...override }} active />)
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  expect(get).not.toHaveBeenCalled()
})
