import './storageBootstrap'
import { getEchoFlowInternalDir } from '../../src/utils/echoFlowConfigRoot'
import { desktopRelaunchArgs } from './storageBootstrap'
import { PublicAccessManager, readPublicAccessControlResponse } from './services/publicAccess'
import { RemoteHostManager } from './services/remoteHostManager'
import { RemoteHostProfiles } from './services/remoteHostProfiles'
import { openRemoteWorkspace } from './services/remoteWorkspaceView'
import type { RemoteHostRequest } from '../src/lib/desktopHost/remoteHosts'
import {
  EchoFlowLoginSession,
  ECHOFLOW_LOGIN_PROFILES,
  loginBootstrapVerdict,
  readDedicatedCredential,
  readPageIdentity,
  siteCookieHeader,
  type EchoFlowLoginCredential,
  type EchoFlowLoginEndpoint,
  type EchoFlowLoginVerification,
  type EchoFlowLoginWindow,
  type SiteCookie,
} from './services/echoFlowLogin'
import { EchoFlowLoginViewHost } from './services/echoFlowLoginView'
import { openEchoFlowSiHubLogin } from './services/echoFlowSiHubLogin'
import { resolveSiteIdentity, type EchoFlowLoginIdentity } from './services/echoFlowSiteIdentity'
import { readStoredDedicatedCredential } from './services/echoFlowDedicatedRestore'
import { readSiteRestoreIdentity, readStoredSiteCredential } from './services/echoFlowSiteRestore'
import { startSiteNetworkBridge, SITE_NETWORK_FORWARD_TIMEOUT_MS, type SiteNetworkBridge } from './services/siteNetworkBridge'
import { configureP2PSessionPermissions, P2P_PARTITION, p2pEndpointUrl, p2pHostWanted, P2PTerminator } from './services/p2pTerminator'
import type { AntigravityRequest, DesktopLaunchAtLogin, DesktopPublicAccessConfiguration, DesktopPublicAccessStatus } from '../src/lib/desktopHost/types'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, powerSaveBlocker, safeStorage, screen, session, systemPreferences, WebContentsView, webContents } from 'electron'
import { autoUpdater } from 'electron-updater'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { ELECTRON_EVENT_CHANNELS, ELECTRON_INTERNAL_CHANNELS, ELECTRON_IPC_CHANNELS, type ElectronIpcChannel } from './ipc/channels'
import {
  isElectronIpcChannel,
  isElectronIpcChannelAllowedForPetWindow,
  validateElectronIpcPayload,
} from './ipc/capabilities'
import { ElectronServerRuntime } from './services/serverRuntime'
import {
  claudeCodeRuntimeConfigPath,
  claudeCodeRuntimeStatus,
  getClaudeCodeRuntimeConfig,
  setClaudeCodeRuntimeConfig,
  type ClaudeCodeRuntimeConfig,
} from './services/claudeCodeRuntime'
import { DeepSeekHarnessRuntime } from './services/deepseekHarnessRuntime'
import { AntigravityCli } from './services/antigravityCli'
import { installAntigravityRuntime, publishAntigravityRuntime } from './services/antigravityRuntimeChannel'
import { discoverRuntimes, probeRuntimePath } from './services/runtimeDiscovery'
import { DataMigration } from './services/dataMigration'
import { desktopMoveRelaunchArgs } from './services/desktopStorageMove'
import { desktopStorageAdoptionRelaunchArgs, imAdoptionDialogText, openAiOauthDialogText, whatsAppAdoptionDialogText } from './services/desktopStorageAdoption'
import { formatBytes } from '../src/lib/formatBytes'
import { clearDesktopStorageInjections, restoreDesktopLaunchEnvironment } from './services/desktopStorageProvenance'
import { areStorageWritesFrozen, setStorageWritesFrozen } from './services/storageMaintenance'
import { resolveRelocatedAttachmentPath } from '../../src/utils/storageRelocations'
import { appendHostDiagnostic, electronHostDiagnosticsFile, installRemoteImHost, installWorkspaceBrowserSidecar, killOrphanSidecars, sanitizeHostDiagnostic } from './services/sidecarManager'
import { openDialog, saveDialog } from './services/dialogs'
import { openExternalUrl, openSystemPath, openSystemSettingsUrl, showItemInFolder } from './services/shell'
import {
  notificationPermissionState,
  requestNotificationPermission,
  sendDesktopNotification,
} from './services/notifications'
import { createNativeMenuNavigation, installApplicationMenu, installRendererContextMenu } from './services/menu'
import { saveWorkspaceBrowserPdf } from './services/workspaceBrowserPdf'
import { workspaceBrowserMenuPosition } from './services/workspaceBrowserMenu'
import { WorkspaceBrowserAutomation } from './services/workspaceBrowserAutomation'
import { bindWorkspaceBrowserChannel } from './services/workspaceBrowserChannel'
import type { WorkspaceBrowserAutomationReply } from '../src/lib/workspace/browserGuestContract'
import type { WorkspaceBrowserMenuOptions } from '../src/lib/desktopHost/types'
import { DeepLinkHandler, extractDeepLinkFromArgs } from './services/deepLinkHandler'
import { acquireSingleInstanceLock } from './services/singleInstance'
import { installTray, shouldInstallTray, type TrayController } from './services/tray'
import { DesktopNsisUpdater, ElectronUpdaterService, updaterSessionProxyConfig } from './services/updater'
import { wrapDifferentialHttpExecutor } from './services/differentialHttpExecutor'
import { resolveDifferentialDownloadRequest, resolveDownloadFeedUrls, resolveUpdateFeedConfig } from './services/updateFeed'
import { createUpdateSmokeUpdaterFromEnv } from './services/updateSmoke'
import { ElectronTerminalService, type TerminalSpawnInput } from './services/terminal'
import { ElectronPreviewService, type PreviewBounds } from './services/preview'
import {
  ElectronWorkspaceBrowserService,
  type WorkspaceBrowserCaptureKind,
  type WorkspaceBrowserCreateOptions,
  type WorkspaceBrowserFindOptions,
  type WorkspaceBrowserWebContentsLike,
} from './services/workspaceBrowser'
import {
  installWorkspaceBrowserGuestPolicy,
  resolveWorkspaceBrowserGuest,
  resolveWorkspaceBrowserPartition,
} from './services/workspaceBrowserGuest'
import {
  configureLocalServerRequestAuth,
  configurePreviewSessionPermissions,
  createPreviewSessionPartition,
  isAllowlistedMainRendererMediaRequest,
  type PreviewLocalAccess,
} from './services/previewSession'
import {
  getAppMode,
  setAppMode,
} from './services/appMode'
import { installMacOsChromiumKeychainPromptGuard } from './services/keychain'
import { installStdioWriteFailureGuards } from './services/stdioGuards'
import { applyWindowsAppUserModelId, applyWindowsTaskbarIdentity, resolveWindowsWindowIcon } from './services/appIdentity'
import { installMainWindowNavigationGuards, installPreviewNavigationGuards, isHttpUrl } from './services/navigationGuards'
import { installPreviewCleanupOnRendererNavigation } from './services/previewLifecycle'
import { logNotificationSmokeRendererAck, scheduleNotificationSmoke } from './services/notificationSmoke'
import { normalizeZoomFactor } from './services/zoom'
import {
  applyAppliedAppearance,
  isAppliedAppearance,
  readAppearanceState,
  startupWindowBackground,
  type AppliedAppearance,
} from './services/nativeAppearance'
import { createRendererUrlMatcher, installMicrophonePermissions } from './services/microphonePermissions'
import { resolveRendererEntry } from './services/rendererEntry'
import { installRendererLifecycle, showRendererRecoveryFailure } from './services/rendererLifecycle'
import type { IdlePowerSettings } from '../src/lib/idlePower'
import { IdlePowerService, readIdlePowerActivity } from './services/idlePower'
import { createIdlePowerHost, installIdlePowerLifecycle } from './services/idlePowerHost'
import { installPreventSleepLifecycle, PreventSleepService, readPreventSleepActivity } from './services/preventSleep'
import { writeWindowSmokeSnapshot } from './services/windowSmoke'
import { loadAndRevealMainWindow } from './services/windowStartup'
import { createLaunchAtLogin, withoutLoginSwitch } from './services/launchAtLogin'
import { setNotificationBadge } from './services/notificationBadge'
import {
  PetWindowController,
  readPetWindowPosition,
  writePetWindowPosition,
  type PetWindowDragPayload,
} from './services/petWindow'
import {
  readLocalePreference,
  writeLocalePreference,
} from './services/localePreference'
import { resolveSupportedLocale, type Locale } from '../src/i18n/locale'
import {
  createCustomPetCatalogLoader,
  createCustomPetFromAtlas,
  createCustomPetFromAtlasBytes,
  createCustomPetFromImage,
  ensureCustomPetsRoot,
  getPetPackageErrorCode,
  loadCustomPets,
  readCustomPetSourceImage,
} from './services/pets'
import {
  installFullScreenKey,
  installWindowLifecycle,
  readWindowState,
  installWindowsDragRefresh,
  restoreWindowMaximized,
  saveWindowState,
  showMainWindow,
  windowChromeOptionsForPlatform,
  windowOptionsFromState,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
} from './services/windows'

// storageBootstrap completes the cold storage barrier before these imports execute.

let mainWindow: BrowserWindow | null = null
const launchAtLogin = createLaunchAtLogin(app)
let mainWindowRequested = false
function requestMainWindow() {
  mainWindowRequested = true
  showMainWindow(mainWindow, app)
}
let serverRuntime: ElectronServerRuntime | null = null
let dataMigration: DataMigration | null = null
const hostOperations = new Set<Promise<unknown>>()
let echoFlowLoginSession: EchoFlowLoginSession | null = null
let siteNetworkBridge: SiteNetworkBridge | null = null
let deepSeekHarnessRuntime: DeepSeekHarnessRuntime | null = null
const antigravityCli = new AntigravityCli({
  appVersion: app.getVersion(),
  onIdentityChange: publishAntigravityRuntime,
  openExternal: openExternalUrl,
  fetchManifest: (url, signal) => session.defaultSession.fetch(url, { signal, credentials: 'omit', redirect: 'error' }),
})
let deepSeekHarnessWindow: BrowserWindow | null = null
let publicAccessManager: PublicAccessManager | null = null
let remoteHosts: RemoteHostManager | undefined
/** The WebRTC endpoint phones upgrade to; runs only while remote access is wanted (see p2pHostWanted). */
let p2pTerminator: P2PTerminator | null = null
let p2pSessionConfigured = false
let updaterService: ElectronUpdaterService | null = null
let terminalService: ElectronTerminalService | null = null
let previewService: ElectronPreviewService | null = null
let workspaceBrowserService: ElectronWorkspaceBrowserService | null = null
let workspaceBrowserAutomation: WorkspaceBrowserAutomation | undefined
let reportBrowserAvailability: ((ready: boolean) => void) | undefined
let boundWorkspaceBrowserSession: Electron.Session | undefined
let petWindowController: PetWindowController | null = null
const traceWindows = new Map<string, BrowserWindow>()
let isQuitting = false
let quitCleanupStarted = false
let quitCleanupFinished = false
let trayController: TrayController | null = null
let trayServiceStatus: 'ready' | 'unavailable' = 'unavailable'
function updateTrayServiceStatus(serviceStatus: typeof trayServiceStatus) {
  trayServiceStatus = serviceStatus
  trayController?.update({ serviceStatus })
}
const nativeMenuNavigation = createNativeMenuNavigation(
  requestMainWindow,
  () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(ELECTRON_EVENT_CHANNELS.nativeMenuNavigate)
    }
  },
)
let echoflowsihubAttempt: { id: string; check: () => void } | undefined
const deepLinkHandler = new DeepLinkHandler(
  () => mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.deepLink),
  () => echoflowsihubAttempt?.check(),
)
let idlePowerRendererGeneration = 0
let idlePowerService: IdlePowerService | null = null
let idlePowerInitialization: Promise<IdlePowerService> | null = null
async function getIdlePowerService(): Promise<IdlePowerService> {
  const rendererGeneration = idlePowerRendererGeneration
  idlePowerInitialization ??= createIdlePowerHost({
    app, blocker: powerSaveBlocker, monitor: powerMonitor, screen, NotificationClass: Notification,
    locale: () => readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages()),
    readActivity: signal => {
      if (isQuitting || dataMigration?.running || areStorageWritesFrozen()) throw new Error('Desktop is unavailable')
      return readIdlePowerActivity(resolveMainRendererServerAccess(), signal)
    },
    onChange: state => {
      const window = mainWindow
      if (isQuitting || !window || window.isDestroyed()) return
      const contents = window.webContents
      // WebContents is destroyed before its owning window during shutdown.
      // stop() still emits so live renderers can clear a cancelled countdown.
      if (!contents.isDestroyed()) contents.send(ELECTRON_EVENT_CHANNELS.powerIdleActionState, state)
    },
  }).then(service => { idlePowerService = service; return service }).catch(error => { idlePowerInitialization = null; throw error })
  const service = await idlePowerInitialization
  if (isQuitting) { service.dispose(); throw new Error('Application is quitting') }
  if (rendererGeneration !== idlePowerRendererGeneration) { service.stop(); throw new Error('Desktop window changed') }
  service.start()
  return service
}
const preventSleepService = new PreventSleepService({
  blocker: powerSaveBlocker,
  readActivity: signal => readPreventSleepActivity(resolveMainRendererServerAccess(), signal),
  onError: () => console.warn('[desktop] failed to refresh prevent-sleep activity'),
  beforeIdleRelease: () => idlePowerService?.prepareIdleHandoff(),
})

