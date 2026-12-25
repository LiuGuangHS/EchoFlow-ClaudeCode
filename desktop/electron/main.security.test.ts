import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { ScriptTarget, transpile } from 'typescript'
import { runInNewContext } from 'node:vm'
import { ELECTRON_IPC_CHANNELS } from './ipc/channels'
import { describe, expect, it, vi } from 'vitest'
import {
  configureLocalServerRequestAuth,
  configurePreviewSessionPermissions,
  createPreviewSessionPartition,
  isAllowlistedMainRendererMediaRequest,
} from './services/previewSession'
import { applyWorkspaceBrowserAttachPolicy } from './services/workspaceBrowserGuest'
import {
  WORKSPACE_BROWSER_INITIAL_SRC,
  WORKSPACE_BROWSER_PARTITION,
} from '../src/lib/workspace/browserGuestContract'

const desktopRoot = existsSync(path.resolve(process.cwd(), 'electron', 'main.ts'))
  ? process.cwd()
  : path.resolve(process.cwd(), 'desktop')
const mainSource = readFileSync(path.join(desktopRoot, 'electron', 'main.ts'), 'utf8')
const previewServiceSource = mainSource.slice(
  mainSource.indexOf('function getPreviewService()'),
  mainSource.indexOf('function getPetWindowController()'),
)
const mainWindowSource = mainSource.slice(
  mainSource.indexOf('async function createMainWindow()'),
  mainSource.indexOf('if (!acquireSingleInstanceLock'),
)
// The workspace browser is the app's *second* host for arbitrary remote pages,
// and it sits after the pet controller, so neither slice above covers it. It
// needs its own, or the boundary it relies on could be undone silently.
const workspaceBrowserServiceSource = mainSource.slice(
  mainSource.indexOf('function getWorkspaceBrowserService()'),
  mainSource.indexOf('function registerIpcHandlers('),
)

