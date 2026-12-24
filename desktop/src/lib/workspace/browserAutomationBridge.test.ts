import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { createBuiltinBrowserDriver, type BrowserDriverRequest } from '../../../../src/server/services/browserDriverChannel'
import { ELECTRON_EVENT_CHANNELS, ELECTRON_IPC_CHANNELS } from '../../../electron/ipc/channels'
import { WorkspaceBrowserAutomation } from '../../../electron/services/workspaceBrowserAutomation'
import { bindWorkspaceBrowserChannel } from '../../../electron/services/workspaceBrowserChannel'
import { ElectronWorkspaceBrowserService, type WorkspaceBrowserWebContentsLike } from '../../../electron/services/workspaceBrowser'
import { getBaseUrl } from '../../api/client'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { installFakeBrowserGuests } from '../../test/fakeBrowserGuests'
import { createElectronHost, type ElectronHostBridge } from '../desktopHost/electronHost'
import type { WorkspaceBrowserAutomationEvent, WorkspaceBrowserAutomationReply } from './browserGuestContract'
import { placeWorkspaceBrowserGuest } from './browserGuests'
import { subscribeWorkspaceBrowserEvents } from './browserHost'

const owner = { hostId: 'local', sessionId: 'browser-bridge', turnId: 'turn', messageId: 'msg', runId: 'run' }
const cleanups: (() => void)[] = []
afterEach(async () => {
  useWorkspaceStore.getState().clearSession(owner.sessionId)
  for (const cleanup of cleanups.splice(0)) cleanup()
  await Promise.resolve()
  vi.unstubAllGlobals()
})

function fixture() {
  // jsdom lacks the signal combiner used by the real Bun child.
  if (!AbortSignal.any) vi.stubGlobal('AbortSignal', class extends AbortSignal {
    static any(signals: AbortSignal[]) {
      const controller = new AbortController()
      for (const signal of signals) {
        if (signal.aborted) controller.abort(signal.reason)
        else signal.addEventListener('abort', () => controller.abort(signal.reason), { signal: controller.signal })
      }
      return controller.signal
    }
  })
  const bus = new EventEmitter()
  const guests = new Map<number, ReturnType<typeof newGuest>>()
  const available = vi.fn((_ready: boolean) => {})
  const server = { url: getBaseUrl() }
  const replies: WorkspaceBrowserAutomationReply[] = []
  function newGuest() {
    let url = 'about:blank'
    return Object.assign(new EventEmitter(), {
      getURL: () => url,
      loadURL: vi.fn(async (next: string) => { url = next }),
      getTitle: () => '',
      isLoading: () => false,
      setWindowOpenHandler: vi.fn(),
      close: vi.fn(),
    })
  }
  const parent = {}
  const service = new ElectronWorkspaceBrowserService({
    emit: event => { bus.emit(ELECTRON_EVENT_CHANNELS.workspaceBrowserEvent, event) }, previewScriptPath: 'unused',
    resolveGuest: id => {
      const guest = guests.get(id)
      if (!guest) throw new Error('Missing fixture guest')
      return guest as unknown as WorkspaceBrowserWebContentsLike
    },
  })
  const send = (event: WorkspaceBrowserAutomationEvent) => { bus.emit(ELECTRON_EVENT_CHANNELS.workspaceBrowserAutomation, event) }
  const automation = new WorkspaceBrowserAutomation(parent, service, () => server.url, send, available)
  const pipe = new AbortController()
  const binding = bindWorkspaceBrowserChannel({
    signal: pipe.signal,
    subscribe(listener) {
      bus.on('request', listener)
      return () => { bus.off('request', listener) }
    },
    send: message => { bus.emit('reply', message) },
  }, automation.driver, scope => scope.hostId === owner.hostId)
  available.mockImplementation(binding.setAvailable)
  const request = (message: BrowserDriverRequest) => { bus.emit('request', message) }
  const driver = createBuiltinBrowserDriver({
    signal: pipe.signal,
    subscribe(listener) {
      bus.on('reply', listener)
      return () => { bus.off('reply', listener) }
    },
    send: request,
  })
  const invoke: ElectronHostBridge['invoke'] = async <T>(channel: string, payload?: unknown) => {
    if (channel === ELECTRON_IPC_CHANNELS.workspaceBrowserCreate) {
      const { tabId, ...options } = payload as { tabId: string; storageId: string; webContentsId: number; url?: string }
      await service.create(parent, tabId, options)
      return undefined as T
    }
    if (channel === ELECTRON_IPC_CHANNELS.workspaceBrowserClose) {
      service.close((payload as { tabId: string }).tabId)
      return undefined as T
    }
    if (channel !== ELECTRON_IPC_CHANNELS.workspaceBrowserAutomationReply) throw new Error('Unexpected IPC')
    const reply = payload as WorkspaceBrowserAutomationReply
    replies.push(reply)
    if (reply.type === 'register') guests.set(reply.guest.webContentsId, newGuest())
    return automation.reply(reply) as T
  }
  vi.stubGlobal('desktopHost', createElectronHost({
    invoke,
    async subscribe(channel, handler) {
      bus.on(channel, handler)
      return () => { bus.off(channel, handler) }
    },
  }))
  const unmount = installFakeBrowserGuests()
  cleanups.push(() => pipe.abort(), unmount, () => service.closeAll())
  return { automation, available, guests, replies, server, bus, send, driver, request, pipe, unmount }
}

