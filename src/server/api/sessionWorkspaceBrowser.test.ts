import { expect, it, mock } from 'bun:test'
import type { BrowserAction } from '../services/browserPage.js'
import { BrowserUseService } from '../services/browserUseService.js'
import { handleSessionWorkspaceBrowserRoute, type BrowserViewer } from './sessionWorkspaceBrowser.js'

function fixture(frameIntervalMs = 1000) {
  const viewer = new AbortController()
  const permission = new AbortController()
  const url = 'http://127.0.0.1/'
  const calls: BrowserAction[] = []
  let changed!: () => void
  let documentId = 1
  const setViewing = mock((_visible: boolean) => {})
  const respond = mock(async (_action: BrowserAction, _signal: AbortSignal) => {})
  const service = new BrowserUseService(
    { hostId: 'local', sessionId: 'session', messageId: 'message', turnId: 'turn' },
    { signal: permission.signal, allowed: () => true },
    { frameIntervalMs, drivers: { builtin: async (_owner, _signal, change) => {
      changed = () => { documentId++; change() }
      return {
        tabId: 'tab', closed: new AbortController().signal, setViewing,
        async run(action, signal) {
          calls.push(action)
          await respond(action, signal)
          return { documentId, url, width: 640, height: 480, ...(action.action === 'screenshot' && { image: 'YWJj' }) }
        },
        dispose() {},
      }
    } } },
  )
  const path = url + 'api/sessions/session/workspace/browser?tabId=tab&runId=' + service.owner.runId
  const access = { hostId: 'local', signal: viewer.signal, canControl: true }
  const get = () => handleSessionWorkspaceBrowserRoute(new Request(path), 'session', service, access)
  const post = (action: string, revision: number, canControl = true) => handleSessionWorkspaceBrowserRoute(
    new Request(path, { method: 'POST', body: JSON.stringify({ action, revision }) }),
    'session', service, { ...access, canControl },
  )
  const send = (body: unknown, grant: BrowserViewer = access) => handleSessionWorkspaceBrowserRoute(
    new Request(path, { method: 'POST', body: JSON.stringify(body) }), 'session', service, grant,
  )
  return { service, path, get, post, send, viewer, access, permission, url, calls, setViewing, respond, change: () => changed() }
}

async function stream(response: Response) {
  const reader = response.body!.getReader()
  const read = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6))
  const { viewerId } = await read()
  const frame = async () => {
    for (let i = 0; i < 10; i++) {
      const { event } = await read()
      if (event.action === 'frame') return event
    }
    throw new Error('No fresh frame')
  }
  return { viewerId, read, frame, close: () => reader.cancel() }
}

it('requires an active device stream for remote takeover and denies a second paired device control of the held tab', async () => {
  const f = fixture()
  try {
    await f.service.execute({ action: 'open', url: f.url })
    expect((await f.post('takeover', 1)).status).toBe(409)
    const first = await stream(await f.get())
    const other = { ...f.access, signal: new AbortController().signal }
    const second = await stream(await handleSessionWorkspaceBrowserRoute(new Request(f.path), 'session', f.service, other))
    expect(first.viewerId).not.toBe(second.viewerId)
    expect((await f.send({ action: 'takeover', revision: 1, viewerId: first.viewerId }, other)).status).toBe(409)
    expect((await f.send({ action: 'takeover', revision: 1, viewerId: first.viewerId })).status).toBe(200)
    expect((await f.send({ action: 'resume', revision: 2, viewerId: second.viewerId }, other)).status).toBe(409)
    expect((await f.send({ action: 'resume', revision: 2 }, other)).status).toBe(409)
    await first.close()
    expect((await f.send({ action: 'resume', revision: 2, viewerId: first.viewerId })).status).toBe(409)
    expect((await f.send({ action: 'resume', revision: 2 }, { ...f.access, local: true })).status).toBe(200)
    await second.close()
    expect(f.setViewing.mock.calls).toEqual([[true], [false]])
  } finally {
    f.service.dispose()
  }
})

