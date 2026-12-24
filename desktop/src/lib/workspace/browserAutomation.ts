import type { BrowserOwner } from '../../../../src/server/services/browserPage'
import { getBaseUrl } from '../../api/client'
import { connectionSignal } from '../../api/connectionLifetime'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import type { DesktopHost } from '../desktopHost/types'
import type { WorkspaceBrowserAutomationEvent, WorkspaceBrowserGuestIdentity, WorkspaceBrowserRegistration } from './browserGuestContract'
import { ensureWorkspaceBrowserGuest, ownsWorkspaceBrowserGuest, registeredBrowserGuestId, setWorkspaceBrowserGuestControl } from './browserGuests'
import { isWorkspaceBrowserAvailable, workspaceBrowserHost } from './browserHost'
import { workspaceOpen } from './openTarget'

/** Called by the dedicated host request, never from a guest's preview-message channel. */
export async function openWorkspaceBrowserAutomation(
  owner: BrowserOwner,
  signal: AbortSignal,
  isCurrent: (owner: BrowserOwner) => boolean,
  register: (guest: WorkspaceBrowserGuestIdentity) => Promise<boolean> = async ({ tabId, ...options }) =>
    (await workspaceBrowserHost.create(tabId, options)).ok,
): Promise<WorkspaceBrowserRegistration> {
  signal.throwIfAborted()
  const connection = connectionSignal()
  if (!isCurrent(owner) || !isWorkspaceBrowserAvailable()) throw new Error('Workspace browser unavailable')
  const { sessionId, turnId, messageId } = owner
  const workspaceId = workspaceOpen.browser(sessionId, undefined, {
    origin: { sourceTurnKey: turnId, sourceElementId: messageId },
  })
  const tab = workspaceId && useWorkspaceStore.getState().getTab(sessionId, workspaceId)
  if (!tab || tab.kind !== 'browser') throw new Error('Workspace browser tab unavailable')
  const { browserTabId: tabId, storageId } = tab
  const owned = () => {
    const current = useWorkspaceStore.getState().getTab(sessionId, tab.id)
    return current?.kind === 'browser' && current.browserTabId === tabId && current.storageId === storageId
  }
  const cancel = () => {
    if (owned()) useWorkspaceStore.getState().closeTab(sessionId, tab.id)
  }
  signal.addEventListener('abort', cancel)
  connection.addEventListener('abort', cancel)
  try {
    await ensureWorkspaceBrowserGuest(tabId, async webContentsId => {
      connection.throwIfAborted()
      if (!isCurrent(owner) || !owned()) throw new Error('Browser tab lost its owner')
      if (!await register({ tabId, storageId, webContentsId })) throw new Error('Workspace browser unavailable')
    })
    signal.throwIfAborted()
    connection.throwIfAborted()
    const webContentsId = registeredBrowserGuestId(tabId)
    if (!webContentsId || !isCurrent(owner) || !owned()) throw new Error('Browser tab lost its owner')
    const registration = { owner, tabId, storageId, webContentsId }
    if (!setWorkspaceBrowserGuestControl(registration, 'open')) throw new Error('Browser owner changed')
    return registration
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    connection.removeEventListener('abort', cancel)
  }
}

function workspaceTab(registration: WorkspaceBrowserRegistration) {
  if (!ownsWorkspaceBrowserGuest(registration)) return
  const { owner, tabId, storageId } = registration
  const store = useWorkspaceStore.getState()
  const match = store.findBrowserTabOwner(tabId)
  if (match?.sessionId !== owner.sessionId) return
  const tab = store.getTab(owner.sessionId, match.tabId)
  if (tab?.kind === 'browser' && tab.storageId === storageId) return match
}

export function closeWorkspaceBrowserAutomation(registration: WorkspaceBrowserRegistration) {
  const match = workspaceTab(registration)
  if (match) useWorkspaceStore.getState().closeTab(match.sessionId, match.tabId)
}

/** One listener for the guest layer, independent of which chat or workspace tab is visible. */
export async function listenForWorkspaceBrowserAutomation(browser: DesktopHost['browser'], signal: AbortSignal) {
  const { onAutomation, replyAutomation } = browser
  if (!onAutomation || !replyAutomation || signal.aborted) return
  const pending = new Map<string, AbortController>()
  const open = async ({ owner, requestId, serverUrl }: Extract<WorkspaceBrowserAutomationEvent, { type: 'open' }>) => {
    if (pending.has(requestId)) return
    const controller = new AbortController()
    const connection = connectionSignal()
    pending.set(requestId, controller)
    const current = () => !connection.aborted && !controller.signal.aborted && !signal.aborted && getBaseUrl() === serverUrl
    let registration: WorkspaceBrowserRegistration | undefined
    const cancel = () => { if (registration) closeWorkspaceBrowserAutomation(registration) }
    controller.signal.addEventListener('abort', cancel, { once: true })
    try {
      registration = await openWorkspaceBrowserAutomation(owner, controller.signal, current,
        guest => replyAutomation({ type: 'register', requestId, guest }))
      if (!current()) throw new Error('Browser owner changed')
      const accepted = await replyAutomation({ type: 'complete', requestId, ok: true })
      if (!accepted || !current()) cancel()
    } catch {
      cancel()
      if (!controller.signal.aborted) await replyAutomation({ type: 'complete', requestId, ok: false }).catch(() => {})
    } finally {
      controller.signal.removeEventListener('abort', cancel)
      pending.delete(requestId)
    }
  }
  const stop = await onAutomation(event => {
    if (signal.aborted) return
    if (event.type === 'open') return void open(event)
    if (event.type === 'cancel') return pending.get(event.requestId)?.abort()
    if (event.type === 'close') return closeWorkspaceBrowserAutomation(event.registration)
    const match = workspaceTab(event.registration)
    if (!match || !setWorkspaceBrowserGuestControl(event.registration, event.action)) return
    if (event.action === 'takeover') {
      const store = useWorkspaceStore.getState()
      if (store.getSession(match.sessionId).layout === 'hidden') store.setLayout(match.sessionId, 'split')
      store.activateTab(match.sessionId, match.tabId)
    }
  })
  if (signal.aborted) return stop()
  signal.addEventListener('abort', () => {
    stop()
    for (const controller of pending.values()) controller.abort()
    void replyAutomation({ type: 'detached' }).catch(() => {})
  }, { once: true })
  await replyAutomation({ type: 'ready' })
}
