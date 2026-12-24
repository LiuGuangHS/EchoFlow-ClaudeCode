import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeBrowserGuests } from '../../test/fakeBrowserGuests'
import { endConnection } from '../../api/connectionLifetime'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { closeWorkspaceBrowserAutomation, openWorkspaceBrowserAutomation } from './browserAutomation'

const create = vi.hoisted(() => vi.fn(async () => ({ ok: true })))
vi.mock('./browserHost', async importOriginal => ({
  ...await importOriginal<typeof import('./browserHost')>(),
  isWorkspaceBrowserAvailable: () => true,
  workspaceBrowserHost: { create },
}))

let cleanup: () => void
const owner = { hostId: 'local', sessionId: 'session', turnId: 'turn', messageId: 'message', runId: 'run' }
beforeEach(() => {
  create.mockClear()
  cleanup = installFakeBrowserGuests()
})
afterEach(() => {
  useWorkspaceStore.getState().clearSession('session')
  useWorkspaceStore.getState().clearSession('other')
  cleanup()
})

it('allocates fresh workspace tabs with message origins and closes only the current registered owner', async () => {
  const signal = new AbortController().signal
  const [a, b] = await Promise.all([
    openWorkspaceBrowserAutomation(owner, signal, () => true),
    openWorkspaceBrowserAutomation({ ...owner, sessionId: 'other' }, signal, () => true),
  ])
  expect(a.tabId).not.toBe(b.tabId)
  expect(a.webContentsId).not.toBe(b.webContentsId)
  expect(create).toHaveBeenCalledWith(a.tabId, { storageId: a.storageId, webContentsId: a.webContentsId })
  expect(useWorkspaceStore.getState().getSession('session').origin).toEqual({
    sourceTurnKey: 'turn', sourceElementId: 'message',
  })
  closeWorkspaceBrowserAutomation({ ...a, webContentsId: b.webContentsId })
  closeWorkspaceBrowserAutomation({ ...b, owner })
  expect(document.querySelectorAll('webview')).toHaveLength(2)
  closeWorkspaceBrowserAutomation(a)
  expect(document.querySelectorAll('webview')).toHaveLength(1)
  expect(useWorkspaceStore.getState().findBrowserTabOwner(b.tabId)?.sessionId).toBe('other')
})

it('releases registration and the new tab on cancellation or a change of host', async () => {
  const controller = new AbortController()
  const pending = openWorkspaceBrowserAutomation(owner, controller.signal, () => true)
  controller.abort()
  await expect(pending).rejects.toThrow()
  let active = true
  create.mockImplementationOnce(async () => {
    active = false
    return { ok: true }
  })
  await expect(openWorkspaceBrowserAutomation(owner, new AbortController().signal, () => active)).rejects.toThrow('owner')
  expect(useWorkspaceStore.getState().getSession('session').tabs).toEqual([])
  expect(document.querySelectorAll('webview')).toHaveLength(0)
})

it('ignores a late close for the same tab and session from another host, run, turn or message', async () => {
  const page = await openWorkspaceBrowserAutomation(owner, new AbortController().signal, () => true)
  for (const other of [{ hostId: 'foreign' }, { runId: 'old' }, { messageId: 'old' }, { turnId: 'old' }]) {
    closeWorkspaceBrowserAutomation({ ...page, owner: { ...owner, ...other } })
    expect(document.querySelectorAll('webview')).toHaveLength(1)
  }
  closeWorkspaceBrowserAutomation(page)
  expect(document.querySelectorAll('webview')).toHaveLength(0)
})

it('rejects an old registration after reconnecting to the same endpoint', async () => {
  create.mockImplementationOnce(async () => {
    endConnection()
    return { ok: true }
  })
  await expect(openWorkspaceBrowserAutomation(owner, new AbortController().signal, () => true)).rejects.toThrow()
  expect(useWorkspaceStore.getState().getSession(owner.sessionId).tabs).toEqual([])
  expect(document.querySelectorAll('webview')).toHaveLength(0)
})
