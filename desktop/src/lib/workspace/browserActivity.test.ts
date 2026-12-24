import { afterEach, expect, it, vi } from 'vitest'
import { setAuthToken } from '../../api/client'
import { endConnection } from '../../api/connectionLifetime'
import { browserReplay, controlBrowserTab, loadBrowserReplay, sendBrowserInput, watchBrowserActivity, type BrowserActivity } from './browserActivity'

const activity: BrowserActivity = {
  hostId: 'local', sessionId: 'a/b', turnId: 'turn', messageId: 'message', runId: 'run', tabId: 'tab',
  driver: 'builtin', sequence: 1, revision: 1, timestamp: 123, state: 'active', action: 'open',
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setAuthToken(null)
})

function feed() {
  let output!: ReadableStreamDefaultController<Uint8Array>
  const cancel = vi.fn()
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) { output = controller }, cancel,
  }))
  const fetch = vi.fn().mockResolvedValue(response)
  vi.stubGlobal('fetch', fetch)
  const send = (packet: unknown) => {
    const bytes = new TextEncoder().encode('data: ' + JSON.stringify(packet) + '\n\n')
    output.enqueue(bytes.slice(0, 10))
    output.enqueue(bytes.slice(10))
  }
  return { send, fetch, cancel }
}

it('reads a scoped replay without granting control and respects an expired history', async () => {
  const frame = { ...activity, action: 'frame', image: 'YWJj', sequence: 2 }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json([activity, frame, { ...frame, hostId: 'previous', sequence: 3 }]))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
  vi.stubGlobal('fetch', fetch)
  setAuthToken('fixture')
  const { signal } = new AbortController()
  expect(await loadBrowserReplay(activity, signal)).toEqual({
    events: [activity, frame], connected: false, canControl: false,
  })
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/a%2Fb/workspace/browser?tabId=tab&runId=run&replay=1'),
    { signal, cache: 'no-store', redirect: 'error', headers: { Authorization: 'Bearer fixture' } })
  expect(await loadBrowserReplay(activity, signal)).toEqual({ events: [], connected: false, canControl: false })
  await expect(loadBrowserReplay(activity, signal)).rejects.toThrow('unavailable')
})

it('authenticates a continuous stream and makes disconnected frames read-only', async () => {
  const { send, fetch, cancel } = feed()
  const controller = new AbortController()
  setAuthToken('fixture')
  const update = vi.fn()
  const pending = watchBrowserActivity(activity, controller.signal, update)
  send({ type: 'history', events: [activity], canControl: true })
  send({ type: 'event', event: { ...activity, sequence: 2, action: 'frame', image: 'YWJj' } })
  send({ type: 'event', event: { ...activity, sequence: 4, action: 'frame', image: 'bGF0ZQ==' } })
  await expect(pending).rejects.toThrow('Discontinuous')
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/a%2Fb/workspace/browser?tabId=tab&runId=run'),
    expect.objectContaining({ headers: { Accept: 'text/event-stream', Authorization: 'Bearer fixture' } }))
  expect(update.mock.calls.map(call => call[0].canControl)).toEqual([false, true, false])
  expect(update.mock.calls[2]![0].events).toHaveLength(2)
  expect(cancel).toHaveBeenCalledOnce()
  fetch.mockResolvedValueOnce(Response.json({ ok: true }))
  await controlBrowserTab(activity, 'takeover', controller.signal)
  expect(fetch).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
    method: 'POST', body: JSON.stringify({ revision: 1, action: 'takeover' }),
  }))
})

it('purges frames on revocation and stops a quiet stream', async () => {
  const { send, cancel } = feed()
  const update = vi.fn()
  const controller = new AbortController()
  const pending = watchBrowserActivity(activity, controller.signal, update)
  send({ type: 'history', events: [{ ...activity, image: 'YWJj' }], canControl: true })
  send({ type: 'revoked' })
  await pending
  expect(update).toHaveBeenLastCalledWith({ connected: false, canControl: false, events: [] })
  expect(cancel).toHaveBeenCalledOnce()
})

it('makes the last live frame read-only on silent frame loss', async () => {
  vi.useFakeTimers()
  const { send, cancel } = feed()
  const update = vi.fn()
  const pending = watchBrowserActivity(activity, new AbortController().signal, update)
  send({ type: 'history', events: [activity], canControl: true })
  send({ type: 'event', event: { ...activity, sequence: 2, action: 'frame', image: 'YWJj' } })
  await vi.advanceTimersByTimeAsync(6100)
  await pending
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ connected: false, canControl: false }))
  expect(cancel).toHaveBeenCalledOnce()
})