// Must run before anything logs: a Finder/Dock launch inherits unreadable
// stdio, and an unguarded write failure there surfaces as a crash dialog.
installStdioWriteFailureGuards()
installMacOsChromiumKeychainPromptGuard(app)

function appRoot() {
  return app.isPackaged ? app.getAppPath() : process.cwd()
}

function unpackedRoot() {
  const root = appRoot()
  return app.isPackaged ? root.replace(/\.asar$/, '.asar.unpacked') : root
}

function preloadPath() {
  return path.join(appRoot(), 'electron-dist', 'preload.cjs')
}

function previewPreloadPath() {
  return path.join(appRoot(), 'electron-dist', 'preview-preload.cjs')
}

function petPreloadPath() {
  return path.join(appRoot(), 'electron-dist', 'pet-preload.cjs')
}

function previewAgentPath() {
  return path.join(appRoot(), 'src-tauri', 'resources', 'preview-agent.js')
}

function rendererEntry() {
  return resolveRendererEntry({
    isPackaged: app.isPackaged,
    appRoot: appRoot(),
    env: process.env,
  })
}

/**
 * Last appearance the renderer reported, kept in memory so the OS-flip watcher
 * does not have to re-read the cache file (and race with its own write).
 * Seeded from disk on first use because the renderer has not reported yet.
 */
let lastAppliedAppearance: AppliedAppearance | null = null

function currentAppearance(): AppliedAppearance | null {
  if (!lastAppliedAppearance) lastAppliedAppearance = readAppearanceState(app)
  return lastAppliedAppearance
}

/**
 * The renderer keeps its theme in localStorage, which the main process cannot
 * read, so the last applied appearance is replayed from cache to pick the
 * pre-paint window background. First launch falls back to the OS setting.
 *
 * `shouldUseDarkColors` is the true OS setting here because `themeSource` is
 * never pinned — see services/nativeAppearance.ts.
 */
function resolveStartupWindowBackground(): string {
  return startupWindowBackground(currentAppearance(), nativeTheme.shouldUseDarkColors)
}

/**
 * While the user follows the OS, repaint window backgrounds the moment the OS
 * flips instead of waiting for the renderer to notice and report back — that
 * round-trip is visible as a flash of the old color when resizing.
 */
function installSystemAppearanceWatch() {
  nativeTheme.on('updated', () => {
    const current = currentAppearance()
    if (current && !current.followSystem) return
    const background = startupWindowBackground(current, nativeTheme.shouldUseDarkColors)
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(background)
  })
}

async function loadRendererEntry(
  window: BrowserWindow,
  query?: Record<string, string>,
) {
  const entry = rendererEntry()
  if (/^https?:\/\//.test(entry)) {
    const url = new URL(entry)
    for (const [key, value] of Object.entries(query ?? {})) {
      url.searchParams.set(key, value)
    }
    await window.loadURL(url.toString())
  } else {
    await window.loadFile(entry, query ? { query } : undefined)
  }
}

async function openTraceWindow(sessionId: string) {
  const existing = traceWindows.get(sessionId)
  if (existing && !existing.isDestroyed()) {
    showMainWindow(existing, app)
    return
  }

  const traceWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 860,
    minHeight: 560,
    title: 'Trace',
    autoHideMenuBar: true,
    show: false,
    backgroundColor: resolveStartupWindowBackground(),
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  traceWindows.set(sessionId, traceWindow)
  traceWindow.on('closed', () => {
    traceWindows.delete(sessionId)
  })
  installMainWindowNavigationGuards(traceWindow.webContents, {
    openExternal: openExternalUrl,
    rendererEntry: rendererEntry(),
  })
  await installRendererContextMenu(traceWindow, () => readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages()))
  await loadRendererEntry(traceWindow, {
    traceWindow: '1',
    traceSessionId: sessionId,
  })
  showMainWindow(traceWindow, app)
}

/**
 * The local server verifies site credentials through a request signed with this
 * token. It reads the token from its own environment, so we keep it — and the
 * other site-bridge values below — in an explicit sidecar environment object
 * instead of the main process `process.env`: terminals and other child
 * processes must not inherit these credentials.
 */
const serverSidecarEnv: NodeJS.ProcessEnv = {}
// Drop any legacy local OAuth secret before spawning sidecars or terminals.
delete process.env.ECHOFLOWSIHUB_OAUTH_CLIENT_SECRET
const echoFlowSiteBridgeToken = randomBytes(32).toString('base64url')
serverSidecarEnv.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = echoFlowSiteBridgeToken

async function readEchoFlowSiteCookies(endpoint: EchoFlowLoginEndpoint): Promise<SiteCookie[]> {
  const profile = ECHOFLOW_LOGIN_PROFILES[endpoint]
  return await session.fromPartition(profile.partition).cookies.get({ url: profile.origin })
}

async function clearEchoFlowSiteCookies(endpoint: EchoFlowLoginEndpoint = 'main'): Promise<void> {
  const profile = ECHOFLOW_LOGIN_PROFILES[endpoint]
  const cookies = session.fromPartition(profile.partition).cookies
  const existing = await cookies.get({ url: profile.origin })
  await Promise.all(existing.map(cookie => cookies.remove(
    `${profile.origin}${cookie.path && cookie.path.startsWith('/') ? cookie.path : `/${cookie.path || ''}`}`,
    cookie.name,
  )))
}

async function clearEchoFlowSiteStorage(endpoint: EchoFlowLoginEndpoint = 'main'): Promise<void> {
  // The dedicated gateway keeps its JWT in localStorage, and Electron persists
  // that partition to disk. Without this, signing out and signing in again
  // would hand back the old account with no input.
  const profile = ECHOFLOW_LOGIN_PROFILES[endpoint]
  await session.fromPartition(profile.partition).clearStorageData({ storages: ['localstorage'] })
}

async function readStoredEchoFlowAccountIdentity(
  endpoint: EchoFlowLoginEndpoint,
  signal?: AbortSignal,
): Promise<EchoFlowLoginIdentity | null> {
  try {
    const runtime = getServerRuntime()
    const serverUrl = await runtime.getServerUrl()
    const timeout = AbortSignal.timeout(10_000)
    const response = await fetch(`${serverUrl}/api/echoflow`, {
      headers: { Authorization: `Bearer ${runtime.getLocalAccessToken()}` },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) return null
    const body = await response.json() as { accounts?: Record<string, Parameters<typeof readSiteRestoreIdentity>[0]> }
    return readSiteRestoreIdentity(body.accounts?.[endpoint])
  } catch {
    return null
  }
}

async function readEchoFlowLoginCredential(
  endpoint: EchoFlowLoginEndpoint,
  window: EchoFlowLoginWindow | null,
  signal?: AbortSignal,
): Promise<EchoFlowLoginCredential | null> {
  const profile = ECHOFLOW_LOGIN_PROFILES[endpoint]
  if (!window) {
    const identity = await readStoredEchoFlowAccountIdentity(endpoint, signal)
    if (!identity || signal?.aborted) return null
    if (endpoint === 'main') {
      return await readStoredSiteCredential(profile.partition, profile.origin, app.getLocale(), identity)
    }
    const credential = await readStoredDedicatedCredential(profile.partition, profile.origin, signal)
    return credential?.userId === identity.userId ? credential : null
  }
  if (endpoint === 'dedicated') return await readDedicatedCredential(window, profile.origin)

  // The gateway only recognizes the session from the Chromium client that signed in.
  const cookies = await readEchoFlowSiteCookies(endpoint)
  const cookie = siteCookieHeader(cookies)
  if (!cookie) return null
  const partitionFetch: typeof fetch = (input, init) =>
    session.fromPartition(profile.partition).fetch(String(input), init)
  let identity = await resolveSiteIdentity(cookie, partitionFetch, {
    userAgent: session.fromPartition(profile.partition).getUserAgent(),
    acceptLanguage: app.getLocale(),
  })
  if (!identity) identity = await readPageIdentity(window, profile.origin)
  if (!identity) return null
  return {
    kind: 'session',
    userId: identity.userId,
    username: identity.username,
    cookie,
    userAgent: session.fromPartition(profile.partition).getUserAgent(),
    acceptLanguage: app.getLocale(),
  }
}

async function bootstrapEchoFlowAccount(
  endpoint: EchoFlowLoginEndpoint,
  credential: EchoFlowLoginCredential,
  beginRequest: () => boolean,
  fromRestore: boolean,
): Promise<EchoFlowLoginVerification> {
  // Each endpoint accepts exactly the credential its own page produces.
  if (credential.kind === 'session' && endpoint !== 'main') return 'rejected'
  if (credential.kind === 'bearer' && endpoint !== 'dedicated') return 'rejected'
  const runtime = getServerRuntime()
  const serverUrl = await runtime.getServerUrl()
  const bridgeToken = echoFlowSiteBridgeToken
  console.info('[echoFlowLogin] credential-verify:', JSON.stringify({
    endpoint,
    kind: credential.kind,
    serverUrl,
    bridgeTokenPresent: Boolean(bridgeToken),
  }))
  if (fromRestore) {
    const identity = await readStoredEchoFlowAccountIdentity(endpoint)
    if (identity?.userId !== credential.userId) return 'unavailable'
  }
  if (!bridgeToken || !beginRequest()) return 'unavailable'
  const response = await fetch(`${serverUrl}/api/echoflow/account/credential`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-echoflow-site-session-bridge': bridgeToken,
    },
    body: JSON.stringify(credential.kind === 'session'
      ? {
          endpoint,
          kind: 'session',
          cookie: credential.cookie,
          userId: credential.userId,
          ...(credential.userAgent ? { userAgent: credential.userAgent } : {}),
          ...(credential.acceptLanguage ? { acceptLanguage: credential.acceptLanguage } : {}),
        }
      : { endpoint, kind: 'bearer', accessToken: credential.accessToken, userId: credential.userId }),
    signal: AbortSignal.timeout(SITE_NETWORK_FORWARD_TIMEOUT_MS + 5_000),
  })
  const verdict = await loginBootstrapVerdict(response)
  if (verdict === 'ok') console.info('[echoFlowLogin] credential-verified:', JSON.stringify({ endpoint, kind: credential.kind }))
  return verdict
}

