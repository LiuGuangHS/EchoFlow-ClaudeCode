import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { endConnection } from '@/api/connectionLifetime'
import { sessionsApi, type BackgroundOutput } from '@/api/sessions'
import { BackgroundTaskOutput } from './BackgroundTaskOutput'

vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => key }))
vi.mock('@/stores/chatStore', () => ({ useChatStore: (select: (state: unknown) => unknown) => select({ sessions: {} }) }))

const page: BackgroundOutput = { taskId: 'task', state: 'available', text: 'old\r\x1b[32mnew\x1b[0m', totalBytes: 120, truncated: true, startOffset: 20 }
const button = (name = 'trajectory.context.commandOutput') => screen.getByRole('button', { name })

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('fetches only after expansion, strips terminal escapes and reads earlier bytes once', async () => {
  const read = vi.spyOn(sessionsApi, 'backgroundOutput').mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...page, text: 'prefix\n', truncated: false, startOffset: 0 })
  const view = render(<BackgroundTaskOutput sessionId="one" taskId="task" running />)
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(button())
  expect(screen.getByRole('status')).toHaveTextContent('common.loading')
  expect(button('workspace.review.refresh')).toBeDisabled()
  expect(await screen.findByText('new')).toBeVisible()
  expect(screen.queryByText('common.loading')).toBeNull()
  expect(button('workspace.review.refresh')).toBeEnabled()
  expect(screen.getByText(/truncated/)).toBeVisible()
  fireEvent.click(button('trace.list.loadMore'))
  expect(await screen.findByText('prefix new')).toBeVisible()
  expect(read).toHaveBeenLastCalledWith('one', 'task', expect.any(AbortSignal), 20)
  view.rerender(<BackgroundTaskOutput sessionId="one" taskId="task" running={false} />)
  expect(read).toHaveBeenCalledTimes(2)
  expect(screen.queryByText(/truncated/)).toBeNull()
})

it('polls a running command, stops on collapse and discards late results after switching host', async () => {
  vi.useFakeTimers()
  let resolve!: (value: BackgroundOutput) => void
  const read = vi.spyOn(sessionsApi, 'backgroundOutput').mockResolvedValueOnce({ ...page, state: 'empty', text: '' })
    .mockResolvedValueOnce(page).mockImplementationOnce(() => new Promise(done => { resolve = done }))
  render(<BackgroundTaskOutput sessionId="one" taskId="task" running />)
  await act(async () => { fireEvent.click(button()) })
  expect(screen.getByText('tool.noOutput')).toBeVisible()
  await act(async () => vi.advanceTimersByTimeAsync(2500))
  expect(screen.getByText('new')).toBeVisible()
  fireEvent.click(button())
  expect(read.mock.calls[1]?.[2].aborted).toBe(true)
  await act(async () => vi.advanceTimersByTimeAsync(5000))
  expect(read).toHaveBeenCalledTimes(2)
  fireEvent.click(button())
  act(() => endConnection())
  expect(read.mock.calls[2]?.[2].aborted).toBe(true)
  await act(async () => resolve(page))
  expect(screen.queryByText('new')).toBeNull()
  expect(button()).toHaveAttribute('aria-expanded', 'false')
})

it('collapses on a session or task change and never implicitly opens another task', async () => {
  const read = vi.spyOn(sessionsApi, 'backgroundOutput').mockResolvedValue(page)
  const view = render(<BackgroundTaskOutput sessionId="one" taskId="task" running />)
  fireEvent.click(button())
  expect(await screen.findByText('new')).toBeVisible()
  view.rerender(<BackgroundTaskOutput sessionId="two" taskId="task" running />)
  expect(screen.queryByText('new')).toBeNull()
  expect(button()).toHaveAttribute('aria-expanded', 'false')
  expect(read.mock.calls[0]?.[2].aborted).toBe(true)
  expect(read).toHaveBeenCalledTimes(1)
})

it('allows retrying a failed read and distinguishes a missing file from empty output', async () => {
  vi.spyOn(sessionsApi, 'backgroundOutput').mockRejectedValueOnce(new Error('private detail'))
    .mockResolvedValueOnce({ ...page, state: 'missing', text: '', truncated: false })
  render(<BackgroundTaskOutput sessionId="one" taskId="task" running={false} />)
  fireEvent.click(button())
  expect(await screen.findByRole('alert')).toHaveTextContent('chat.backgroundTasks.outputFailed')
  fireEvent.click(button('workspace.review.refresh'))
  expect(await screen.findByText('workspace.previewState.missing')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})