it('does not extend a missing frame deadline when only action metadata keeps arriving', async () => {
  vi.useFakeTimers()
  const { send, cancel } = feed()
  const update = vi.fn()
  const pending = watchBrowserActivity(activity, new AbortController().signal, update)
  send({ type: 'history', events: [activity], canControl: true })
  send({ type: 'event', event: { ...activity, sequence: 2, action: 'frame', image: 'YWJj' } })
  await vi.advanceTimersByTimeAsync(4000)
  send({ type: 'event', event: { ...activity, sequence: 3, action: 'observe' } })
  await vi.advanceTimersByTimeAsync(2100)
  expect(cancel).toHaveBeenCalledOnce()
  await pending
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ connected: false, canControl: false }))
})

it('rejects foreign host, session, turn, tab, stale run and malformed frames in history', () => {
  const invalid = [{ hostId: 'other' }, { sessionId: 'other' }, { turnId: 'other' }, { tabId: 'other' },
    { runId: 'old' }, { messageId: 'old' }, { image: 'not a jpeg' }, { cursor: { x: -1, y: 2 } }]
  const result = browserReplay(activity, [activity, ...invalid.map((patch, i) => ({ ...activity, ...patch, sequence: i + 2 }))])
  expect(result).toEqual({ connected: false, canControl: false, events: [activity] })
})

it('binds manual input to one live frame, drops it on navigation, and stops at a connection change even for the same URL', async () => {
  const { send, fetch, cancel } = feed()
  const update = vi.fn()
  const controller = new AbortController()
  const viewerId = '8accb587-82d0-4c0e-9426-0350aaccf5c6'
  const held = { ...activity, state: 'paused', revision: 2, action: 'frame', image: 'YWJj', documentId: 1 }
  const pending = watchBrowserActivity(activity, controller.signal, update)
  send({ type: 'history', events: [held], canControl: true, viewerId })
  const key = { kind: 'key', key: 'Enter' } as const
  await vi.waitFor(() => expect(update).toHaveBeenCalledOnce())
  const last = () => update.mock.calls[update.mock.calls.length - 1]![0]
  await expect(sendBrowserInput(last().events[0], key, controller.signal)).rejects.toThrow()
  send({ type: 'event', event: { ...held, sequence: 2 }, canControl: true, canInput: true })
  await vi.waitFor(() => expect(last().canInput).toBe(true))
  const shown = last().events.at(-1)
  fetch.mockResolvedValueOnce(Response.json({ ok: true }))
  await sendBrowserInput(shown, key, controller.signal)
  expect(JSON.parse(fetch.mock.calls[fetch.mock.calls.length - 1]![1].body)).toEqual({
    action: 'input', input: key, viewerId, revision: 2, sequence: 2, documentId: 1,
  })
  await expect(sendBrowserInput(shown, key, controller.signal)).rejects.toThrow()
  send({ type: 'event', event: { ...held, sequence: 3, revision: 3, action: 'changed', image: undefined }, canControl: false })
  await vi.waitFor(() => expect(last().canControl).toBe(false))
  expect(last().canInput).toBeFalsy()
  send({ type: 'event', event: { ...held, sequence: 4, revision: 3, documentId: 2 }, canControl: true, canInput: true })
  await vi.waitFor(() => expect(last().canInput).toBe(true))
  const newer = last().events.at(-1)
  endConnection()
  await pending
  expect(cancel).toHaveBeenCalledOnce()
  expect(last().events).toEqual([])
  await expect(controlBrowserTab(newer, 'resume', controller.signal)).rejects.toThrow()
  await expect(sendBrowserInput(newer, key, controller.signal)).rejects.toThrow()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('does not leave a held frame actionable when only paused heartbeats continue', async () => {
  vi.useFakeTimers()
  const { send } = feed()
  const update = vi.fn()
  const pending = watchBrowserActivity(activity, new AbortController().signal, update)
  send({ type: 'history', events: [activity], viewerId: crypto.randomUUID(), canControl: true })
  send({ type: 'event', event: { ...activity, state: 'paused', sequence: 2, action: 'frame', image: 'YWJj', documentId: 1 },
    canControl: true, canInput: true })
  await vi.advanceTimersByTimeAsync(4000)
  send({ type: 'heartbeat' })
  await vi.advanceTimersByTimeAsync(2500)
  expect(update.mock.calls[update.mock.calls.length - 1]![0].canInput).toBeFalsy()
  await pending
})
