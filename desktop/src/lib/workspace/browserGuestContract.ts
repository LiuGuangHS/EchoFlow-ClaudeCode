import type { BrowserOwner } from '../../../../src/server/services/browserPage'
import { LEGACY_SESSION_PARTITIONS } from '../../../../src/shared/brandCompatibility'
export const INTERMEDIATE_WORKSPACE_BROWSER_PARTITION = LEGACY_SESSION_PARTITIONS.workspaceBrowserIntermediate

export type WorkspaceBrowserGuestIdentity = {
  tabId: string
  storageId: string
  webContentsId: number
}

export type WorkspaceBrowserRegistration = WorkspaceBrowserGuestIdentity & { owner: BrowserOwner }

export function sameWorkspaceBrowserOwner(actual: BrowserOwner, expected: BrowserOwner): boolean {
  return actual.hostId === expected.hostId && actual.sessionId === expected.sessionId &&
    actual.turnId === expected.turnId && actual.messageId === expected.messageId && actual.runId === expected.runId
}

export type WorkspaceBrowserControl = 'takeover' | 'resume' | 'close' | 'watch' | 'unwatch'

/** Only main initiates an allocation. URLs and browser commands stay on the private sidecar pipe. */
export type WorkspaceBrowserAutomationEvent =
  | { type: 'open'; requestId: string; owner: BrowserOwner; serverUrl: string }
  | { type: 'cancel'; requestId: string }
  | { type: 'control'; registration: WorkspaceBrowserRegistration; action: WorkspaceBrowserControl }
  | { type: 'close'; registration: WorkspaceBrowserRegistration }

export type WorkspaceBrowserAutomationReply =
  | { type: 'ready' }
  | { type: 'detached' }
  | { type: 'register'; requestId: string; guest: WorkspaceBrowserGuestIdentity }
  | { type: 'complete'; requestId: string; ok: boolean }

/**
 * Shared between the renderer, which creates each page's `<webview>`, and the
 * Electron host, which only adopts guests that match this contract.
 */

/**
 * One persistent partition for every workspace browser page of this user.
 *
 * Codex does the same with `persist:codex-browser-app`: a login performed in
 * one tab has to be there in the next one. The per-tab `storageId` is a *page
 * restore identity* — which page to reopen after a restart — and must never be
 * turned into a partition name, or every tab would get its own cookie jar.
 */
export const WORKSPACE_BROWSER_PARTITION = 'persist:agentmates-browser-app'
export const LEGACY_WORKSPACE_BROWSER_PARTITION = LEGACY_SESSION_PARTITIONS.workspaceBrowser

/**
 * A `<webview>` creates no guest until it has a `src`. The renderer always
 * starts from this document and the host performs every real navigation, so a
 * renderer never chooses what a page loads by writing an attribute.
 */
export const WORKSPACE_BROWSER_INITIAL_SRC = 'about:blank'
