import { expect, test } from 'bun:test'
import { handleSessionWorkspaceBrowserRoute } from '../../../src/server/api/sessionWorkspaceBrowser'
import { BrowserUseService } from '../../../src/server/services/browserUseService'
import { ApiClient, type FetchAdapter } from './client'
import {
  appendFrames, browserPicture, browserTabs, BrowserViewer, initialBrowserView, type BrowserTab,
} from './browserUse'

const tab: BrowserTab = {
  sessionId: 'session', runId: 'run', tabId: 'tab', messageId: 'message', turnId: 'turn', hostId: 'local',
  action: 'open', state: 'active', revision: 1, timestamp: 150, sequence: 1, driver: 'builtin',
}
const host = { id: 'paired', name: 'fixture', auth: 'remote' as const, url: 'https://paired.example' }
const tick = async () => { await Bun.sleep(0) }

test('browser activities accept only this session on the host served by the paired gateway', () => {
  expect(browserTabs([{ ...tab, hostId: 'another' }, tab], 'session')).toEqual([tab])
  expect(browserTabs([{ ...tab, sessionId: 'other' }], 'session')).toEqual([])
})

test('real authenticated client and server handler stream a tab, take over, resume, replay and revoke', async () => {
  const permission = new AbortController()
  const viewer = new AbortController()
  const service = new BrowserUseService(
    { hostId: 'local', sessionId: 'session', messageId: 'message', turnId: 'turn' },
    { signal: permission.signal, allowed: () => true },
    { drivers: { builtin: async () => ({
      tabId: 'one+two', closed: new AbortController().signal,
      run: async action => ({ documentId: 2, url: 'https://fixture.example/private', width: 100, height: 200,
        ...(action.action === 'screenshot' && { image: 'YWJj' }) }),
      dispose() {},
    }) } },
  )
  const requests: string[] = []
  const fetch: FetchAdapter = async (url, init) => {
    expect(init.headers.Authorization).toBe('Bearer fixture')
    expect(init.redirect).toBe('error')
    expect(init.credentials).toBe('omit')
    expect(new URL(url).searchParams.get('tabId')).toBe('one+two')
    requests.push(init.method)
    return handleSessionWorkspaceBrowserRoute(new Request(url, init), 'session', service,
      { signal: viewer.signal, hostId: 'local', canControl: true })
  }
  const client = new ApiClient(host, 'fixture', { fetch })
  const { tabId } = await service.execute({ action: 'open', url: 'https://fixture.example' })
  const [target] = browserTabs([...service.replay(tabId)], 'session')
  let state = initialBrowserView()
  const live = new BrowserViewer(client, target!, value => { state = value })
  try {
    const done = live.open()
    await tick()
    expect(state.phase).toBe('live')
    expect(state.frames.at(-1)?.image).toBe('YWJj')
    expect(state.frames.at(-1)?.origin).toBe('https://fixture.example')
    await live.control('cancel', 1)
    await Promise.all([live.control('takeover', 1), live.control('takeover', 1)])
    await tick()
    expect(state.frames.at(-1)?.state).toBe('paused')
    await live.control('resume', 1)
    expect(requests).toEqual(['GET', 'POST'])
    await live.control('resume', 2)
    await tick()
    expect(state.frames.at(-1)?.state).toBe('active')
    let history = initialBrowserView()
    const playback = new BrowserViewer(client, target!, value => { history = value })
    await playback.open(true)
    expect(history.phase).toBe('replay')
    expect(history.frames.map(row => row.action)).toContain('takeover')
    await playback.control('takeover', 3)
    playback.dispose()
    viewer.abort()
    await done
    expect(state).toMatchObject({ phase: 'revoked', frames: [], canControl: false })
    await live.control('takeover', 3)
    expect(requests).toEqual(['GET', 'POST', 'POST', 'GET'])
  } finally {
    live.dispose()
    service.dispose()
  }
})