const echoFlowLoginView = new EchoFlowLoginViewHost(partition => {
  const view = new WebContentsView({
    webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  view.setBackgroundColor(resolveStartupWindowBackground())
  configurePreviewSessionPermissions(view.webContents.session)
  return view
})

function getEchoFlowLoginSession(): EchoFlowLoginSession {
  echoFlowLoginSession ??= new EchoFlowLoginSession({
    createWindow: partition => echoFlowLoginView.createWindow(partition),
    profiles: ECHOFLOW_LOGIN_PROFILES,
    readCredential: readEchoFlowLoginCredential,
    verifySession: bootstrapEchoFlowAccount,
    clearCookies: clearEchoFlowSiteCookies,
    clearStorage: clearEchoFlowSiteStorage,
  })
  return echoFlowLoginSession
}

const ECHOFLOW_LOGIN_ENDPOINTS: EchoFlowLoginEndpoint[] = ['main', 'dedicated']

// The renderer reads the account list as soon as it mounts, which can be before
// the restore has put the credential back into the server. Exposing the promise
// lets the account card re-read the list once that answer exists instead of
// showing a restored account as signed out.
const echoFlowRestores = new Map<EchoFlowLoginEndpoint, Promise<boolean>>()

function rehydrateEchoFlowSiteSession() {
  const login = getEchoFlowLoginSession()
  for (const endpoint of ECHOFLOW_LOGIN_ENDPOINTS) {
    echoFlowRestores.set(endpoint, login.rehydrate(endpoint))
  }
}

async function signOutEchoFlowSiteSession(endpoint: EchoFlowLoginEndpoint = 'main'): Promise<void> {
  await getEchoFlowLoginSession().clear(endpoint, async () => {
    const runtime = getServerRuntime()
    const serverUrl = await runtime.getServerUrl()
    const response = await fetch(`${serverUrl}/api/echoflow/account`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${runtime.getLocalAccessToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ endpoint }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error('Could not sign out of the EchoFlow account.')
  })
}

function getDeepSeekHarnessRuntime() {
  deepSeekHarnessRuntime ??= new DeepSeekHarnessRuntime({
    userDataPath: app.getPath('userData'),
  })
  return deepSeekHarnessRuntime
}

async function openDeepSeekHarnessWindow() {
  const runtime = getDeepSeekHarnessRuntime()
  const status = await runtime.getStatus()
  if (status.state !== 'running' || !status.url) {
    throw new Error('Start DeepSeek Harness before opening it')
  }
  if (deepSeekHarnessWindow && !deepSeekHarnessWindow.isDestroyed()) {
    deepSeekHarnessWindow.focus()
    return
  }

  const targetUrl = runtime.getOpenUrl() ?? status.url
  const serviceUrl = new URL(status.url)
  const window = new BrowserWindow({
    title: 'DeepSeek Harness',
    width: 1280,
    height: 860,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition: 'persist:deepseek-harness',
    },
  })
  deepSeekHarnessWindow = window
  window.on('closed', () => {
    if (deepSeekHarnessWindow === window) deepSeekHarnessWindow = null
  })
  configurePreviewSessionPermissions(window.webContents.session)
  const isHarnessUrl = (url: string) => {
    try {
      const candidate = new URL(url)
      return candidate.origin === serviceUrl.origin && (candidate.pathname === serviceUrl.pathname || candidate.pathname.startsWith(`${serviceUrl.pathname}/`))
    } catch {
      return false
    }
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) openExternalUrl(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (isHarnessUrl(url)) return
    event.preventDefault()
    if (isHttpUrl(url)) openExternalUrl(url)
  })
  window.webContents.on('will-redirect', (event, url) => {
    if (isHarnessUrl(url)) return
    event.preventDefault()
    if (isHttpUrl(url)) openExternalUrl(url)
  })
  window.webContents.on('did-navigate', (_event, url) => {
    if (isHarnessUrl(url) && !new URL(url).searchParams.has('token')) runtime.clearLaunchUrl()
  })
  try {
    await window.loadURL(targetUrl)
  } catch {
    runtime.clearLaunchUrl()
    window.close()
    throw new Error('Could not open DeepSeek Harness. Restart it and try again.')
  }
}

function getClaudeCodeRuntimeStatus() {
  return claudeCodeRuntimeStatus(getClaudeCodeRuntimeConfig(app.getPath('userData')))
}

function setClaudeCodeRuntime(runtimeId: ClaudeCodeRuntimeConfig['defaultRuntimeId']) {
  return claudeCodeRuntimeStatus(
    setClaudeCodeRuntimeConfig(
      app.getPath('userData'),
      {
        ...getClaudeCodeRuntimeConfig(app.getPath('userData')),
        defaultRuntimeId: runtimeId,
      },
    ),
  )
}

function getServerRuntime() {
  // The server reads the configured Claude Code runtime from this file. Keep
  // the path in the explicit sidecar environment, not the host-wide one.
  serverSidecarEnv.ECHOFLOW_CLAUDE_CODE_RUNTIME_CONFIG ??= claudeCodeRuntimeConfigPath(app.getPath('userData'))
  serverRuntime ??= new ElectronServerRuntime({
    onServerUnavailable: () => {
      updateTrayServiceStatus('unavailable')
      void publicAccessManager?.serverUnavailable()
    },
    onServerReady: () => {
      updateTrayServiceStatus('ready')
      void publicAccessManager?.serverChanged()
      void p2pTerminator?.refresh()
      rehydrateEchoFlowSiteSession()
    },
    desktopRoot: unpackedRoot(),
    appRoot: appRoot(),
    h5DistDir: path.join(unpackedRoot(), 'dist'),
    diagnosticsFile: electronHostDiagnosticsFile(process.env),
    sidecarEnv: serverSidecarEnv,
    resolveSystemProxy: (url) => session.defaultSession.resolveProxy(url),
  })
  return serverRuntime
}

function relaunchDesktop(args = desktopRelaunchArgs) {
  const restore = restoreDesktopLaunchEnvironment(app.getPath('userData'))
  try { app.relaunch({ args: withoutLoginSwitch(args) }) } finally { restore() }
}

function restartDesktop() {
  relaunchDesktop()
  isQuitting = true
  app.quit()
}

function getDataMigration() {
  dataMigration ??= new DataMigration(app, {
    preview: () => getServerRuntime().getMigrationPreview(),
    async quiesce() {
      if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(app, mainWindow)
      setStorageWritesFrozen(true)
      await Promise.allSettled([...hostOperations])
      petWindowController?.dispose()
      petWindowController = null
      await p2pTerminator?.dispose()
      await publicAccessManager?.dispose()
      publicAccessManager = null
      await getServerRuntime().quiesceForMigration()
    },
    async resume() {
      setStorageWritesFrozen(false)
      await getServerRuntime().resumeAfterMigration()
      await getPublicAccessManager().restore().catch(() => {})
    },
    async assertQuiescent() {
      throw new Error('Chromium is active; migration must run in the cold storage bootstrap')
    },
    restart(root, request) {
      if (request) {
        if (!root || request.source !== app.getPath('userData')) throw new Error('Cold move does not match the active complete root')
        const restore = clearDesktopStorageInjections(request.source)
        try {
          app.relaunch({ args: desktopMoveRelaunchArgs(withoutLoginSwitch(process.argv.slice(1)), root, request) })
          isQuitting = true
          app.quit()
        } catch (error) { restore(); isQuitting = false; throw error }
        return
      }
      if (root && root !== app.getPath('userData')) throw new Error('A different complete root requires an explicit cold launch')
      restartDesktop()
    },
    restartForStorageAdoption(root, request) {
      if (root !== app.getPath('userData')) throw new Error('File migration must keep the active data directory')
      relaunchDesktop(desktopStorageAdoptionRelaunchArgs(desktopRelaunchArgs, request))
      isQuitting = true
      app.quit()
    },
    progress(status) {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(ELECTRON_EVENT_CHANNELS.migrationProgress, status)
      }
    },
  })
  return dataMigration
}

function getP2PTerminator() {
  p2pTerminator ??= new P2PTerminator({
    createWindow: options => {
      if (!p2pSessionConfigured) {
        configureP2PSessionPermissions(session.fromPartition(P2P_PARTITION))
        p2pSessionConfigured = true
      }
      return new BrowserWindow(options)
    },
    hostScript: () => readFileSync(path.join(__dirname, 'p2p-host.js'), 'utf8'),
    endpoint: () => {
      const runtime = getServerRuntime()
      const serverUrl = runtime.getActiveServerUrl()
      // The hidden window gets only its own endpoint capability, never the local API token.
      return serverUrl ? p2pEndpointUrl(serverUrl, runtime.getP2PEndpointToken()) : null
    },
  })
  return p2pTerminator
}

/** What the settings page reads: the connection, plus the direct-connection host's own state. */
function publicAccessStatus(status: DesktopPublicAccessStatus): DesktopPublicAccessStatus {
  return { ...status, p2pState: p2pTerminator?.state ?? 'off' }
}

function getRemoteHosts() {
  remoteHosts ??= new RemoteHostManager({
    store: () => new RemoteHostProfiles(getEchoFlowInternalDir(), {
      isEncryptionAvailable: () => safeStorage.isEncryptionAvailable() &&
        (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
      encryptString: value => safeStorage.encryptString(value),
      decryptString: value => safeStorage.decryptString(value),
    }),
    transport: (url, init) => fetch(url, init),
    local: async () => {
      const runtime = getServerRuntime()
      return { baseUrl: await runtime.getServerUrl(), token: runtime.getLocalAccessToken() }
    },
    open: openExternalUrl,
    view: (url, token, expired, offline) => {
      if (!mainWindow || mainWindow.isDestroyed()) throw new Error('Desktop window unavailable')
      return openRemoteWorkspace(mainWindow, partition => new WebContentsView({
        webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false },
      }), url, token, expired, offline)
    },
    changed: connection => {
      if (connection.activeId !== 'local') {
        workspaceBrowserAutomation?.reset()
        workspaceBrowserService?.closeAll()
      }
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(ELECTRON_EVENT_CHANNELS.remoteHostChanged, connection)
    },
  })
  return remoteHosts
}

