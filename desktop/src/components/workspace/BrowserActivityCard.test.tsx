import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserActivity, BrowserTimeline } from '@/lib/workspace/browserActivity'
import { BrowserActivityCard } from './BrowserActivityCard'

const { watch, control, input } = vi.hoisted(() => ({
  watch: vi.fn(async (_scope: BrowserActivity, _signal: AbortSignal, _update: (timeline: BrowserTimeline) => void) => {}),
  control: vi.fn(async () => {}),
  input: vi.fn(async () => {}),
}))
vi.mock('@/lib/workspace/browserActivity', async original => ({
  ...await original<typeof import('@/lib/workspace/browserActivity')>(),
  watchBrowserActivity: watch, controlBrowserTab: control, sendBrowserInput: input,
}))
vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => key.split('.').pop() }))

const activity: BrowserActivity = {
  hostId: 'local', sessionId: 's', turnId: 't', messageId: 'm', tabId: 'tab', runId: 'r', driver: 'builtin',
  action: 'frame', sequence: 1, revision: 1, state: 'active', timestamp: 1, documentId: 1, image: 'b25l',
}
const click: BrowserActivity = { ...activity, image: undefined, sequence: 2, action: 'click', cursor: { x: 0.5, y: 0.4 } }
const newest: BrowserActivity = { ...activity, sequence: 3, image: 'dHdv' }
const replay = [activity, click, newest]
const button = (name: string) => screen.getByRole('button', { name })

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('collapses screenshots and the optional summary, associates the message, and plays archived frames read-only', () => {
  vi.useFakeTimers()
  const message = vi.fn()
  render(<BrowserActivityCard activity={newest} replay={replay} summary="fixture summary" onShowMessage={message} />)
  expect(screen.getByText('fixture summary').closest('details')).not.toHaveAttribute('open')
  expect(screen.queryByRole('img')).toBeNull()
  fireEvent.click(button('message'))
  expect(message).toHaveBeenCalledWith(newest)
  fireEvent.click(button('replay'))
  expect(screen.getByRole('dialog', { name: 'builtin' })).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'capture' })).toHaveAttribute('src', 'data:image/jpeg;base64,dHdv')
  expect(screen.getByText('readOnly')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'takeover' })).toBeNull()
  fireEvent.click(button('play'))
  expect(screen.getByRole('img')).toHaveAttribute('src', 'data:image/jpeg;base64,b25l')
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByRole('img')).toHaveAttribute('src', 'data:image/jpeg;base64,dHdv')
  expect(watch).not.toHaveBeenCalled()
})

it('allows takeover only on the current live frame, pauses one tab and drops the viewer on a host change', async () => {
  const view = render(<BrowserActivityCard activity={newest} liveRunId="r" />)
  expect(watch).not.toHaveBeenCalled()
  fireEvent.click(button('watch'))
  const [, signal, update] = watch.mock.calls[0]!
  act(() => update({ connected: true, canControl: true, events: replay }))
  fireEvent.click(button('previous'))
  expect(screen.queryByRole('button', { name: 'takeover' })).toBeNull()
  fireEvent.click(button('live'))
  await act(async () => { fireEvent.click(button('takeover')) })
  expect(control).toHaveBeenCalledWith(newest, 'takeover', signal)
  const paused: BrowserActivity = { ...newest, revision: 2, sequence: 4, state: 'paused', action: 'takeover', image: undefined }
  act(() => update({ connected: true, canControl: true, events: [...replay, paused] }))
  await act(async () => { fireEvent.click(button('resume')) })
  expect(control).toHaveBeenLastCalledWith(paused, 'resume', signal)
  act(() => update({ connected: false, canControl: false, events: replay }))
  expect(screen.queryByRole('button', { name: 'resume' })).toBeNull()
  view.rerender(<BrowserActivityCard activity={{ ...activity, hostId: 'remote' }} />)
  expect(signal.aborted).toBe(true)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('img')).toBeNull()
})

it('associates a rejected control with its button and cancels a closed viewer', async () => {
  control.mockRejectedValueOnce(new Error('revoked'))
  render(<BrowserActivityCard activity={newest} liveRunId="r" />)
  fireEvent.click(button('watch'))
  const [, signal, update] = watch.mock.calls[0]!
  act(() => update({ connected: true, canControl: true, events: replay }))
  await act(async () => { fireEvent.click(button('takeover')) })
  expect(button('takeover')).toHaveAccessibleDescription('failed')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(signal.aborted).toBe(true)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('sends scaled pointer, key, scroll, composed text and address changes from a held live tab only', async () => {
  render(<BrowserActivityCard activity={newest} liveRunId="r" />)
  fireEvent.click(button('watch'))
  const [, signal, update] = watch.mock.calls[0]!
  const held: BrowserActivity = { ...newest, state: 'paused', sequence: 4, revision: 2 }
  const show = (frame: BrowserActivity) => act(() => update({ connected: true, canControl: true, canInput: true, events: [...replay, frame] }))
  show(held)
  const surface = button('interact')
  vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 320, height: 160 } as DOMRect)
  const image = screen.getByRole('img')
  Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 640 } })
  fireEvent.load(image)
  await act(async () => { fireEvent.click(surface, { clientX: 90, clientY: 130 }) })
  expect(input).toHaveBeenLastCalledWith(held, { kind: 'click', x: 0.25, y: 0.75 }, signal)
  show({ ...held, sequence: 5 })
  await act(async () => { fireEvent.keyDown(surface, { key: 'Enter' }) })
  expect(input).toHaveBeenLastCalledWith(expect.anything(), { kind: 'key', key: 'Enter' }, signal)
  show({ ...held, sequence: 6 })
  await act(async () => { fireEvent.wheel(surface, { clientX: 170, clientY: 90, deltaY: 80 }) })
  expect(input).toHaveBeenLastCalledWith(expect.anything(), { kind: 'scroll', x: 0.5, y: 0.5, deltaX: 0, deltaY: 80 }, signal)
  show({ ...held, sequence: 7 })
  fireEvent.change(screen.getByRole('textbox', { name: 'input' }), { target: { value: '你好' } })
  await act(async () => { fireEvent.click(button('send')) })
  expect(input).toHaveBeenLastCalledWith(expect.anything(), { kind: 'text', text: '你好' }, signal)
  show({ ...held, sequence: 8 })
  fireEvent.change(screen.getByRole('textbox', { name: 'address' }), { target: { value: 'http://127.0.0.1/next' } })
  await act(async () => { fireEvent.click(button('visitAddress')) })
  expect(input).toHaveBeenLastCalledWith(expect.anything(), { kind: 'navigate', url: 'http://127.0.0.1/next' }, signal)
  fireEvent.click(button('previous'))
  expect(screen.queryByRole('button', { name: 'interact' })).toBeNull()
  fireEvent.click(button('live'))
  act(() => update({ connected: true, canControl: false, events: [...replay, held] }))
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(input).toHaveBeenCalledTimes(5)
})