function mockStream() {
  let stream!: ReadableStreamDefaultController<Uint8Array>
  let cancelled = false
  const posts: unknown[] = []
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller }, cancel() { cancelled = true } })
  const send = (data: unknown) => {
    const wire = new TextEncoder().encode('data: ' + JSON.stringify(data) + '\r\n\r\n')
    for (const byte of wire) stream.enqueue(new Uint8Array([byte]))
  }
  let state = initialBrowserView()
  const client = new ApiClient(host, 'fixture', {
    fetch: async (_, init) => {
      posts.push(init.body)
      return Response.json({ ok: true })
    },
    streamFetch: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
  })
  const viewer = new BrowserViewer(client, tab, value => { state = value })
  return { viewer, send, posts, state: () => state, cancelled: () => cancelled }
}

test('manual control is bound to this connected viewer and consumes only the exact current frame once', async () => {
  const grant = new AbortController()
  const other = new AbortController()
  const inputs: unknown[] = []
  const service = new BrowserUseService(
    { hostId: 'local', sessionId: 'session', messageId: 'message', turnId: 'turn' },
    { signal: new AbortController().signal, allowed: () => true },
    { frameIntervalMs: 25, drivers: { builtin: async () => ({
      tabId: 'tab', closed: new AbortController().signal,
      run: async action => {
        if (action.action === 'manual') inputs.push(action.input)
        return { documentId: 0, url: 'https://fixture.example', width: 640, height: 480,
          ...(action.action === 'screenshot' && { image: 'YWJj' }) }
      },
      dispose() {},
    }) } },
  )
  await service.execute({ action: 'open', url: 'https://fixture.example' })
  const [target] = browserTabs([...service.replay('tab')], 'session')
  function watch(controller: AbortController) {
    const client = new ApiClient(host, 'fixture', {
      fetch: async (url, init) => handleSessionWorkspaceBrowserRoute(new Request(url, init), 'session', service,
        { signal: controller.signal, hostId: 'local', canControl: true }),
    })
    let state = initialBrowserView()
    const viewer = new BrowserViewer(client, target!, next => { state = next })
    const done = viewer.open()
    return { viewer, done, state: () => state }
  }
  const a = watch(grant)
  const b = watch(other)
  try {
    await tick()
    await a.viewer.control('takeover', 1)
    for (let n = 0; !a.state().canInput && n < 25; n++) await Bun.sleep(10)
    expect(a.state().canInput).toBe(true)
    expect(b.state().canControl).toBe(false)
    const frame = a.state().frames.at(-1)!
    expect(frame.documentId).toBe(0)
    const click = { kind: 'click', x: 0.25, y: 0.625 } as const
    await b.viewer.input(b.state().frames.at(-1)!, click)
    await Promise.all([a.viewer.input(frame, click), a.viewer.input(frame, click)])
    await tick()
    expect(a.state().phase).toBe('live')
    expect(a.state().frames.some(row => row.action === 'manual')).toBe(true)
    expect(inputs).toEqual([click])
    expect(a.state().canInput).toBe(true)
    await a.viewer.input(frame, click)
    await a.viewer.input(a.state().frames.at(-1)!, { kind: 'text', text: '移动输入' })
    await tick()
    expect(inputs).toEqual([click, { kind: 'text', text: '移动输入' }])
    expect(JSON.stringify(a.state())).not.toContain('移动输入')
    await a.viewer.control('resume', 2)
    await tick()
    expect(a.state().canInput).toBe(false)
    expect(b.state().canControl).toBe(true)
    grant.abort()
    await a.done
    expect(a.state().frames).toEqual([])
    await a.viewer.input(frame, click)
    expect(inputs).toHaveLength(2)
  } finally {
    a.viewer.dispose()
    b.viewer.dispose()
    service.dispose()
    await Promise.all([a.done, b.done])
  }
})