function getPublicAccessManager() {
  if (publicAccessManager) return publicAccessManager
  let queue: Promise<unknown> = Promise.resolve()
  publicAccessManager = new PublicAccessManager({
    desktopRoot: unpackedRoot(),
    onState: status => { void getP2PTerminator().update(p2pHostWanted(status)) },
    directory: path.join(getEchoFlowInternalDir(), 'public-access'),
    backend: {
      request<T>(route: string, method: string, body?: unknown): Promise<T> {
        const operation = queue.catch(() => {}).then(async () => {
          const runtime = getServerRuntime()
          // Never boot the sidecar merely to disable an already stopped tunnel.
          const serverUrl = runtime.getActiveServerUrl()
          if (!serverUrl) throw new Error('Server unavailable')
          const response = await fetch(`${serverUrl}/api/public-access${route}`, {
            method,
            headers: { Authorization: `Bearer ${runtime.getLocalAccessToken()}`, 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
          })
          return await readPublicAccessControlResponse<T>(response)
        })
        queue = operation
        return operation
      },
    },
  })
  return publicAccessManager
}

function resolvePetServerAccess(): PreviewLocalAccess | null {
  const runtime = getServerRuntime()
  const serverUrl = runtime.getActiveServerUrl()
  return serverUrl
    ? { serverUrl, token: runtime.getPetAccessToken() }
    : null
}

function resolveMainRendererServerAccess(): PreviewLocalAccess | null {
  const runtime = getServerRuntime()
  const serverUrl = runtime.getActiveServerUrl()
  return serverUrl
    ? { serverUrl, token: runtime.getLocalAccessToken() }
    : null
}

function getUpdaterService() {
  if (updaterService) return updaterService
  const smokeUpdater = createUpdateSmokeUpdaterFromEnv(process.env)
  const updater = smokeUpdater ?? (process.platform === 'win32' ? new DesktopNsisUpdater() : autoUpdater)
  const diagnosticsFile = electronHostDiagnosticsFile(process.env)
  updaterService = new ElectronUpdaterService(updater, {
    async apply(proxy) {
      // Update traffic runs on electron-updater's own session partition;
      // configuring app/defaultSession proxies never reaches it.
      if ('netSession' in updater) await updater.netSession.setProxy(updaterSessionProxyConfig(proxy))
    },
  }, {
    updateConfigPath: !smokeUpdater && app.isPackaged ? path.join(process.resourcesPath, 'app-update.yml') : undefined,
    log: message => appendHostDiagnostic(diagnosticsFile, `[updater] ${message}`),
    // The self-hosted metadata mirror is tried first, then the GitHub feed,
    // and the installer bytes are fetched from the download feed fallbacks.
    // Differential downloads are enabled only for the verified direct feed.
    ...(smokeUpdater
      ? { feedUrls: [] }
      : (() => {
          const feedConfig = resolveUpdateFeedConfig(process.env)
          const differentialRequested = resolveDifferentialDownloadRequest(
            process.env,
            feedConfig,
            process.platform,
            feedConfig.differentialDownloadFeedUrls[0],
          )
          const differentialDownload = differentialRequested
            && wrapDifferentialHttpExecutor(updater as typeof updater & { httpExecutor?: unknown })
          return {
            metadataFeedUrl: feedConfig.metadataUrl,
            metadataFallbackUrls: feedConfig.metadataFallbackUrls,
            downloadFeedUrls: resolveDownloadFeedUrls(feedConfig, differentialDownload),
            differentialDownload,
            differentialDownloadFeedUrls: feedConfig.differentialDownloadFeedUrls,
            differentialDownloadContracts: feedConfig.differentialDownloadContracts,
          }
        })()),
  })
  return updaterService
}

function nodePtyRuntimeCacheDir() {
  if (!app.isPackaged || process.platform !== 'darwin') return undefined
  return path.join(app.getPath('userData'), 'native', `node-pty-${process.platform}-${process.arch}-${app.getVersion()}`)
}

function getTerminalService() {
  terminalService ??= new ElectronTerminalService({
    app,
    nodePtySourceDir: app.isPackaged ? path.join(unpackedRoot(), 'node_modules', 'node-pty') : undefined,
    nodePtyCacheDir: nodePtyRuntimeCacheDir(),
  })
  return terminalService
}

function getPreviewService() {
  previewService ??= new ElectronPreviewService({
    previewScriptPath: previewAgentPath(),
    resolveScaleFactor: parent => {
      const bounds = parent.getBounds?.()
      return bounds ? screen.getDisplayMatching(bounds).scaleFactor : 1
    },
    createView: () => {
      const view = new WebContentsView({
        webPreferences: {
          preload: previewPreloadPath(),
          partition: createPreviewSessionPartition(),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      })
      configurePreviewSessionPermissions(view.webContents.session)
      installPreviewNavigationGuards(view.webContents, { openExternal: openExternalUrl })
      return view
    },
  })
  return previewService
}

function getPetWindowController() {
  petWindowController ??= new PetWindowController({
    createWindow: options => new BrowserWindow(options),
    getCursorScreenPoint: () => screen.getCursorScreenPoint(),
    getCurrentWorkArea: () => screen.getDisplayNearestPoint(
      screen.getCursorScreenPoint(),
    ).workArea,
    getWorkAreaForPoint: point => screen.getDisplayNearestPoint(point).workArea,
    preloadPath: petPreloadPath(),
    platform: process.platform,
    readPosition: () => readPetWindowPosition(process.env, app.getPath('home')),
    writePosition: position => writePetWindowPosition(position, process.env, app.getPath('home')),
    onCreated: (window) => {
      configurePreviewSessionPermissions(window.webContents.session)
      configureLocalServerRequestAuth(
        window.webContents.session.webRequest,
        resolvePetServerAccess,
      )
      installMainWindowNavigationGuards(window.webContents, {
        openExternal: openExternalUrl,
        rendererEntry: rendererEntry(),
      })
    },
    load: window => loadRendererEntry(window, { petWindow: '1' }),
    onPanelPlacementChanged: (window, placement) => {
      if (window.isDestroyed()) return
      window.webContents.send(ELECTRON_EVENT_CHANNELS.petPanelPlacementChanged, placement)
    },
  })
  return petWindowController
}

const loadCustomPetCatalog = createCustomPetCatalogLoader(() => loadCustomPets({
    inspectImageSize: ({ data }) => nativeImage.createFromBuffer(data).getSize(),
  }))

function activeWorkspaceBrowserUrl() {
  if (isQuitting || remoteHosts?.activeId !== 'local' || dataMigration?.running || areStorageWritesFrozen() ||
      !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return null
  return serverRuntime?.getActiveServerUrl() ?? null
}

function workspaceBrowserDownloadsDir() {
  return app.getPath('downloads')
}

function getWorkspaceBrowserService() {
  workspaceBrowserService ??= new ElectronWorkspaceBrowserService({
    previewScriptPath: previewAgentPath(),
    menuFactory: template => {
      const window = mainWindow
      if (!window || window.isDestroyed()) throw new Error('Workspace browser menu requires a live main window')
      const menu = Menu.buildFromTemplate(template)
      return {
        popup: options => menu.popup({ ...options, window }),
        closePopup: () => { if (!window.isDestroyed()) menu.closePopup(window) },
      }
    },
    emit: event => {
      mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.workspaceBrowserEvent, event)
    },
    writePdf: async ({ data, filename }) => {
      return saveWorkspaceBrowserPdf(data, async () => {
        if (!mainWindow || mainWindow.isDestroyed()) return null
        const result = await dialog.showSaveDialog(mainWindow, {
          defaultPath: path.join(workspaceBrowserDownloadsDir(), filename),
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        })
        return result.canceled ? null : result.filePath ?? null
      })
    },
    // Pages are `<webview>` guests the renderer creates; their preferences are
    // fixed by `installWorkspaceBrowserGuestPolicy` on the main window. The id
    // the renderer reports is only adopted if it names one of those guests.
    resolveGuest: webContentsId => resolveWorkspaceBrowserGuest<Electron.WebContents>(webContentsId, {
      fromId: id => webContents.fromId(id),
      host: mainWindow?.webContents,
      session: workspaceBrowserSession(),
    }) as WorkspaceBrowserWebContentsLike,
  })
  return workspaceBrowserService
}

/**
 * One shared persistent partition for every workspace page: a login in one
 * tab has to still be there in the next one. Per-tab partitions would turn
 * every new tab into a fresh, logged-out browser.
 */
function workspaceBrowserSession() {
  if (boundWorkspaceBrowserSession) return boundWorkspaceBrowserSession
  const browserSession = session.fromPartition(resolveWorkspaceBrowserPartition(app.getPath('sessionData')))
  // Same boundary as the singleton preview: OS permissions are denied, and
  // `configureLocalServerRequestAuth` is deliberately NOT installed here.
  // These pages render arbitrary remote sites, so attaching the desktop's
  // local access token to their loopback requests would hand any visited
  // site the local API.
  configurePreviewSessionPermissions(browserSession)
  boundWorkspaceBrowserSession = browserSession
  return browserSession
}

async function listCustomPets() {
  const { pets, errors } = await loadCustomPetCatalog()
  return { pets, errors }
}

function focusPetSession(sessionId: string) {
  showMainWindow(mainWindow, app)
  mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.petNavigateSession, sessionId)
}

function currentWindow(event: Electron.IpcMainInvokeEvent) {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) throw new Error('No BrowserWindow for Electron IPC event')
  return window
}

function requireMainWindow(event: Electron.IpcMainInvokeEvent) {
  if (currentWindow(event) !== mainWindow) {
    throw new Error('This desktop host action requires the main application window')
  }
}

function desktopSettingsWindow(event: Electron.IpcMainInvokeEvent) {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ||
      event.senderFrame !== event.sender.mainFrame) throw new Error('Main desktop frame required')
  return mainWindow
}

function registerHandler<T>(
  channel: ElectronIpcChannel,
  handler: (event: Electron.IpcMainInvokeEvent, payload: unknown) => T | Promise<T>,
) {
  ipcMain.handle(channel, async (event, payload) => {
    if (!isElectronIpcChannel(channel) || !validateElectronIpcPayload(channel, payload)) {
      throw new Error(`Invalid Electron IPC payload for ${channel}`)
    }
    const senderWindow = BrowserWindow.fromWebContents(event.sender)
    if (channel.startsWith('desktop:power:') && (senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame || isQuitting)) {
      throw new Error('Power settings require the main desktop window')
    }
    const migrationControl = channel.startsWith('desktop:app-mode:migration:')
    if (migrationControl && (senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame)) {
      throw new Error('Data migration requires the main desktop window')
    }
    if ((dataMigration?.running || areStorageWritesFrozen()) && !migrationControl && channel !== ELECTRON_IPC_CHANNELS.shellOpenPath) {
      throw new Error('Data migration is in progress')
    }
    if (channel.startsWith('desktop:public-access:') && (senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame)) {
      throw new Error('Public access management requires the main desktop window')
    }
    if (channel.startsWith('desktop:echoflow:') && (senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame)) {
      throw new Error('EchoFlow account actions require the main desktop window')
    }
    if (
      petWindowController?.owns(senderWindow) &&
      !isElectronIpcChannelAllowedForPetWindow(channel)
    ) {
      throw new Error(`Electron IPC channel ${channel} is not available to the pet window`)
    }
    if (migrationControl) return handler(event, payload)
    const operation = Promise.resolve().then(() => handler(event, payload))
    hostOperations.add(operation)
    try { return await operation } finally { hostOperations.delete(operation) }
  })
}

function unsupported(name: string): never {
  throw new Error(`${name} is not implemented in the Electron host yet`)
}

function emitNotificationAction(payload: unknown) {
  requestMainWindow()
  mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.notificationAction, payload)
}

function broadcastLocaleChanged(locale: Locale) {
  trayController?.update({ locale })
  void installApplicationMenu(app, () => mainWindow, process.platform, nativeMenuNavigation.navigate, locale)
    .catch(error => console.error('[desktop] failed to refresh application menu', error))
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    window.webContents.send(ELECTRON_EVENT_CHANNELS.appLocaleChanged, locale)
  }
}