it('binds an early request through the preload and real guest layer, then transfers input only for its tab', async () => {
  const { automation, available, guests, replies, send, bus, driver, request, unmount } = fixture()
  const signal = new AbortController().signal
  const other = { ...owner, runId: 'other' }
  const [first, second] = await Promise.all([
    driver(owner, signal, vi.fn()),
    driver(other, signal, vi.fn()),
  ])
  expect(available).toHaveBeenCalledWith(true)
  expect(guests.size).toBe(2)
  expect(first.tabId).not.toBe(second.tabId)
  const url = 'http://127.0.0.1/'
  await first.run({ action: 'navigate', url }, signal)
  await second.run({ action: 'navigate', url }, signal)
  for (const guest of guests.values()) expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith(url)
  const slots = Array.from(document.querySelectorAll<HTMLElement>('[data-workspace-browser-slot]'))
  const slot = (tabId: string) => slots.find(element => element.dataset.workspaceBrowserSlot === tabId)!
  expect(slot(second.tabId).style.visibility).toBe('hidden')
  expect(parseFloat(slot(second.tabId).style.width)).toBeGreaterThan(0)
  expect(parseFloat(slot(second.tabId).style.height)).toBeGreaterThan(0)
  const stage = document.createElement('div')
  stage.dataset.testid = 'workspace-browser-placeholder'
  document.body.appendChild(stage)
  cleanups.push(placeWorkspaceBrowserGuest(first.tabId, stage, true), () => stage.remove())
  expect(slot(first.tabId).style.pointerEvents).toBe('none')
  expect(slot(first.tabId).style.width).toBe('800px')
  expect(slot(first.tabId).style.height).toBe('600px')
  const store = useWorkspaceStore.getState()
  store.setLayout(owner.sessionId, 'hidden')
  request({ type: 'control', action: 'takeover', owner, tabId: first.tabId, sequence: 2 })
  expect(slot(first.tabId).inert).toBe(false)
  expect(slot(first.tabId).style.pointerEvents).toBe('auto')
  expect(slot(second.tabId).inert).toBe(true)
  expect(store.getSession(owner.sessionId).layout).toBe('split')
  expect(store.getActiveTab(owner.sessionId, 'side')).toMatchObject({ browserTabId: first.tabId })
  const registered = replies.find(reply => reply.type === 'register' && reply.guest.tabId === first.tabId)
  if (registered?.type !== 'register') throw new Error('Missing registration')
  send({ type: 'control', registration: { ...registered.guest, owner: { ...owner, runId: 'old' } }, action: 'resume' })
  expect(slot(first.tabId).inert).toBe(false)
  request({ type: 'control', action: 'resume', owner, tabId: first.tabId, sequence: 1 })
  expect(slot(first.tabId).inert).toBe(false)
  request({ type: 'control', action: 'resume', owner, tabId: first.tabId, sequence: 3 })
  expect(slot(first.tabId).style.pointerEvents).toBe('none')
  const hidden = document.createElement('div')
  document.body.appendChild(hidden)
  cleanups.push(placeWorkspaceBrowserGuest(first.tabId, hidden, false), () => hidden.remove())
  expect(slot(first.tabId).style.width).toBe('800px')
  expect(slot(first.tabId).style.height).toBe('600px')
  expect(automation.reply(registered)).toBe(false)
  first.dispose(true)
  expect(slot(first.tabId).isConnected).toBe(false)
  request({ type: 'control', action: 'takeover', owner: other, tabId: second.tabId, sequence: 2 })
  second.dispose(false)
  expect(slot(second.tabId).isConnected).toBe(true)
  expect(slot(second.tabId).inert).toBe(false)
  unmount()
  await Promise.resolve()
  expect(available).toHaveBeenLastCalledWith(false)
  expect(bus.listenerCount(ELECTRON_EVENT_CHANNELS.workspaceBrowserAutomation)).toBe(0)
})