test('a superseded frame cannot restore authority and a disconnected input never repeats', async () => {
  const { viewer, send, posts, state } = mockStream()
  const done = viewer.open()
  const viewerId = '12345678-abcd-4abc-8899-123456789abc'
  const shot = { ...tab, state: 'paused', action: 'frame', documentId: 7, image: 'YQ==', sequence: 2 }
  try {
    send({ type: 'history', events: [tab], canControl: true, viewerId })
    send({ type: 'event', event: shot, canControl: true, canInput: true })
    await tick()
    const frame = state().frames.at(-1)!
    await viewer.input(frame, { kind: 'key', key: 'Enter' })
    await viewer.input(frame, { kind: 'key', key: 'Enter' })
    expect(posts.map(value => JSON.parse(String(value)))).toEqual([{
      action: 'input', viewerId, revision: 1, sequence: 2, documentId: 7, input: { kind: 'key', key: 'Enter' },
    }])
    send({ type: 'event', event: { ...shot, sequence: 3 }, canControl: false, canInput: false })
    send({ type: 'event', event: shot, canControl: true, canInput: true })
    await tick()
    expect(state().canControl).toBe(false)
    expect(state().canInput).toBe(false)
    await viewer.input(state().frames.at(-1)!, { kind: 'text', text: 'ignored' })
    expect(posts).toHaveLength(1)
  } finally {
    viewer.dispose()
    await done
  }
})

test('a fragmented frame, late SSE confirmation and explicit cancellation respect the live revision', async () => {
  const { viewer, send, state, posts, cancelled } = mockStream()
  const done = viewer.open()
  send({ type: 'history', events: [{ ...tab, extra: '你好' }], canControl: true, canCancel: true })
  await tick()
  await viewer.control('cancel', 1)
  await viewer.control('takeover', 1)
  expect(state().pending).toBe('takeover')
  await viewer.control('takeover', 1)
  send({ type: 'event', event: { ...tab, sequence: 2, action: 'takeover', revision: 2, state: 'paused' } })
  await tick()
  expect(state().pending).toBeUndefined()
  expect(posts).toHaveLength(2)
  viewer.dispose()
  await done
  expect(cancelled()).toBe(true)
  await viewer.control('resume', 2)
  expect(posts).toHaveLength(2)
})

test('foreign, withdrawn or disconnected streams clear images, and old hosts offer no controls', async () => {
  for (const field of ['sessionId', 'turnId', 'runId', 'tabId', 'hostId', 'messageId']) {
    const { viewer, send, state, posts } = mockStream()
    const done = viewer.open()
    send({ type: 'history', canControl: false, events: [{ ...tab, image: 'YQ==' }] })
    await tick()
    await viewer.control('takeover', 1)
    expect(posts).toHaveLength(0)
    send({ type: 'event', event: { ...tab, sequence: 2, [field]: 'wrong' } })
    await done
    expect(state()).toMatchObject({ phase: 'stale', frames: [] })
  }
  for (const [status, phase] of [[404, 'unavailable'], [401, 'revoked'], [409, 'stale'], [503, 'interrupted']] as const) {
    const client = new ApiClient(host, 'fixture', { fetch: async () => new Response(null, { status }) })
    let result = initialBrowserView()
    await new BrowserViewer(client, tab, value => { result = value }).open()
    expect(result).toMatchObject({ phase, canControl: false, frames: [] })
  }
})

test('late replay cannot publish after a switch, and cursors stop at document boundaries', async () => {
  let resolve!: (response: Response) => void
  const client = new ApiClient(host, 'fixture', { fetch: () => new Promise<Response>(done => { resolve = done }) })
  const results: unknown[] = []
  const viewer = new BrowserViewer(client, tab, view => results.push(view))
  const done = viewer.open(true)
  viewer.dispose()
  resolve(Response.json([{ ...tab, image: 'YQ==' }]))
  await done
  expect(results).toHaveLength(0)
  const frames = appendFrames(tab, [], [
    { ...tab, action: 'click', cursor: { x: 0.2, y: 0.3 }, documentId: 1 },
    { ...tab, action: 'frame', image: 'YQ==', sequence: 2, documentId: 1 },
    { ...tab, action: 'changed', sequence: 3 },
  ])
  expect(browserPicture(frames, 1)).toEqual({ image: 'YQ==', cursor: { x: 0.2, y: 0.3 } })
  expect(browserPicture(frames, 2).image).toBeUndefined()
  expect(appendFrames(tab, frames, [tab])).toHaveLength(3)
  expect(() => appendFrames(tab, [], [{ ...tab, image: 'https://foreign/' }])).toThrow()
})
