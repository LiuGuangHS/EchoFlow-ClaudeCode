import { afterEach, expect, it, mock } from 'bun:test'
import { BrowserUseService, type BrowserActivity, type BrowserOptions } from './browserUseService.js'
import type { BrowserAction, BrowserDriver } from './browserPage.js'

const url = 'http://127.0.0.1/path?private=value'
const cleanup: BrowserUseService[] = []
afterEach(() => {
  for (const service of cleanup.splice(0)) service.dispose()
})

function fixture(options: Partial<BrowserOptions> = {}) {
  const events: BrowserActivity[] = []
  const grant = new AbortController()
  const released: string[] = []
  const pages = new Map<string, { change: () => void; close: () => void }>()
  const calls: { tabId: string; action: BrowserAction; signal: AbortSignal }[] = []
  const respond = mock(async (_action: BrowserAction) => {})
  const driver: BrowserDriver = async (_scope, _active, change) => {
    const tabId = 'page-' + pages.size
    const closed = new AbortController()
    pages.set(tabId, { change, close: () => closed.abort() })
    return {
      tabId, closed: closed.signal,
      dispose: () => { released.push(tabId) },
      async run(action, signal) {
        calls.push({ tabId, action, signal })
        await respond(action)
        return { url, documentId: 1, width: 200, height: 100, ...(action.action === 'screenshot' && { image: 'YWJj' }) }
      },
    }
  }
  const allowed = mock(() => true)
  const owner = { hostId: 'local', sessionId: 'session', turnId: 'turn', messageId: 'message' }
  const service = new BrowserUseService(owner, { signal: grant.signal, allowed }, {
    drivers: { builtin: driver }, onActivity: event => events.push(event), ...options,
  })
  cleanup.push(service)
  const open = async () => (await service.execute({ action: 'open', url })).tabId
  return { service, events, open, released, pages, calls, respond, grant, allowed }
}

it('uses the granted target and refuses internal ports before creating or navigating a tab', async () => {
  const { service, pages, calls, open } = fixture({ blockedPorts: new Set([4189]) })
  await expect(service.execute({ action: 'open', url: 'http://localhost:4189/api' })).rejects.toThrow()
  expect(pages.size).toEqual(0)
  const tabId = await open()
  await expect(service.execute({ action: 'navigate', tabId, url: 'http://[::1]:4189/' })).rejects.toThrow()
  expect(calls.length).toBe(1)
  const system = fixture({ defaultDriver: 'system' })
  await expect(system.open()).rejects.toThrow('unavailable')
  expect(system.pages.size).toBe(0)
})

it('cancels only the selected tab on takeover and rechecks grant, run, revision and page before resume', async () => {
  const { service, calls, pages, events, respond, open, allowed, released } = fixture()
  const [tabId, other] = await Promise.all([open(), open()])
  const control = { runId: service.owner.runId, tabId, revision: 1 }
  respond.mockImplementationOnce(() => new Promise(() => {}))
  const pending = service.execute({ action: 'observe', tabId })
  await service.control({ ...control, action: 'takeover' })
  await expect(pending).rejects.toThrow()
  expect(calls[2]?.signal.aborted).toBe(true)
  await expect(service.execute({ action: 'type', tabId, text: 'private', documentId: 1 })).rejects.toThrow('manual')
  await service.execute({ tabId: other, action: 'click', x: 50, y: 80, documentId: 1 })
  expect(events.at(-1)?.cursor).toEqual({ x: 0.25, y: 0.8 })
  expect(JSON.stringify(events)).not.toContain('private')
  pages.get(tabId)!.change()
  await expect(service.control({ ...control, action: 'resume', revision: 2 })).rejects.toThrow('Stale')
  const resume = { ...control, action: 'resume' as const, revision: 3 }
  await expect(service.control({ ...resume, runId: 'lost' })).rejects.toThrow('Stale')
  allowed.mockReturnValueOnce(false)
  await expect(service.control(resume)).rejects.toThrow('permission')
  respond.mockRejectedValueOnce(new Error('page unavailable'))
  await expect(service.control(resume)).rejects.toThrow('page unavailable')
  await expect(service.execute({ action: 'observe', tabId })).rejects.toThrow('manual')
  await service.control(resume)
  expect(calls.at(-1)?.action.action).toBe('observe')
  expect(events.at(-1)?.state).toBe('active')
  pages.get(tabId)!.close()
  expect(released).toEqual([tabId])
  await expect(service.execute({ action: 'observe', tabId })).rejects.toThrow('unavailable')
  await service.execute({ action: 'close', tabId: other })
  expect(released).toEqual([tabId, other])
})