it('restores the current address after a background navigation without replaying the load', async () => {
  const { driver, guests } = fixture()
  const signal = new AbortController().signal
  const page = await driver(owner, signal, vi.fn())
  const url = 'http://127.0.0.1/background'
  await page.run({ action: 'navigate', url }, signal)
  const receive = vi.fn()
  cleanups.push(await subscribeWorkspaceBrowserEvents(receive))
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({ type: 'state', tabId: page.tabId, url }))
  for (const guest of guests.values()) expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith(url)
  page.dispose(true)
})

it('keeps a watched background guest composited and inert and accepts manual navigation only for the held tab', async () => {
  const { driver, request, guests } = fixture()
  const signal = new AbortController().signal
  const page = await driver(owner, signal, vi.fn())
  const slot = document.querySelector<HTMLElement>('[data-workspace-browser-slot]')!
  const url = 'http://127.0.0.1/'
  const { documentId } = await page.run({ action: 'navigate', url }, signal)
  page.setViewing?.(true)
  expect(slot.style.visibility).toBe('visible')
  expect(slot.style.opacity).toBe('0')
  expect(slot.style.pointerEvents).toBe('none')
  expect(slot.style.zIndex).toBe('-1')
  expect(slot.inert).toBe(true)
  const command = { action: 'manual', documentId, width: 1280, height: 720, input: { kind: 'navigate', url: url + 'next' } } as const
  await expect(page.run(command, signal)).rejects.toThrow()
  request({ type: 'control', action: 'takeover', owner, tabId: page.tabId, sequence: 2 })
  expect(slot.inert).toBe(true)
  await expect(page.run({ action: 'type', text: 'agent', documentId }, signal)).rejects.toThrow()
  await expect(page.run({ ...command, documentId: documentId + 1 }, signal)).rejects.toThrow()
  await page.run(command, signal)
  for (const guest of guests.values()) expect(guest.loadURL.mock.calls).toEqual([[url], [url + 'next']])
  page.setViewing?.(false)
  expect(slot.style.visibility).toBe('hidden')
  expect(slot.style.opacity).toBe('')
  page.dispose(false)
  expect(slot.inert).toBe(false)
})

it('releases automatic guests and leaves a taken-over tab interactive on pipe loss', async () => {
  const { driver, pipe, request, bus } = fixture()
  const signal = new AbortController().signal
  const manual = await driver(owner, signal, vi.fn())
  const automatic = await driver(owner, signal, vi.fn())
  request({ type: 'control', action: 'takeover', owner, tabId: manual.tabId, sequence: 2 })
  pipe.abort()
  expect(manual.closed.aborted).toBe(true)
  expect(automatic.closed.aborted).toBe(true)
  expect(useWorkspaceStore.getState().getSession(owner.sessionId).tabs).toMatchObject([{ browserTabId: manual.tabId }])
  expect(document.querySelector<HTMLElement>('[data-workspace-browser-slot]')?.inert).toBe(false)
  expect(bus.listenerCount('request')).toBe(0)
  expect(bus.listenerCount('reply')).toBe(0)
})

it('rejects allocations for a different server without creating a guest or a workspace tab', async () => {
  const { automation, guests, server } = fixture()
  server.url = 'http://127.0.0.1:9991'
  await expect(automation.driver(owner, new AbortController().signal, vi.fn())).rejects.toThrow('cancelled')
  expect(guests.size).toBe(0)
  expect(useWorkspaceStore.getState().getSession(owner.sessionId).tabs).toEqual([])
})