it('accepts one input per fresh paused frame, invalidates it on navigation, and cancels in-flight input on disconnect', async () => {
  const f = fixture(40)
  try {
    await f.service.execute({ action: 'open', url: f.url })
    const view = await stream(await f.get())
    expect(typeof view.viewerId).toBe('string')
    const input = (frame: { revision: number; sequence: number; documentId: number }) => ({
      action: 'input', viewerId: view.viewerId, revision: frame.revision, sequence: frame.sequence, documentId: frame.documentId,
      input: { kind: 'text' as const, text: 'private-text' },
    })
    const initial = await view.frame()
    expect((await f.send(input(initial))).status).toBe(409)
    expect((await f.send({ action: 'takeover', revision: 1, viewerId: view.viewerId })).status).toBe(200)
    expect((await f.send({ ...input(initial), revision: 2 })).status).toBe(409)
    const fresh = input(await view.frame())
    expect((await f.send({ ...fresh, viewerId: crypto.randomUUID() })).status).toBe(409)
    expect((await f.send({ ...fresh, documentId: 2 })).status).toBe(409)
    expect((await f.send(fresh, { ...f.access, canControl: false })).status).toBe(403)
    for (const invalid of [
      { kind: 'key', key: 'F12' }, { kind: 'text', text: 'x'.repeat(8193) },
      { kind: 'click', x: 1, y: 0 }, { kind: 'scroll', x: 0, y: 0, deltaX: 0, deltaY: 1e5 },
      { kind: 'text', text: 'x', extra: true }, { kind: 'evaluate', value: 'ignored' },
    ]) expect((await f.send({ ...fresh, input: invalid })).status).toBe(400)
    expect((await f.send(fresh)).status).toBe(200)
    expect((await f.send(fresh)).status).toBe(409)
    const manual = f.calls.filter(action => action.action === 'manual')
    expect(manual).toHaveLength(1)
    expect(manual[0]).toEqual({ action: 'manual', input: fresh.input, documentId: 1, width: 640, height: 480 })
    expect(JSON.stringify(f.service.replay('tab'))).not.toContain('private-text')
    expect(JSON.stringify(f.service.replay('tab'))).not.toContain(view.viewerId)
    const old = input(await view.frame())
    f.change()
    expect((await f.send(old)).status).toBe(409)
    const next = input(await view.frame())
    expect(next.documentId).toBe(2)
    let dispatched!: (signal: AbortSignal) => void
    const started = new Promise<AbortSignal>(resolve => { dispatched = resolve })
    f.respond.mockImplementationOnce((_action, signal) => new Promise(() => { dispatched(signal) }))
    const pending = f.send(next)
    const operation = await started
    await view.close()
    expect(operation.aborted).toBe(true)
    expect((await pending).status).toBe(409)
    expect((await f.send(next)).status).toBe(409)
    await expect(f.service.execute({ tabId: 'tab', action: 'observe' })).rejects.toThrow('manual')
  } finally {
    f.service.dispose()
  }
})

it('streams the current tab, rejects stale control, and drops the viewer on revocation', async () => {
  const { service, get, post, path, viewer, access, url } = fixture()
  try {
    await service.execute({ action: 'open', url })
    const response = await get()
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const reader = response.body!.getReader()
    const read = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6))
    expect(await read()).toMatchObject({ type: 'history', canControl: true, events: [{ action: 'open' }] })
    expect(await read()).toMatchObject({ type: 'event', event: { action: 'frame', image: 'YWJj' } })
    expect((await post('type', 1)).status).toBe(400)
    expect((await post('takeover', 1, false)).status).toBe(403)
    expect((await post('takeover', 1)).status).toBe(200)
    expect(await read()).toMatchObject({ event: { state: 'paused', revision: 2 } })
    expect((await post('resume', 1)).status).toBe(409)
    expect((await post('resume', 2)).status).toBe(200)
    expect(await read()).toMatchObject({ event: { state: 'active', revision: 3 } })
    const replay = await handleSessionWorkspaceBrowserRoute(new Request(path + '&replay=1'), 'session', service, access)
    expect(await replay.json()).toHaveLength(4)
    viewer.abort()
    expect(await read()).toEqual({ type: 'revoked' })
    expect((await reader.read()).done).toBe(true)
    expect((await post('takeover', 3)).status).toBe(403)
    expect((await get()).status).toBe(403)
  } finally {
    service.dispose()
  }
})

it('blocks another host, session or previous run and terminates streams when a turn ends', async () => {
  const { service, path, get, permission, url, access } = fixture()
  try {
    await service.execute({ action: 'open', url })
    expect((await handleSessionWorkspaceBrowserRoute(new Request(path), 'foreign', service, access)).status).toBe(403)
    expect((await handleSessionWorkspaceBrowserRoute(new Request(path), 'session', service, { ...access, hostId: 'other' })).status).toBe(403)
    expect((await handleSessionWorkspaceBrowserRoute(new Request(path + '-old'), 'session', service, access)).status).toBe(409)
    const first = await get()
    await first.body!.cancel()
    const second = await get()
    permission.abort()
    expect(await second.text()).toContain('"type":"revoked"')
  } finally {
    service.dispose()
  }
})