it('counts concurrent opens and releases an adopted page that arrives after cancellation', async () => {
  let finish!: () => void
  const dispose = mock(() => {})
  const { service, open, grant } = fixture({
    maxTabs: 1, drivers: {
      builtin: async () => {
        await new Promise<void>(resolve => { finish = resolve })
        return { tabId: 'late', dispose, closed: new AbortController().signal, run: async () => ({ documentId: 1, url }) }
      },
    },
  })
  const pending = open()
  await expect(open()).rejects.toThrow('limit')
  grant.abort()
  await expect(pending).rejects.toThrow()
  finish()
  await Bun.sleep(0)
  expect(dispose).toHaveBeenCalledWith(true)
  expect(dispose).toHaveBeenCalledTimes(1)
  await expect(service.execute({ action: 'open', url })).rejects.toThrow()
})

it('closes automation-owned guest tabs on turn end and returns manually held ones to the user', async () => {
  const closed: boolean[] = []
  let sequence = 0
  const { service, grant, open } = fixture({
    drivers: { builtin: async () => ({
      tabId: 'tab-' + ++sequence, closed: new AbortController().signal,
      run: async () => ({ documentId: 1, url }),
      dispose: close => { closed.push(!!close) },
    }) },
  })
  await open()
  const manual = await open()
  await service.control({ tabId: manual, revision: 1, action: 'takeover', runId: service.owner.runId })
  grant.abort()
  expect(closed).toEqual([true, false])
})

it('shares a live capture, cancels on last unsubscribe and fences stale replies after revocation', async () => {
  const { service, open, calls, respond, grant, released } = fixture()
  const tabId = await open()
  const first = mock(() => {})
  const second = mock(() => {})
  let finish!: () => void
  respond.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const stop = service.watch(tabId, first)
  const stopOther = service.watch(tabId, second)
  expect(calls.filter(call => call.action.action === 'screenshot')).toHaveLength(1)
  stop()
  expect(calls.at(-1)?.signal.aborted).toBe(false)
  stopOther()
  expect(calls.at(-1)?.signal.aborted).toBe(true)
  finish()
  await Bun.sleep(0)
  expect(first).not.toHaveBeenCalled()
  expect(second).not.toHaveBeenCalled()
  expect(service.replay(tabId)).toHaveLength(1)
  const next = service.watch(tabId, second)
  await Bun.sleep(0)
  expect(service.replay(tabId).at(-1)).toMatchObject({ action: 'frame', image: 'YWJj' })
  grant.abort()
  next()
  expect(released).toEqual([tabId])
  expect(() => service.replay(tabId)).toThrow()
})

it('stops failed polls and timers after an observer disconnects without an explicit unsubscribe', async () => {
  const { service, open, calls } = fixture({ frameIntervalMs: 10 })
  const tabId = await open()
  service.watch(tabId, () => { throw new Error('lost connection') })
  await Bun.sleep(50)
  expect(calls.filter(call => call.action.action === 'screenshot')).toHaveLength(1)
})

it('does not count a deliberately interrupted capture as a second navigation or a lost frame on takeover', async () => {
  const { service, open, respond } = fixture()
  const tabId = await open()
  respond.mockImplementationOnce(() => new Promise(() => {}))
  const stop = service.watch(tabId, () => {})
  await service.control({ tabId, runId: service.owner.runId, revision: 1, action: 'takeover' })
  await Bun.sleep(0)
  expect(service.replay(tabId).at(-1)).toMatchObject({ state: 'paused', action: 'takeover', revision: 2 })
  stop()
})

it('drops a live image if its permission is revoked between capture and replay', async () => {
  const { service, open, allowed } = fixture()
  const tabId = await open()
  await service.execute({ tabId, action: 'screenshot' })
  allowed.mockReturnValue(false)
  expect(() => service.replay(tabId)).toThrow('permission')
})

it('does not let a stale approval resume after another navigation while the check is pending', async () => {
  const { service, open, respond, pages } = fixture()
  const tabId = await open()
  const command = { tabId, runId: service.owner.runId }
  await service.control({ ...command, revision: 1, action: 'takeover' })
  let finish!: () => void
  respond.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const pending = service.control({ ...command, revision: 2, action: 'resume' })
  pages.get(tabId)!.change()
  finish()
  await expect(pending).rejects.toThrow()
  await expect(service.execute({ tabId, action: 'observe' })).rejects.toThrow('manual')
})

it('expires idle tabs even with an active viewer, bounds hung actions and releases a tab slot', async () => {
  const { service, open, released, respond, calls } = fixture({ maxTabs: 1, idleMs: 60, frameIntervalMs: 10, operationMs: 25 })
  const tabId = await open()
  respond.mockImplementationOnce(() => new Promise(() => {}))
  await expect(service.execute({ action: 'observe', tabId })).rejects.toThrow()
  expect(calls.at(-1)?.signal.aborted).toBe(true)
  const stop = service.watch(tabId, () => {})
  await Bun.sleep(90)
  expect(released).toEqual([tabId])
  const count = calls.length
  await Bun.sleep(30)
  expect(calls.length).toBe(count)
  stop()
  await open()
})