async function handleCommandInvoke(payload: unknown): Promise<unknown> {
  const { command, args } = payload as { command: string, args?: Record<string, unknown> }

  switch (command) {
    case 'plugin:notification|is_permission_granted':
      return notificationPermissionState(Notification) === 'granted'
    case 'plugin:notification|request_permission':
    case 'macos_request_notification_permission':
      return requestNotificationPermission(Notification)
    case 'macos_notification_permission_state':
      return notificationPermissionState(Notification)
    case 'macos_send_notification':
      return sendDesktopNotification({
        NotificationClass: Notification,
        options: args,
        onAction: emitNotificationAction,
      })
    case 'macos_open_notification_settings':
      return openSystemSettingsUrl('x-apple.systempreferences:com.apple.preference.notifications')
    case 'open_windows_notification_settings':
      return openSystemSettingsUrl('ms-settings:notifications')
    default:
      return unsupported(`Electron command ${command}`)
  }
}

function registerIpcHandlers() {
  registerHandler(ELECTRON_IPC_CHANNELS.remoteHost, (event, payload) => {
    requireMainWindow(event)
    if (event.senderFrame !== event.sender.mainFrame || isQuitting) throw new Error('Main desktop frame required')
    return getRemoteHosts().request(payload as RemoteHostRequest)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.windowTakeNativeMenuNavigation, event => {
    requireMainWindow(event)
    if (event.senderFrame !== event.sender.mainFrame) throw new Error('Native navigation requires the main frame')
    return nativeMenuNavigation.take()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.echoFlowLoginOpen, (event, payload) => {
    const { endpoint, attemptId, bounds } = payload as { endpoint: EchoFlowLoginEndpoint | 'echoflowsihub'; attemptId: string; bounds: PreviewBounds | null }
    if (endpoint === 'echoflowsihub') {
      requireMainWindow(event)
      if (event.senderFrame !== event.sender.mainFrame) throw new Error('Main frame required')
      return echoFlowLoginView.open(currentWindow(event), attemptId, bounds, async signal => {
        const runtime = getServerRuntime()
        return openEchoFlowSiHubLogin({
          serverUrl: await runtime.getServerUrl(), localAccessToken: runtime.getLocalAccessToken(),
          bridgeToken: echoFlowSiteBridgeToken, signal,
          openExternal: openExternalUrl,
          onSyncFailed() {
            if (!event.sender.isDestroyed()) event.sender.send(ELECTRON_EVENT_CHANNELS.echoflowsihubSyncFailed, attemptId)
          },
          onCheck(check) {
            const owner = currentWindow(event)
            echoflowsihubAttempt = { id: attemptId, check }
            owner.on('focus', check)
            return () => {
              owner.off('focus', check)
              echoflowsihubAttempt = undefined
            }
          },
        })
      }, 'dedicated')
    }
    return echoFlowLoginView.open(currentWindow(event), attemptId, bounds, signal => getEchoFlowLoginSession().open(endpoint, signal), endpoint)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.echoFlowLoginSetBounds, (_event, payload) => {
    const { attemptId, bounds } = payload as { attemptId: string; bounds: PreviewBounds | null }
    echoFlowLoginView.setBounds(attemptId, bounds)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.echoFlowLoginCheck, (_event, payload) => {
    if (echoflowsihubAttempt && echoflowsihubAttempt.id === (payload as { attemptId: string }).attemptId) {
      echoflowsihubAttempt.check()
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.echoFlowLoginCancel, (_event, payload) => {
    echoFlowLoginView.cancel((payload as { attemptId: string }).attemptId)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.echoFlowSignOut, async (_event, payload) => {
    const requested = (payload as { endpoint?: unknown } | undefined)?.endpoint
    await signOutEchoFlowSiteSession(requested === 'dedicated' ? 'dedicated' : 'main')
  })
  registerHandler(ELECTRON_IPC_CHANNELS.echoFlowWhenRestored, async (_event, payload) => {
    const endpoint = (payload as { endpoint: EchoFlowLoginEndpoint } | undefined)?.endpoint
    const pending = endpoint ? [echoFlowRestores.get(endpoint)] : [...echoFlowRestores.values()]
    const outcomes = await Promise.all([...pending, echoFlowLoginView.whenAccountSettled(endpoint)])
    return outcomes.some(Boolean)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.configImportTake, event =>
    BrowserWindow.fromWebContents(event.sender) === mainWindow ? deepLinkHandler.take() : null)
  registerHandler(ELECTRON_IPC_CHANNELS.configImportAck, event => {
    if (BrowserWindow.fromWebContents(event.sender) === mainWindow) deepLinkHandler.ack()
  })
  ipcMain.on(ELECTRON_INTERNAL_CHANNELS.previewMessageFromView, (event, raw) => {
    // Workspace pages and the legacy singleton preview share one preload, so the
    // owner of the sender decides which service receives the message.
    if (getWorkspaceBrowserService().handleMessageFromView(event.sender, raw)) return
    void getPreviewService().sendMessageToRenderer(event.sender, raw, mainWindow?.webContents)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessGetStatus, () => publicAccessStatus(getPublicAccessManager().getStatus()))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessConfigure, async (_event, payload) => publicAccessStatus(await getPublicAccessManager().configure(payload as DesktopPublicAccessConfiguration)))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessStart, async (_event, payload) => publicAccessStatus(await getPublicAccessManager().start(payload as number)))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessStop, async () => publicAccessStatus(await getPublicAccessManager().stop()))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessSetAutoStart, (_event, payload) => publicAccessStatus(getPublicAccessManager().setAutoStart(payload as boolean)))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessSetP2PEnabled, (_event, payload) => publicAccessStatus(getPublicAccessManager().setP2PEnabled(payload as boolean)))
  registerHandler(ELECTRON_IPC_CHANNELS.appGetVersion, () => app.getVersion())
  registerHandler(ELECTRON_IPC_CHANNELS.runtimeGetLaunchAtLogin, event => {
    desktopSettingsWindow(event)
    return launchAtLogin.get()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.runtimeSetLaunchAtLogin, (event, payload) => {
    desktopSettingsWindow(event)
    return launchAtLogin.set(payload as DesktopLaunchAtLogin)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.notificationSetBadgeCount, (event, payload) => {
    setNotificationBadge(app, desktopSettingsWindow(event), nativeImage, payload as number)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.powerGetIdleActionState, async () => (await getIdlePowerService()).getState())
  registerHandler(ELECTRON_IPC_CHANNELS.powerConfigureIdleAction, async (_event, payload) => (await getIdlePowerService()).configure(payload as IdlePowerSettings))
  registerHandler(ELECTRON_IPC_CHANNELS.powerCancelIdleAction, async () => { (await getIdlePowerService()).cancel() })
  registerHandler(ELECTRON_IPC_CHANNELS.powerSetPreventSleepWhileRunning, (event, payload) => {
    if (currentWindow(event) !== mainWindow || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Prevent-sleep settings require the main desktop window')
    }
    if (isQuitting) throw new Error('Application is quitting')
    preventSleepService.setEnabled(payload as boolean)
  })
  registerHandler(
    ELECTRON_IPC_CHANNELS.appGetLocalePreference,
    () => readLocalePreference(app),
  )
  registerHandler(ELECTRON_IPC_CHANNELS.appSetLocalePreference, (event, payload) => {
    if (currentWindow(event) !== mainWindow) {
      throw new Error('Only the main window can change the locale preference')
    }
    const locale = payload as Locale
    writeLocalePreference(app, locale)
    broadcastLocaleChanged(locale)
  })
  registerHandler(
    ELECTRON_IPC_CHANNELS.appGetPreferredSystemLanguages,
    () => app.getPreferredSystemLanguages(),
  )
  registerHandler(ELECTRON_IPC_CHANNELS.runtimeGetServerUrl, () => getServerRuntime().getServerUrl())
  registerHandler(
    ELECTRON_IPC_CHANNELS.runtimeGetLocalAccessToken,
    () => getServerRuntime().getLocalAccessToken(),
  )
  registerHandler(
    ELECTRON_IPC_CHANNELS.runtimeGetPetAccessToken,
    () => getServerRuntime().getPetAccessToken(),
  )
  registerHandler(ELECTRON_IPC_CHANNELS.runtimeDiscoveryGet, (event, payload) => {
    requireMainWindow(event)
    return discoverRuntimes({
      includeWsl: (payload as { includeWsl?: boolean } | undefined)?.includeWsl === true,
      includeAntigravity: true,
      bundledVersion: app.getVersion(),
    })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.runtimeDiscoveryProbePath, async (event, payload) => {
    requireMainWindow(event)
    return probeRuntimePath(String(payload))
  })
  registerHandler(ELECTRON_IPC_CHANNELS.runtimeAntigravity, (event, payload) => {
    requireMainWindow(event)
    if (event.senderFrame !== event.sender.mainFrame || isQuitting) throw new Error('Main desktop frame required')
    return antigravityCli.run(payload as AntigravityRequest)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.runtimeGetClaudeCode, (event) => {
    requireMainWindow(event)
    return getClaudeCodeRuntimeStatus()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.runtimeChooseClaudeCode, async (event) => {
    requireMainWindow(event)
    const selectedPath = await openDialog(currentWindow(event), {
      title: 'Choose Claude Code executable',
      multiple: false,
    })
    if (typeof selectedPath !== 'string') return null
    const current = getClaudeCodeRuntimeConfig(app.getPath('userData'))
    return claudeCodeRuntimeStatus(setClaudeCodeRuntimeConfig(app.getPath('userData'), {
      ...current,
      defaultRuntimeId: 'installed',
      installedPath: selectedPath,
    }))
  })
  registerHandler(ELECTRON_IPC_CHANNELS.runtimeSetClaudeCode, (event, payload) => {
    requireMainWindow(event)
    return setClaudeCodeRuntime(payload as ClaudeCodeRuntimeConfig['defaultRuntimeId'])
  })
  registerHandler(ELECTRON_IPC_CHANNELS.commandInvoke, (_event, payload) => handleCommandInvoke(payload))
  registerHandler(ELECTRON_IPC_CHANNELS.clipboardReadText, () => clipboard.readText())
  registerHandler(ELECTRON_IPC_CHANNELS.clipboardWriteText, (_event, payload) => clipboard.writeText(String(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.shellOpen, (_event, payload) => openExternalUrl(String(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.shellOpenPath, (_event, payload) => openSystemPath(resolveRelocatedAttachmentPath(String(payload))))
  registerHandler(ELECTRON_IPC_CHANNELS.shellShowItemInFolder, (_event, payload) => showItemInFolder(String(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.traceOpenWindow, (_event, payload) => openTraceWindow(String(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.petsList, () => listCustomPets())
  registerHandler(ELECTRON_IPC_CHANNELS.petsCreateFromImage, async (event, payload) => {
    const input = payload as {
      slug: string
      displayName: string
      description: string
      dialogTitle?: string
      dialogFilterName?: string
    }
    const imagePath = await openDialog(currentWindow(event), {
      title: input.dialogTitle || 'Choose a transparent pet image',
      filters: [{ name: input.dialogFilterName || 'Pet image', extensions: ['png', 'webp'] }],
    })
    if (typeof imagePath !== 'string') return null
    try {
      const pet = await loadCustomPetCatalog.invalidateAfter(() =>
        createCustomPetFromImage({
          slug: input.slug,
          displayName: input.displayName,
          description: input.description,
          imagePath,
        }, {
          inspectImageSize: ({ data }) => nativeImage.createFromBuffer(data).getSize(),
        }))
      return { id: pet.id }
    } catch (error) {
      return { errorCode: getPetPackageErrorCode(error) }
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsCreateFromAtlas, async (event, payload) => {
    const input = payload as {
      slug: string
      displayName: string
      description: string
      dialogTitle?: string
      dialogFilterName?: string
    }
    const atlasPath = await openDialog(currentWindow(event), {
      title: input.dialogTitle || 'Choose a v2 pet animation atlas',
      filters: [{ name: input.dialogFilterName || 'Pet animation atlas', extensions: ['png', 'webp'] }],
    })
    if (typeof atlasPath !== 'string') return null
    try {
      const pet = await loadCustomPetCatalog.invalidateAfter(() =>
        createCustomPetFromAtlas({
          slug: input.slug,
          displayName: input.displayName,
          description: input.description,
          atlasPath,
        }, {
          inspectImageSize: ({ data }) => nativeImage.createFromBuffer(data).getSize(),
        }))
      return { id: pet.id }
    } catch (error) {
      return { errorCode: getPetPackageErrorCode(error) }
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsPickSourceSheet, async (event, payload) => {
    const input = payload as { dialogTitle?: string, dialogFilterName?: string }
    const imagePath = await openDialog(currentWindow(event), {
      title: input.dialogTitle || 'Choose a pet action sheet',
      filters: [{ name: input.dialogFilterName || 'Pet action sheet', extensions: ['png', 'webp'] }],
    })
    if (typeof imagePath !== 'string') return null
    try {
      const source = await readCustomPetSourceImage(imagePath)
      // The renderer needs the pixels to assemble the atlas on a canvas; the path
      // itself is deliberately never handed over.
      return {
        bytes: source.data,
        mimeType: source.mimeType,
        width: source.width,
        height: source.height,
      }
    } catch (error) {
      return { errorCode: getPetPackageErrorCode(error) }
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsCreateFromAtlasBytes, async (_event, payload) => {
    const input = payload as {
      slug: string
      displayName: string
      description: string
      atlasData: Uint8Array
      mimeType: 'image/png' | 'image/webp'
    }
    try {
      const pet = await loadCustomPetCatalog.invalidateAfter(() =>
        createCustomPetFromAtlasBytes({
          slug: input.slug,
          displayName: input.displayName,
          description: input.description,
          atlasData: input.atlasData,
          mimeType: input.mimeType,
        }, {
          inspectImageSize: ({ data }) => nativeImage.createFromBuffer(data).getSize(),
        }))
      return { id: pet.id }
    } catch (error) {
      return { errorCode: getPetPackageErrorCode(error) }
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsOpenFolder, async () => {
    const root = await ensureCustomPetsRoot()
    await openSystemPath(root)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsShow, async () => {
    await getPetWindowController().show()
    mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.petVisibilityChanged, true)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsHide, () => {
    getPetWindowController().hide()
    mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.petVisibilityChanged, false)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsShowContextMenu, (event, payload) => {
    const { closeLabel } = payload as { closeLabel: string }
    return getPetWindowController().showContextMenu(
      currentWindow(event),
      closeLabel.trim(),
      Menu,
    )
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsDragWindow, (event, payload) =>
    getPetWindowController().dragWindow(
      currentWindow(event),
      payload as PetWindowDragPayload,
    ))
  registerHandler(ELECTRON_IPC_CHANNELS.petsSetIgnoreMouseEvents, (event, payload) => {
    getPetWindowController().setIgnoreMouseEvents(currentWindow(event), Boolean(payload))
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsSetInteractiveRegions, (event, payload) =>
    getPetWindowController().setInteractiveRegions(
      currentWindow(event),
      payload as Electron.Rectangle[],
    ))
  registerHandler(ELECTRON_IPC_CHANNELS.petsFocusMainWindow, (event) => {
    if (!getPetWindowController().owns(currentWindow(event))) {
      throw new Error('Pet window IPC sender does not own the companion window')
    }
    showMainWindow(mainWindow, app)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsFocusSession, (_event, payload) =>
    focusPetSession(String(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.dialogOpen, (event, payload) =>
    openDialog(currentWindow(event), payload as Parameters<typeof openDialog>[1]))
  registerHandler(ELECTRON_IPC_CHANNELS.dialogSave, (event, payload) =>
    saveDialog(currentWindow(event), payload as Parameters<typeof saveDialog>[1]))
  registerHandler(ELECTRON_IPC_CHANNELS.updateCheck, (_event, payload) =>
    getUpdaterService().checkForUpdates(payload as Parameters<ElectronUpdaterService['checkForUpdates']>[0]))
  registerHandler(ELECTRON_IPC_CHANNELS.updateDownload, event => {
    const sender = event.sender
    return getUpdaterService().downloadUpdate(payload => {
      if (!sender.isDestroyed()) sender.send(ELECTRON_EVENT_CHANNELS.updateDownloadEvent, payload)
    }, { subscriberKey: `webContents:${sender.id}` })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.updateInstall, () => getUpdaterService().stageDownloadedUpdate())
  registerHandler(ELECTRON_IPC_CHANNELS.updatePrepareInstall, async () => {
    await publicAccessManager?.stop()
    // stopAll() hands the runtime's children off without tracking them, so the
    // before-quit stopAllAndWait() finds nothing left to wait for and the app
    // can quit, and quitAndInstall start the installer, while the sidecar and
    // its CLI children are still shutting down. Wait here, before the renderer
    // asks for the relaunch. If they do not exit, fail the install so the
    // renderer keeps the update retryable and brings the runtime back.
    try {
      await getServerRuntime().stopAllAndWait()
    } catch (error) {
      throw new Error(
        'The local runtime is still shutting down, so the update was not installed. Wait a moment and try again. ' +
          `(${error instanceof Error ? error.message : String(error)})`,
      )
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.updateCancelInstall, () => getUpdaterService().cancelInstall())
  registerHandler(ELECTRON_IPC_CHANNELS.updateRelaunch, () => {
    const updater = getUpdaterService()
    if (updater.hasStagedUpdate()) {
      const restore = restoreDesktopLaunchEnvironment(app.getPath('userData'))
      try {
        updater.quitAndInstallDownloadedUpdate()
        isQuitting = true
      } finally { restore() }
      return
    }
    restartDesktop()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.notificationPermissionState, () => notificationPermissionState(Notification))
  registerHandler(ELECTRON_IPC_CHANNELS.notificationRequestPermission, () => requestNotificationPermission(Notification))
  registerHandler(ELECTRON_IPC_CHANNELS.notificationSend, (_event, payload) => sendDesktopNotification({
    NotificationClass: Notification,
    options: payload,
    onAction: emitNotificationAction,
  }))
  registerHandler(ELECTRON_IPC_CHANNELS.notificationActionAck, (_event, payload) =>
    logNotificationSmokeRendererAck(process.env, payload))
  registerHandler(ELECTRON_IPC_CHANNELS.windowMinimize, event => currentWindow(event).minimize())
  registerHandler(ELECTRON_IPC_CHANNELS.windowToggleMaximize, event => {
    const window = currentWindow(event)
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.windowClose, event => currentWindow(event).close())
  registerHandler(ELECTRON_IPC_CHANNELS.windowStartDragging, () => undefined)
  registerHandler(ELECTRON_IPC_CHANNELS.windowRequestAttention, event => currentWindow(event).flashFrame(true))
  registerHandler(ELECTRON_IPC_CHANNELS.windowFocus, event => currentWindow(event).focus())
  registerHandler(ELECTRON_IPC_CHANNELS.windowIsMaximized, event => currentWindow(event).isMaximized())
  registerHandler(ELECTRON_IPC_CHANNELS.terminalSpawn, (event, payload) =>
    getTerminalService().spawn((payload ?? {}) as TerminalSpawnInput, event.sender))
  registerHandler(ELECTRON_IPC_CHANNELS.terminalWrite, (event, payload) => {
    const { sessionId, data } = payload as { sessionId: number, data: string }
    return getTerminalService().write(sessionId, data, event.sender)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.terminalResize, (event, payload) => {
    const { sessionId, cols, rows } = payload as { sessionId: number, cols: number, rows: number }
    return getTerminalService().resize(sessionId, cols, rows, event.sender)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.terminalKill, (event, payload) => {
    const { sessionId } = payload as { sessionId: number }
    return getTerminalService().kill(sessionId, event.sender)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.terminalGetBashPath, () => getTerminalService().getBashPath())
  registerHandler(ELECTRON_IPC_CHANNELS.terminalSetBashPath, (_event, payload) => getTerminalService().setBashPath(payload as string | null))
  registerHandler(ELECTRON_IPC_CHANNELS.previewOpen, (event, payload) => {
    const { url, bounds } = payload as { url: string, bounds?: PreviewBounds }
    return getPreviewService().open(currentWindow(event), url, bounds ?? { x: 0, y: 0, width: 0, height: 0 })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.previewNavigate, (_event, payload) => getPreviewService().navigate(String(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.previewSetBounds, (_event, payload) => getPreviewService().setBounds(payload as PreviewBounds))
  registerHandler(ELECTRON_IPC_CHANNELS.previewSetVisible, (_event, payload) => getPreviewService().setVisible(Boolean(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.previewSetZoom, (_event, payload) => getPreviewService().setZoomFactor(payload))
  registerHandler(ELECTRON_IPC_CHANNELS.previewClose, () => getPreviewService().close())
  registerHandler(ELECTRON_IPC_CHANNELS.previewMessage, (event, payload) => getPreviewService().message(payload, event.sender))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserAutomationReply, (event, payload) => {
    requireMainWindow(event)
    if (isQuitting || remoteHosts?.activeId !== 'local' || event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return false
    return workspaceBrowserAutomation?.reply(payload as WorkspaceBrowserAutomationReply) ?? false
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserCreate, (event, payload) => {
    // Pages are guests of the main window's renderer. Trace and pet windows
    // load the same preload, so without this a secondary window could register
    // pages it does not host — and own the menu parent of every page. Same
    // guard shape as `appSetLocalePreference`.
    if (!mainWindow || currentWindow(event) !== mainWindow) {
      throw new Error('Only the main window can host workspace browser pages')
    }
    const { tabId, ...options } = payload as { tabId: string } & WorkspaceBrowserCreateOptions
    return getWorkspaceBrowserService().create(mainWindow, tabId, options)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserNavigate, (_event, payload) => {
    const { tabId, url } = payload as { tabId: string, url: string }
    return getWorkspaceBrowserService().navigate(tabId, url)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserShowMenu, (event, payload) => {
    if (!mainWindow || currentWindow(event) !== mainWindow || mainWindow.isDestroyed()) {
      throw new Error('Only the main window can open workspace browser menus')
    }
    const { tabId, ...options } = payload as { tabId: string } & WorkspaceBrowserMenuOptions
    const { width, height } = mainWindow.getContentBounds()
    const anchor = workspaceBrowserMenuPosition(options, mainWindow.webContents.getZoomFactor(), { width, height })
    return getWorkspaceBrowserService().showMenu(mainWindow, tabId, { ...options, ...anchor })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserGoBack, (_event, payload) =>
    getWorkspaceBrowserService().goBack((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserGoForward, (_event, payload) =>
    getWorkspaceBrowserService().goForward((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserReload, (_event, payload) => {
    const { tabId, ignoreCache } = payload as { tabId: string, ignoreCache?: boolean }
    return getWorkspaceBrowserService().reload(tabId, { ignoreCache })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserStop, (_event, payload) =>
    getWorkspaceBrowserService().stop((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserSetVisible, (_event, payload) => {
    const { tabId, visible } = payload as { tabId: string, visible: boolean }
    return getWorkspaceBrowserService().setVisible(tabId, visible)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserSetZoom, (_event, payload) => {
    const { tabId, factor } = payload as { tabId: string, factor: number }
    return getWorkspaceBrowserService().setZoom(tabId, factor)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserFind, (_event, payload) => {
    const { tabId, text, options } = payload as {
      tabId: string
      text: string
      options?: WorkspaceBrowserFindOptions
    }
    return getWorkspaceBrowserService().find(tabId, text, options)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserStopFind, (_event, payload) =>
    getWorkspaceBrowserService().stopFind((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserCapture, (_event, payload) => {
    const { tabId, kind } = payload as { tabId: string, kind: WorkspaceBrowserCaptureKind }
    return getWorkspaceBrowserService().capture(tabId, kind)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserMessage, (_event, payload) => {
    const { tabId, payload: message } = payload as { tabId: string, payload: unknown }
    return getWorkspaceBrowserService().message(tabId, message)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserPrintToPdf, (_event, payload) =>
    getWorkspaceBrowserService().printToPdf((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserClose, (_event, payload) =>
    getWorkspaceBrowserService().close((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.appModeGet, () => getAppMode(app))
  registerHandler(ELECTRON_IPC_CHANNELS.migrationPrepare, (_event, payload) => getDataMigration().prepare((payload as { targetDir: string }).targetDir))
  registerHandler(ELECTRON_IPC_CHANNELS.migrationOpenAiOauth, event => {
    const window = currentWindow(event)
    if (isQuitting) throw new Error('Desktop is unavailable')
    const locale = readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages())
    const text = openAiOauthDialogText[locale]
    return getDataMigration().prepareOpenAiOauth(async () => {
      const file = await openDialog(window, { title: text.choose, filters: [{ name: 'JSON', extensions: ['json'] }] })
      return !isQuitting && !window.isDestroyed() && typeof file === 'string' ? file : null
    }, async preview => {
      if (isQuitting || window.isDestroyed()) return false
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning', message: text.message,
        detail: `${preview.sourceDir}\n→ ${preview.targetDir}\n${formatBytes(preview.bytes)}\n\n${text.detail}`,
        buttons: [text.cancel, text.confirm], defaultId: 0, cancelId: 0, noLink: true,
      })
      return response === 1 && !isQuitting && !window.isDestroyed()
    })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.migrationImAdoption, event => {
    const window = currentWindow(event)
    if (isQuitting) throw new Error('Desktop is unavailable')
    const locale = readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages())
    const text = imAdoptionDialogText[locale]
    const { cancel, confirm } = openAiOauthDialogText[locale]
    return getDataMigration().prepareImAdoption(async () => {
      const files = await openDialog(window, { title: text.choose, multiple: true, filters: [{ name: 'JSON', extensions: ['json'] }] })
      return !isQuitting && !window.isDestroyed() && Array.isArray(files) ? files : null
    }, async (_preview, files) => {
      if (isQuitting || window.isDestroyed()) return false
      const moves = files.map(({ file, target, identity }) => `${file}\n→ ${target}\n${formatBytes(identity.size)}`).join('\n\n')
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning', message: text.message, detail: `${moves}\n\n${text.detail}`,
        buttons: [cancel, confirm], defaultId: 0, cancelId: 0, noLink: true,
      })
      return response === 1 && !isQuitting && !window.isDestroyed()
    })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.migrationWhatsAppAdoption, event => {
    const window = currentWindow(event)
    if (isQuitting) throw new Error('Desktop is unavailable')
    const locale = readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages())
    const text = whatsAppAdoptionDialogText[locale]
    const { cancel, confirm } = openAiOauthDialogText[locale]
    const pick = async (options: Parameters<typeof openDialog>[1]) => {
      if (isQuitting || window.isDestroyed()) return null
      const result = await openDialog(window, options)
      return !isQuitting && !window.isDestroyed() && typeof result === 'string' ? result : null
    }
    return getDataMigration().prepareWhatsAppAdoption(
      () => pick({ title: text.choose, directory: true }),
      () => pick({ title: text.config, filters: [{ name: 'JSON', extensions: ['json'] }] }),
      async (preview, configMove) => {
        if (isQuitting || window.isDestroyed()) return false
        const moves = `${preview.sourceDir}\n→ ${preview.targetDir}` + (configMove ? `\n\n${configMove.source}\n→ ${configMove.target}` : '')
        const { response } = await dialog.showMessageBox(window, {
          type: 'warning', message: text.message,
          detail: `${moves}\n${text.summary(preview.files, formatBytes(preview.bytes))}\n\n${text.detail}`,
          buttons: [cancel, confirm], defaultId: 0, cancelId: 0, noLink: true,
        })
        return response === 1 && !isQuitting && !window.isDestroyed()
      },
    )
  })
  registerHandler(ELECTRON_IPC_CHANNELS.migrationStart, (_event, payload) => getDataMigration().start((payload as { id: string }).id))
  registerHandler(ELECTRON_IPC_CHANNELS.migrationStatus, () => getDataMigration().status)
  registerHandler(ELECTRON_IPC_CHANNELS.migrationCancel, (_event, payload) => getDataMigration().cancel((payload as { id: string }).id))
  registerHandler(ELECTRON_IPC_CHANNELS.appModeSet, (_event, payload) => setAppMode(app, payload as Parameters<typeof setAppMode>[1]))
  registerHandler(ELECTRON_IPC_CHANNELS.appModePrepareRestart, () => getServerRuntime().stopAll(true))
  registerHandler(ELECTRON_IPC_CHANNELS.appModeRestart, restartDesktop)
  registerHandler(ELECTRON_IPC_CHANNELS.adaptersRestartSidecar, () => getServerRuntime().restartAdaptersSidecars())
  registerHandler(ELECTRON_IPC_CHANNELS.deepSeekHarnessGetStatus, event => {
    requireMainWindow(event)
    return getDeepSeekHarnessRuntime().getStatus()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.deepSeekHarnessStart, event => {
    requireMainWindow(event)
    return getDeepSeekHarnessRuntime().start()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.deepSeekHarnessStop, event => {
    requireMainWindow(event)
    return getDeepSeekHarnessRuntime().stop()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.deepSeekHarnessRestart, event => {
    requireMainWindow(event)
    return getDeepSeekHarnessRuntime().restart()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.deepSeekHarnessUpdate, event => {
    requireMainWindow(event)
    return getDeepSeekHarnessRuntime().update()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.deepSeekHarnessOpen, async event => {
    requireMainWindow(event)
    await openDeepSeekHarnessWindow()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.zoomSet, (event, payload) => {
    const window = currentWindow(event)
    window.webContents.setZoomFactor(normalizeZoomFactor(payload))
    // Electron pushes the embedder's zoom into every browser guest; app zoom
    // must not change the pages' own zoom.
    if (window === mainWindow) {
      workspaceBrowserService?.restorePageZoom()
      echoFlowLoginView.refreshBounds()
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.appearanceSetApplied, (_event, payload) => {
    if (!isAppliedAppearance(payload)) return
    lastAppliedAppearance = payload
    applyAppliedAppearance(payload, {
      app,
      // The pet window is deliberately transparent, so it stays out of this.
      windows: () => mainWindow ? [mainWindow] : [],
    })
  })
}

async function createMainWindow() {
  const hiddenLogin = !mainWindowRequested && launchAtLogin.shouldHide(process.argv, !!trayController)
  const restoredState = readWindowState(app, screen.getAllDisplays())
  const bounds = windowOptionsFromState(restoredState)
  const identityPaths = { desktopRoot: appRoot(), resourcesPath: process.resourcesPath }
  mainWindow = new BrowserWindow({
    ...bounds,
    icon: resolveWindowsWindowIcon(identityPaths),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    // Painted before the renderer produces its first frame; without it a
    // dark-theme user gets a white flash on every launch.
    backgroundColor: resolveStartupWindowBackground(),
    ...windowChromeOptionsForPlatform(process.platform),
    webPreferences: {
      preload: preloadPath(),
      additionalArguments: launchAtLogin.supported ? ['--echoflow-supports-login-item'] : [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Only for the workspace browser, whose pages must be composited with
      // the DOM. Every attach is decided by the guest policy installed below.
      webviewTag: true,
    },
  })
  applyWindowsTaskbarIdentity(mainWindow, {
    ...identityPaths,
    isPackaged: app.isPackaged,
    executablePath: process.execPath,
  })
  // Before any guest can exist: its session denies OS permissions, and its
  // preferences are replaced with the sandboxed set the policy pins.
  installWorkspaceBrowserGuestPolicy(mainWindow.webContents, { preload: previewPreloadPath(), session: workspaceBrowserSession() })
  configureLocalServerRequestAuth(
    mainWindow.webContents.session.webRequest,
    resolveMainRendererServerAccess,
    details => isAllowlistedMainRendererMediaRequest(
      details,
      mainWindow!.webContents.id,
    ),
  )
  // Audio capture (dictation) is limited to application windows showing the app
  // entry: the main window and the detached trace window, which renders the same
  // chat input. Preview and workspace pages use their own partitions. Other
  // permissions stay as before.
  installMicrophonePermissions(mainWindow.webContents.session, {
    isAppContents: contents => {
      const owner = BrowserWindow.fromWebContents(contents)
      return !!owner && !owner.isDestroyed()
    },
    isAppUrl: createRendererUrlMatcher(rendererEntry()),
    systemPreferences,
  })
  installMainWindowNavigationGuards(mainWindow.webContents, {
    openExternal: openExternalUrl,
    rendererEntry: rendererEntry(),
  })
  installPreventSleepLifecycle(mainWindow.webContents, preventSleepService)
  installIdlePowerLifecycle(mainWindow.webContents, () => idlePowerService, () => { idlePowerRendererGeneration += 1 })
  await installRendererContextMenu(
    mainWindow,
    () => readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages()),
  )
  mainWindow.webContents.on('render-process-gone', () => antigravityCli.cancelLogin())
  mainWindow.webContents.once('destroyed', () => antigravityCli.cancelLogin())
  const browserOwner = mainWindow
  const browserContents = browserOwner.webContents
  const clearBadge = () => {
    if (mainWindow === browserOwner) setNotificationBadge(app, browserOwner, nativeImage, 0)
  }
  browserContents.on('render-process-gone', clearBadge)
  browserContents.once('destroyed', clearBadge)
  const releaseRemoteHost = () => { if (mainWindow === browserOwner) remoteHosts?.reset() }
  browserContents.on('render-process-gone', releaseRemoteHost)
  browserContents.once('destroyed', releaseRemoteHost)
  const automation = new WorkspaceBrowserAutomation(
    mainWindow, getWorkspaceBrowserService(), activeWorkspaceBrowserUrl,
    event => browserContents.send(ELECTRON_EVENT_CHANNELS.workspaceBrowserAutomation, event),
    ready => reportBrowserAvailability?.(ready),
  )
  workspaceBrowserAutomation = automation
  const resetWorkspaceBrowser = () => {
    if (workspaceBrowserAutomation !== automation) return
    automation.reset()
    workspaceBrowserService?.closeAll()
  }
  browserContents.on('render-process-gone', resetWorkspaceBrowser)
  browserContents.once('destroyed', () => {
    resetWorkspaceBrowser()
    if (workspaceBrowserAutomation === automation) workspaceBrowserAutomation = undefined
  })
  installPreviewCleanupOnRendererNavigation(mainWindow.webContents, () => {
    clearBadge()
    releaseRemoteHost()
    antigravityCli.cancelLogin()
    previewService?.close()
    // A renderer reload discards every workspace tab, so the pages behind them
    // have to go too rather than linger as orphaned webContents.
    resetWorkspaceBrowser()
  })

  installWindowLifecycle({
    app,
    window: mainWindow,
    shouldQuit: () => isQuitting || (process.platform !== 'darwin' && !trayController),
  })
  installFullScreenKey(mainWindow, process.platform)
  installWindowsDragRefresh(mainWindow)

  const window = mainWindow
  window.once('closed', () => {
    if (mainWindow !== window) return
    mainWindow = null
    if (!isQuitting && process.platform !== 'darwin' && !trayController) app.quit()
  })
  const diagnosticsFile = electronHostDiagnosticsFile(process.env)
  const recordRendererDiagnostic = (detail: string) => {
    const sanitized = sanitizeHostDiagnostic(detail)
    appendHostDiagnostic(diagnosticsFile, `[renderer] ${sanitized}`)
    return sanitized
  }

  window.on('resize', () => {
    if (window.isDestroyed()) return
    window.webContents.send(ELECTRON_EVENT_CHANNELS.windowResized)
  })
  installRendererLifecycle({
    window,
    isQuitting: () => isQuitting,
    recordDiagnostic: recordRendererDiagnostic,
    writeSnapshot: reason => writeWindowSmokeSnapshot(window, reason),
    onRendererProcessGone: detail => {
      console.error(`[desktop] Electron renderer process exited: ${detail}`)
    },
    onRecoveryExhausted: detail => {
      console.error(`[desktop] Electron renderer recovery exhausted: ${detail}`)
      void showRendererRecoveryFailure({ window, isQuitting: () => isQuitting, dialog, app: { relaunch: () => relaunchDesktop(), quit: () => app.quit() }, detail })
        .catch(error => recordRendererDiagnostic(`[recovery-dialog-failed] ${String(error)}`))
    },
  })
  writeWindowSmokeSnapshot(mainWindow, 'after-create')

  await loadAndRevealMainWindow({
    load: () => loadRendererEntry(mainWindow!),
    stayHidden: () => hiddenLogin && !mainWindowRequested && !window.isDestroyed() && !window.isVisible(),
    beforeReveal: () => {
      if (!isQuitting && !window.isDestroyed()) restoreWindowMaximized(window, restoredState)
    },
    reveal: () => { if (!isQuitting) showMainWindow(window, app) },
    onLoadFailure: (error) => {
      const detail = sanitizeHostDiagnostic(error instanceof Error ? error.message : String(error))
      console.error(`[desktop] failed to load Electron renderer: ${detail}`)
      writeWindowSmokeSnapshot(mainWindow, 'renderer-load-failed')
      dialog.showErrorBox(
        '启动错误 / Startup Error',
        `桌面界面加载失败，请重启应用。如果问题持续存在，请附上诊断日志反馈。\n\nThe desktop interface could not be loaded. Restart the app and include diagnostics when reporting the problem.\n\n${detail}`,
      )
    },
  })
  if (hiddenLogin && !window.isDestroyed() && !window.isVisible()) {
    window.once('show', () => restoreWindowMaximized(window, restoredState))
  }
  writeWindowSmokeSnapshot(mainWindow, 'after-final-show')
}

if (!acquireSingleInstanceLock(app, () => mainWindow, url => deepLinkHandler.handle(url))) {
  process.exit(0)
}
app.on('second-instance', () => { mainWindowRequested = true })

if (process.defaultApp) {
  if (process.argv.length >= 2 && process.argv[1]) {
    app.setAsDefaultProtocolClient('echoflowcode', process.execPath, [path.resolve(process.argv[1])])
  }
} else {
  app.setAsDefaultProtocolClient('echoflowcode')
}
app.on('open-url', (event, url) => {
  event.preventDefault()
  deepLinkHandler.handle(url)
  requestMainWindow()
})
const deepLinkUrl = extractDeepLinkFromArgs(process.argv)
if (deepLinkUrl) {
  mainWindowRequested = true
  deepLinkHandler.handle(deepLinkUrl)
}

const disposeBrowserSidecar = installWorkspaceBrowserSidecar((channel, hostId) => {
  const binding = bindWorkspaceBrowserChannel(channel, async (owner, signal, changed) => {
    // The sidecar starts before the main window and can survive renderer reloads.
    if (!workspaceBrowserAutomation) throw new Error('Workspace browser unavailable')
    return workspaceBrowserAutomation.driver(owner, signal, changed)
  }, owner => owner.hostId === hostId && !!activeWorkspaceBrowserUrl(), workspaceBrowserAutomation?.available ?? false)
  if (channel.signal.aborted) return
  reportBrowserAvailability = binding.setAvailable
  channel.signal.addEventListener('abort', () => {
    if (reportBrowserAvailability === binding.setAvailable) reportBrowserAvailability = undefined
  }, { once: true })
})
app.once('will-quit', disposeBrowserSidecar)
app.once('will-quit', installAntigravityRuntime(() => antigravityCli.refreshRuntime()))
app.once('will-quit', installRemoteImHost(async () => {
  if (isQuitting || dataMigration?.running || areStorageWritesFrozen() || !serverRuntime?.getActiveServerUrl()) {
    throw new Error('IM host unavailable')
  }
  await serverRuntime.restartAdaptersSidecars()
}))

registerIpcHandlers()

app.whenReady().then(async () => {
  applyWindowsAppUserModelId(app)
  let starting = true
  app.on('activate', () => {
    if (isQuitting) return
    requestMainWindow()
    if (!starting && !mainWindow) void createMainWindow()
  })
  powerMonitor.on('suspend', () => idlePowerService?.stop())
  powerMonitor.on('resume', () => { if (!isQuitting) idlePowerService?.start() })
  powerMonitor.on('lock-screen', () => { if (idlePowerService?.getState().countdown) idlePowerService.cancel('user-activity') })
  installSystemAppearanceWatch()
  screen.on('display-metrics-changed', (_event, _display, changedMetrics) => {
    if (changedMetrics.includes('scaleFactor') || changedMetrics.includes('bounds')) {
      previewService?.refreshBounds()
    }
  })
  // The site refuses a session used from any client but the one that created
  // it, so session calls leave through Chromium instead of the server's fetch.
  // It must start before the server sidecar so the child inherits the address.
  try {
    siteNetworkBridge = await startSiteNetworkBridge({
      token: randomBytes(32).toString('base64url'),
      allowedOrigins: [ECHOFLOW_LOGIN_PROFILES.main.origin, ECHOFLOW_LOGIN_PROFILES.dedicated.origin],
      forward: (url, init) => {
        const endpoint = new URL(url).origin === ECHOFLOW_LOGIN_PROFILES.dedicated.origin ? 'dedicated' : 'main'
        return session.fromPartition(ECHOFLOW_LOGIN_PROFILES[endpoint].partition).fetch(url, init)
      },
    })
      serverSidecarEnv.ECHOFLOW_SITE_NETWORK_BRIDGE_URL = siteNetworkBridge.url
      serverSidecarEnv.ECHOFLOW_SITE_NETWORK_BRIDGE_TOKEN = siteNetworkBridge.token
  } catch (error) {
    console.error('[desktop] failed to start the site network bridge', error)
  }
  try {
    if (getRemoteHosts().activeId === 'local' || getPublicAccessManager().getStatus().autoStart) {
      try {
        const swept = killOrphanSidecars(unpackedRoot())
        if (swept > 0) console.log(`[desktop] terminated ${swept} orphaned sidecar process(es) before server start`)
      } catch (cleanupError) {
        console.error('[desktop] orphan sidecar cleanup failed before server start', cleanupError)
      }
      await getServerRuntime().startServer()
    }
  } catch (error) {
    console.error('[desktop] failed to start Electron server sidecar', error)
  }
  await installApplicationMenu(app, () => mainWindow, process.platform, nativeMenuNavigation.navigate)
  if (shouldInstallTray(process.platform)) {
    trayController = await installTray({
      desktopRoot: appRoot(),
      locale: readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages()),
      serviceStatus: trayServiceStatus,
      openSettings: () => nativeMenuNavigation.navigate('settings'),
      openMobileConnection: () => nativeMenuNavigation.navigate('mobile-connection'),
      show: requestMainWindow,
      quit: () => {
        isQuitting = true
        app.quit()
      },
    }).catch(error => {
      console.error('[desktop] failed to create Electron tray', error)
      return null
    })
    trayController?.update({ serviceStatus: trayServiceStatus })
  }
  await createMainWindow()
  starting = false
  scheduleNotificationSmoke({
    env: process.env,
    NotificationClass: Notification,
    onAction: emitNotificationAction,
  })

  // A saved tunnel can wait on cloudflared and public network verification.
  // Finish local startup first so its settings and stop controls stay available.
  if (!isQuitting) void getPublicAccessManager().restore().catch(() => {})
})

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') app.quit()
})

app.on('before-quit', event => {
  isQuitting = true
  if (dataMigration?.running) {
    event.preventDefault()
    dataMigration.cancelActive()
    void dataMigration.wait().then(() => app.quit())
    return
  }
  if (quitCleanupFinished) return
  event.preventDefault()
  if (quitCleanupStarted) return
  quitCleanupStarted = true
  const cleanupSteps = {
    preventSleep: () => preventSleepService.dispose(),
    idlePower: () => idlePowerService?.dispose(),
    window: () => { if (mainWindow) saveWindowState(app, mainWindow) },
    tray: () => { trayController?.dispose() },
    terminal: () => { terminalService?.killAll() },
    antigravity: () => antigravityCli.dispose(),
    preview: () => { previewService?.close() },
    workspaceBrowser: () => { workspaceBrowserService?.closeAll() },
    remoteHosts: () => remoteHosts?.reset(),
    pet: () => { petWindowController?.dispose() },
    deepSeekHarness: () => {
      deepSeekHarnessWindow?.close()
      deepSeekHarnessWindow = null
    },
    siteNetworkBridge: () => {
      siteNetworkBridge?.close()
      siteNetworkBridge = null
    },
  }
  // A destroyed native view or PTY can throw during cleanup. Keep going so a
  // failed resource cannot leave every later quit blocked by cleanupStarted.
  for (const [resource, cleanup] of Object.entries(cleanupSteps)) {
    try {
      cleanup()
    } catch (error) {
      console.error(`[desktop] ${resource} cleanup failed during quit`, error)
    }
  }
  trayController = null
  petWindowController = null
  // Keep Electron (and the server's stdout/stderr pipes) alive until the server
  // has waited for its CLI children to finish their graceful cleanup. The CLI
  // owns the launchd-reparented Computer Use helper, so exiting the host first
  // can strand its active turn across an immediate app restart.
  void (async () => {
    try {
      // Phones get a closed direct connection instead of a dead one. The host
      // bounds its own goodbye, and the tunnel shuts down meanwhile.
      const directConnectionsClosed = (async () => {
        try {
          await p2pTerminator?.dispose()
        } catch {
          console.error('[desktop] direct connection cleanup failed during quit')
        }
      })()
      try {
        await publicAccessManager?.dispose()
      } catch {
        // Provider errors may contain credentials. A tunnel cleanup failure
        // must never bypass the sidecar's graceful shutdown.
        console.error('[desktop] public access cleanup failed during quit')
      }
      await directConnectionsClosed
      await getServerRuntime().stopAllAndWait()
    } catch (error) {
      console.error('[desktop] graceful server shutdown failed', error)
    } finally {
      try {
        const swept = killOrphanSidecars(unpackedRoot())
        if (swept > 0) console.log(`[desktop] terminated ${swept} orphaned sidecar process(es) during quit`)
      } catch (cleanupError) {
        console.error('[desktop] orphan sidecar cleanup failed during quit', cleanupError)
      }
      quitCleanupFinished = true
      app.quit()
    }
  })()
})