describe('Electron preview security boundary', () => {
  it('publishes Antigravity identity changes and reads a fresh runtime snapshot for each server', () => {
    const cli = mainSource.slice(mainSource.indexOf('const antigravityCli = new AntigravityCli('), mainSource.indexOf('let deepSeekHarnessWindow'))
    const install = mainSource.match(/^app\.once\('will-quit', installAntigravityRuntime\(.*$/m)?.[0]
    expect(install).toBeDefined()
    const refreshRuntime = vi.fn().mockReturnValueOnce({ epoch: 1 }).mockReturnValueOnce({ epoch: 2 })
    const dispose = vi.fn()
    const context = {
      app: { getVersion: () => 'fixture', once: vi.fn() }, openExternalUrl: vi.fn(),
      publishAntigravityRuntime: vi.fn(),
      AntigravityCli: vi.fn(function (_options: unknown) { return { refreshRuntime } }),
      installAntigravityRuntime: vi.fn((_source: () => unknown) => dispose),
    }
    runInNewContext(cli + '\n' + install, context)
    expect(context.AntigravityCli).toHaveBeenCalledWith(expect.objectContaining({ onIdentityChange: context.publishAntigravityRuntime }))
    const source = context.installAntigravityRuntime.mock.calls[0]![0]
    expect(source()).toEqual({ epoch: 1 })
    expect(source()).toEqual({ epoch: 2 })
    expect(context.app.once).toHaveBeenCalledWith('will-quit', dispose)
  })
  it('keeps packaged login and application badge actions on the live main frame', () => {
    const start = mainSource.indexOf('function desktopSettingsWindow(')
    const handlers = mainSource.indexOf('registerHandler(ELECTRON_IPC_CHANNELS.runtimeGetLaunchAtLogin,')
    const source = mainSource.slice(start, mainSource.indexOf('function registerHandler', start)) +
      mainSource.slice(handlers, mainSource.indexOf('registerHandler(ELECTRON_IPC_CHANNELS.powerGetIdleActionState', handlers))
    const registered = new Map<string, (event: unknown, payload?: unknown) => unknown>()
    const mainFrame = {}
    const sender = { mainFrame }
    const context = {
      app: {}, nativeImage: {}, mainWindow: { webContents: sender, isDestroyed: () => false }, isQuitting: false,
      launchAtLogin: { get: vi.fn(), set: vi.fn() }, setNotificationBadge: vi.fn(), ELECTRON_IPC_CHANNELS,
      registerHandler: registered.set.bind(registered),
    }
    runInNewContext(transpile(source, { target: ScriptTarget.ES2022 }), context)
    expect(registered.size).toBe(3)
    for (const call of registered.values()) {
      expect(() => call({ sender: { mainFrame }, senderFrame: mainFrame })).toThrow('Main desktop frame')
      expect(() => call({ sender, senderFrame: {} })).toThrow('Main desktop frame')
      context.isQuitting = true
      expect(() => call({ sender, senderFrame: mainFrame })).toThrow('Main desktop frame')
      context.isQuitting = false
    }
    const event = { sender, senderFrame: mainFrame }
    const settings = { enabled: true, hidden: true }
    registered.get(ELECTRON_IPC_CHANNELS.runtimeGetLaunchAtLogin)!(event)
    registered.get(ELECTRON_IPC_CHANNELS.runtimeSetLaunchAtLogin)!(event, settings)
    registered.get(ELECTRON_IPC_CHANNELS.notificationSetBadgeCount)!(event, 4)
    expect(context.launchAtLogin.get).toHaveBeenCalledOnce()
    expect(context.launchAtLogin.set).toHaveBeenCalledTimes(1)
    expect(context.launchAtLogin.set).toHaveBeenCalledWith(settings)
    expect(context.setNotificationBadge).toHaveBeenCalledTimes(1)
    expect(context.setNotificationBadge).toHaveBeenCalledWith(context.app, context.mainWindow, context.nativeImage, 4)
  })

  it('rejects a still-running local sidecar as an automation target after switching to a remote workspace', () => {
    const context = {
      isQuitting: false, dataMigration: null, areStorageWritesFrozen: () => false, remoteHosts: { activeId: 'local' },
      mainWindow: { isDestroyed: () => false, webContents: { isDestroyed: () => false } },
      serverRuntime: { getActiveServerUrl: () => 'http://127.0.0.1:1' },
    }
    const source = mainSource.slice(mainSource.indexOf('function activeWorkspaceBrowserUrl()'), mainSource.indexOf('function workspaceBrowserDownloadsDir()'))
    const active = runInNewContext(source + '\nactiveWorkspaceBrowserUrl', context)
    expect(active()).toBe('http://127.0.0.1:1')
    context.remoteHosts.activeId = 'remote'
    expect(active()).toBeNull()
  })
  it('blocks unsafe startup without offering alternate profile selection', () => {
    expect(mainSource.startsWith("import './storageBootstrap'")).toBe(true)
    const bootstrap = readFileSync(path.join(desktopRoot, 'electron/storageBootstrap.ts'), 'utf8')
    const failure = bootstrap.slice(bootstrap.indexOf('} catch (error) {'))
    const events: string[] = []
    runInNewContext('try { throw new Error("migration blocked") ' + failure, {
      writeWindowSmokeSnapshot: (_window: null, reason: string) => {
        events.push(reason)
        throw new Error('unwritable smoke log')
      },
      dialog: { showErrorBox: (_title: string, message: string) => events.push(message) },
      app: { exit: (code: number) => events.push(`app:${code}`) },
      process: { exit: (code: number) => events.push(`process:${code}`) },
    })
    expect(events).toEqual(['storage-bootstrap: migration blocked', 'migration blocked', 'app:1', 'process:1'])
    expect(failure).toContain('dialog.showErrorBox(')
    expect(failure).toContain('app.exit(1)')
    expect(failure).toContain('process.exit(1)')
    expect(failure).not.toContain('showMessageBox')
    expect(failure).not.toContain('relaunch')
    expect(bootstrap).not.toContain('BrowserWindow')
    expect(bootstrap).not.toContain('prepareProfileRecovery')
    expect(bootstrap).not.toContain('tmpdir')
    const ready = mainSource.slice(mainSource.indexOf('app.whenReady().then(async () => {'))
    expect(ready).not.toContain('getDataMigration().recover()')
    expect(ready).not.toContain('failValidation()')
  })
  it('wires native navigation through the main-frame-only queue and current tray state', () => {
    const navigationHandler = mainSource.slice(
      mainSource.indexOf('registerHandler(ELECTRON_IPC_CHANNELS.windowTakeNativeMenuNavigation'),
      mainSource.indexOf('registerHandler(ELECTRON_IPC_CHANNELS.echoFlowLoginOpen'),
    )
    expect(navigationHandler).toContain('requireMainWindow(event)')
    expect(navigationHandler).toContain('event.senderFrame !== event.sender.mainFrame')
    expect(navigationHandler).toContain('return nativeMenuNavigation.take()')
    expect(mainSource).toContain("openSettings: () => nativeMenuNavigation.navigate('settings')")
    expect(mainSource).toContain("openMobileConnection: () => nativeMenuNavigation.navigate('mobile-connection')")
    expect(mainSource).toContain('process.platform, nativeMenuNavigation.navigate)')
    expect(mainSource).toContain("onServerReady: () => {\n      updateTrayServiceStatus('ready')")
    expect(mainSource).toContain("onServerUnavailable: () => {\n      updateTrayServiceStatus('unavailable')")
    expect(mainSource).toContain('function broadcastLocaleChanged(locale: Locale) {\n  trayController?.update({ locale })')
    expect(mainSource).toContain('trayController?.update({ serviceStatus: trayServiceStatus })')
  })
  it('restricts public access management to the main desktop frame', () => {
    expect(mainSource).toContain("channel.startsWith('desktop:public-access:')")
    expect(mainSource).toContain('senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame')
  })

  it('does not give the pet preload the desktop master access token', () => {
    const petPreloadSource = readFileSync(path.join(desktopRoot, 'electron', 'pet-preload.ts'), 'utf8')

    expect(petPreloadSource).toContain('runtimeGetPetAccessToken')
    expect(petPreloadSource).not.toContain('runtimeGetLocalAccessToken')
    expect(mainSource).toContain('resolvePetServerAccess')
  })

  it('uses a fresh in-memory session partition for every remote preview', () => {
    const firstPartition = createPreviewSessionPartition()
    const secondPartition = createPreviewSessionPartition()

    expect(firstPartition.startsWith('agentmates-preview-')).toBe(true)
    expect(firstPartition.startsWith('persist:')).toBe(false)
    expect(secondPartition).not.toBe(firstPartition)
    expect(mainSource).toContain('partition: createPreviewSessionPartition()')
  })

  it('does not authenticate preview resources and only enables the main media allowlist', () => {
    expect(previewServiceSource).not.toContain('configureLocalServerRequestAuth')
    expect(previewServiceSource).not.toContain('resolveLocalServerAccess')
    expect(mainWindowSource).toContain('configureLocalServerRequestAuth')
    expect(mainWindowSource).toContain('isAllowlistedMainRendererMediaRequest')
  })

  it('keeps the local access token away from the workspace browser', () => {
    // These pages load whatever the user types into an address bar. Attaching
    // the desktop's local token to their loopback requests would hand the local
    // API to any site they visit.
    // Matched as a *call*, not as a word: the source deliberately names the
    // helper in a comment explaining why it is absent, and a bare substring
    // check would read that explanation as the thing it forbids.
    expect(workspaceBrowserServiceSource).not.toMatch(/configureLocalServerRequestAuth\s*\(/)
    expect(workspaceBrowserServiceSource).not.toMatch(/resolveLocalServerAccess\s*\(/)
  })

  it('isolates the workspace browser from the renderer session', () => {
    // A shared *persistent* partition is deliberate — one browsing profile for
    // the user — but it must never be the renderer's own session, which is
    // where the local token is injected.
    expect(workspaceBrowserServiceSource).toContain("resolveWorkspaceBrowserPartition(app.getPath('sessionData'))")
    expect(workspaceBrowserServiceSource).not.toContain('defaultSession')
    expect(workspaceBrowserServiceSource).toContain('configurePreviewSessionPermissions')
  })

  it('locks workspace browser sandboxing on', () => {
    // Pages are `<webview>` guests now; their preferences are pinned by the
    // attach policy, which the main window must install.
    const preferences: Record<string, unknown> = { sandbox: false, contextIsolation: false, nodeIntegration: true }
    expect(applyWorkspaceBrowserAttachPolicy(preferences, {
      partition: WORKSPACE_BROWSER_PARTITION,
      src: WORKSPACE_BROWSER_INITIAL_SRC,
    }, { preload: '/preview-preload.cjs', session: {} })).toBe(true)
    expect(preferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false })
    expect(mainWindowSource).toContain('installWorkspaceBrowserGuestPolicy(mainWindow.webContents')
  })

  it('lets only the main window host workspace browser pages', () => {
    // The service keeps one parent window. Trace and pet windows load the same
    // preload, so without this a secondary window could adopt every page and
    // strand it as an unremovable child of the main window.
    const createHandler = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.workspaceBrowserCreate'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.workspaceBrowserNavigate'),
    )
    expect(createHandler).toContain('currentWindow(event) !== mainWindow')
  })

  it.each([
    ['open-target icon', 'GET', 'image', 'http://127.0.0.1:49321/api/open-targets/icons/cursor'],
    ['profile avatar', 'GET', 'image', 'http://127.0.0.1:49321/api/desktop-ui/preferences/profile/avatar?v=1'],
    ['path attachment', 'GET', 'image', 'http://127.0.0.1:49321/api/filesystem/file?path=%2Ftmp%2Fimage.png'],
    ['workspace image', 'GET', 'image', 'http://127.0.0.1:49321/preview-fs/session/image.png'],
    ['workspace video range', 'GET', 'media', 'http://127.0.0.1:49321/preview-fs/session/video.mp4'],
  ])('allows the main renderer %s request', (_name, method, resourceType, url) => {
    expect(isAllowlistedMainRendererMediaRequest({
      method,
      resourceType,
      url,
      webContentsId: 42,
    }, 42)).toBe(true)
  })

  it('keeps the local access token away from the workspace browser', () => {
    // These pages load whatever the user types into an address bar. Attaching
    // the desktop's local token to their loopback requests would hand the local
    // API to any site they visit.
    // Matched as a *call*, not as a word: the source deliberately names the
    // helper in a comment explaining why it is absent, and a bare substring
    // check would read that explanation as the thing it forbids.
    expect(workspaceBrowserServiceSource).not.toMatch(/configureLocalServerRequestAuth\s*\(/)
    expect(workspaceBrowserServiceSource).not.toMatch(/resolveLocalServerAccess\s*\(/)
  })

  it('isolates the workspace browser from the renderer session', () => {
    // A shared *persistent* partition is deliberate — one browsing profile for
    // the user — but it must never be the renderer's own session, which is
    // where the local token is injected.
    expect(workspaceBrowserServiceSource).toContain("resolveWorkspaceBrowserPartition(app.getPath('sessionData'))")
    expect(workspaceBrowserServiceSource).not.toContain('defaultSession')
    expect(workspaceBrowserServiceSource).toContain('configurePreviewSessionPermissions')
  })

  it('locks workspace browser sandboxing on', () => {
    // Pages are `<webview>` guests now; their preferences are pinned by the
    // attach policy, which the main window must install.
    const preferences: Record<string, unknown> = { sandbox: false, contextIsolation: false, nodeIntegration: true }
    expect(applyWorkspaceBrowserAttachPolicy(preferences, {
      partition: WORKSPACE_BROWSER_PARTITION,
      src: WORKSPACE_BROWSER_INITIAL_SRC,
    }, { preload: '/preview-preload.cjs', session: {} })).toBe(true)
    expect(preferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false })
    expect(mainWindowSource).toContain('installWorkspaceBrowserGuestPolicy(mainWindow.webContents')
  })

  it('lets only the main window host workspace browser pages', () => {
    // The service keeps one parent window. Trace and pet windows load the same
    // preload, so without this a secondary window could adopt every page and
    // strand it as an unremovable child of the main window.
    const createHandler = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.workspaceBrowserCreate'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.workspaceBrowserNavigate'),
    )
    expect(createHandler).toContain('currentWindow(event) !== mainWindow')
  })

  it.each([
    ['privileged API image probe', 'GET', 'image', 'http://127.0.0.1:49321/api/sessions'],
    ['allowlisted path through fetch', 'GET', 'xhr', 'http://127.0.0.1:49321/api/open-targets/icons/cursor'],
    ['allowlisted path with mutation', 'POST', 'image', 'http://127.0.0.1:49321/api/filesystem/file?path=%2Ftmp%2Fimage.png'],
  ])('rejects the main renderer %s request', (_name, method, resourceType, url) => {
    expect(isAllowlistedMainRendererMediaRequest({
      method,
      resourceType,
      url,
      webContentsId: 42,
    }, 42)).toBe(false)
  })

  it('rejects allowlisted media from another web contents in the default session', () => {
    expect(isAllowlistedMainRendererMediaRequest({
      method: 'GET',
      resourceType: 'image',
      url: 'http://127.0.0.1:49321/api/open-targets/icons/cursor',
      webContentsId: 99,
    }, 42)).toBe(false)
  })

  it('injects the desktop token only for allowlisted media and preserves range headers', () => {
    let beforeSendHeaders: ((details: {
      method: string
      resourceType: string
      url: string
      webContentsId: number
      requestHeaders: Record<string, string>
    }, callback: (response: { requestHeaders: Record<string, string> }) => void) => void) | undefined
    const webRequest = {
      onBeforeSendHeaders(handler: typeof beforeSendHeaders) {
        beforeSendHeaders = handler
      },
    }

    configureLocalServerRequestAuth(
      webRequest as never,
      () => ({
        serverUrl: 'http://127.0.0.1:49321',
        token: 'desktop-local-token',
      }),
      details => isAllowlistedMainRendererMediaRequest(details, 42),
    )

    const videoCallback = vi.fn()
    beforeSendHeaders?.({
      method: 'GET',
      resourceType: 'media',
      url: 'http://127.0.0.1:49321/preview-fs/session/video.mp4',
      webContentsId: 42,
      requestHeaders: { Accept: 'video/*', Range: 'bytes=0-1023' },
    }, videoCallback)
    expect(videoCallback).toHaveBeenCalledWith({
      requestHeaders: {
        Accept: 'video/*',
        Range: 'bytes=0-1023',
        Authorization: 'Bearer desktop-local-token',
      },
    })

    for (const details of [
      {
        method: 'GET',
        resourceType: 'image',
        url: 'http://127.0.0.1:49321/api/sessions',
        webContentsId: 42,
      },
      {
        method: 'GET',
        resourceType: 'xhr',
        url: 'http://127.0.0.1:49321/api/open-targets/icons/cursor',
        webContentsId: 42,
      },
      {
        method: 'GET',
        resourceType: 'image',
        url: 'https://example.com/api/open-targets/icons/cursor',
        webContentsId: 42,
      },
      {
        method: 'GET',
        resourceType: 'image',
        url: 'http://127.0.0.1:49321/api/open-targets/icons/cursor',
        webContentsId: 99,
      },
    ]) {
      const callback = vi.fn()
      beforeSendHeaders?.({
        ...details,
        requestHeaders: { Accept: '*/*' },
      }, callback)
      expect(callback).toHaveBeenCalledWith({
        requestHeaders: { Accept: '*/*' },
      })
    }
  })

  it('denies preview permission checks and requests by default', () => {
    const handlers: {
      check?: (...args: unknown[]) => boolean
      request?: (...args: unknown[]) => void
      beforeSendHeaders?: (...args: unknown[]) => void
    } = {}
    const session = {
      setPermissionCheckHandler(handler: (...args: unknown[]) => boolean) {
        handlers.check = handler
      },
      setPermissionRequestHandler(handler: (...args: unknown[]) => void) {
        handlers.request = handler
      },
      webRequest: {
        onBeforeSendHeaders(handler: (...args: unknown[]) => void) {
          handlers.beforeSendHeaders = handler
        },
      },
    }

    configurePreviewSessionPermissions(session as never)
    configureLocalServerRequestAuth(session.webRequest as never, () => ({
      serverUrl: 'http://127.0.0.1:49321',
      token: 'preview-local-token',
    }))

    expect(handlers.check?.()).toBe(false)
    const callback = (allowed: boolean) => expect(allowed).toBe(false)
    handlers.request?.(null, 'media', callback)
    expect(mainSource).toContain('configurePreviewSessionPermissions(view.webContents.session)')

    const localCallback = vi.fn()
    handlers.beforeSendHeaders?.({
      url: 'http://127.0.0.1:49321/preview-fs/session/index.css',
      requestHeaders: { Accept: 'text/css' },
    }, localCallback)
    expect(localCallback).toHaveBeenCalledWith({
      requestHeaders: {
        Accept: 'text/css',
        Authorization: 'Bearer preview-local-token',
      },
    })

    const remoteCallback = vi.fn()
    handlers.beforeSendHeaders?.({
      url: 'https://example.com/app.js',
      requestHeaders: { Accept: '*/*' },
    }, remoteCallback)
    expect(remoteCallback).toHaveBeenCalledWith({ requestHeaders: { Accept: '*/*' } })
  })
})
