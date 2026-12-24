import { describe, expect, it, vi } from 'vitest'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { CancellationError } from 'builder-util-runtime'
import { DesktopNsisUpdater, ElectronUpdaterService, normalizeUpdateInfo, sanitizeUpdaterDiagnostic, updaterSessionProxyConfig, type ElectronUpdaterLike } from './updater'
import { DIRECT_GITHUB_RELEASE_FEED_URL, resolveUpdateFeedConfig } from './updateFeed'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fakeUpdater(): ElectronUpdaterLike & {
  emitProgress(progress: { transferred?: number, total?: number }): void
  emitError(error: unknown): void
  errorListenerCount(): number
  checkForUpdates: ReturnType<typeof vi.fn>
  downloadUpdate: ReturnType<typeof vi.fn>
  quitAndInstall: ReturnType<typeof vi.fn>
  setFeedURL: ReturnType<typeof vi.fn>
} {
  let progressHandler: ((progress: { transferred?: number, total?: number }) => void) | null = null
  const errorHandlers = new Set<(error: unknown) => void>()
  const updater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
    on: vi.fn((event: string, handler: (...args: never[]) => void) => {
      if (event === 'download-progress') progressHandler = handler as typeof progressHandler
      else if (event === 'error') errorHandlers.add(handler as (error: unknown) => void)
      return updater
    }),
    off: vi.fn((event: string, handler: (...args: never[]) => void) => {
      if (event === 'download-progress' && progressHandler === handler) progressHandler = null
      else if (event === 'error') errorHandlers.delete(handler as (error: unknown) => void)
      return updater
    }),
    emitProgress(progress) {
      progressHandler?.(progress)
    },
    emitError(error: unknown) {
      for (const handler of errorHandlers) handler(error)
    },
    errorListenerCount() {
      return errorHandlers.size
    },
  } as ElectronUpdaterLike & {
    emitProgress(progress: { transferred?: number, total?: number }): void
    emitError(error: unknown): void
    errorListenerCount(): number
    checkForUpdates: ReturnType<typeof vi.fn>
    downloadUpdate: ReturnType<typeof vi.fn>
    quitAndInstall: ReturnType<typeof vi.fn>
    setFeedURL: ReturnType<typeof vi.fn>
  }
  return updater
}

const updater = fakeUpdater()

it.each([
  { originalRoot: undefined, errorCode: 'EACCES' },
  { originalRoot: 'E:\\external-data', errorCode: 'EACCES' },
  { originalRoot: 'E:\\external-data', errorCode: 'ENOENT' },
])('handles $errorCode from the NSIS installer with original root $originalRoot', async ({ originalRoot, errorCode }) => {
  class FixtureNsisUpdater extends DesktopNsisUpdater {
    protected override get installerPath() { return 'fixture-update.exe' }
    installFixture() {
      return this.doInstall({ isSilent: false, isForceRunAfter: true, isAdminRightsRequired: false })
    }
  }
  const resourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: tmpdir() })
  const updater = new FixtureNsisUpdater(null, {
    version: '1.2.3', name: 'fixture', isPackaged: true,
    appUpdateConfigPath: '', userDataPath: '', baseCachePath: '',
    whenReady: async () => {}, relaunch() {}, quit() {}, onQuit() {},
  })
  updater.logger = null
  const first = Object.assign(new EventEmitter(), { unref() {} })
  const second = Object.assign(new EventEmitter(), { pid: 1234, unref() {} })
  const spawn = vi.spyOn(childProcess, 'spawn')
    .mockReturnValueOnce(first as unknown as childProcess.ChildProcess)
    .mockReturnValueOnce(second as unknown as childProcess.ChildProcess)
  const rootKey = 'CLAUDE_CONFIG_DIR'
  const runtimeKey = 'ECHOFLOW_CLAUDE_CODE_RUNTIME_CONFIG'
  const previous = [process.env[rootKey], process.env[runtimeKey]]
  const setEnv = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    setEnv(rootKey, originalRoot)
    setEnv(runtimeKey, undefined)
    expect(updater.installFixture()).toBe(true)
    setEnv(rootKey, 'E:\\injected')
    setEnv(runtimeKey, 'E:\\injected\\runtime.json')
    const failure = vi.fn()
    updater.on('error', failure)
    first.emit('error', Object.assign(new Error('fixture installer spawn failed'), { code: errorCode }))
    await new Promise<void>(resolve => setImmediate(resolve))
    if (errorCode === 'ENOENT') {
      expect(spawn).toHaveBeenCalledTimes(1)
      expect(failure).toHaveBeenCalledTimes(1)
      expect(failure.mock.calls[0]?.[0]).toMatchObject({ message: expect.stringContaining('fixture installer spawn failed') })
    } else {
      expect(spawn).toHaveBeenCalledTimes(2)
      expect(spawn.mock.calls[1]?.[0]).toBe(join(tmpdir(), 'elevate.exe'))
      expect(failure).not.toHaveBeenCalled()
    }
    for (const call of spawn.mock.calls) {
      const env = (call[2] as childProcess.SpawnOptions).env
      expect(env).toBeDefined()
      expect(env?.CLAUDE_CONFIG_DIR).toBe(originalRoot)
      expect(env?.ECHOFLOW_CLAUDE_CODE_RUNTIME_CONFIG).toBeUndefined()
    }
  } finally {
    spawn.mockRestore()
    setEnv(rootKey, previous[0])
    setEnv(runtimeKey, previous[1])
    if (resourcesPath) Object.defineProperty(process, 'resourcesPath', resourcesPath)
    else Reflect.deleteProperty(process, 'resourcesPath')
  }
})

describe('Electron updater service', () => {
  it('normalizes update metadata from electron-updater', () => {
    expect(normalizeUpdateInfo({ version: '1.2.3', releaseNotes: 'Notes' })).toEqual({
      version: '1.2.3',
      body: 'Notes',
    })
    expect(normalizeUpdateInfo({ version: '1.2.4', releaseNotes: [{ note: 'One' }, { note: 'Two' }] })).toEqual({
      version: '1.2.4',
      body: 'One\n\nTwo',
    })
    expect(normalizeUpdateInfo(undefined)).toBeNull()
  })

  it('keeps electron-updater autoDownload disabled and emits store-compatible progress', async () => {
    updater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.3', body: 'Fixes' } })
    updater.downloadUpdate.mockImplementation(async () => {
      updater.emitProgress({ transferred: 40, total: 100 })
      updater.emitProgress({ transferred: 100, total: 100 })
    })
    const service = new ElectronUpdaterService(updater)
    const events: unknown[] = []

    await expect(service.checkForUpdates()).resolves.toEqual({ version: '1.2.3', body: 'Fixes' })
    await service.downloadUpdate(event => events.push(event))

    expect(updater.autoDownload).toBe(false)
    expect(updater.logger).toBeNull()
    expect(events).toEqual([
      { event: 'Started', data: { contentLength: 100 } },
      { event: 'Progress', data: { chunkLength: 40 } },
      { event: 'Progress', data: { chunkLength: 60 } },
      { event: 'Finished' },
    ])
  })

  it('treats missing unpacked app update metadata as no update', async () => {
    const service = new ElectronUpdaterService(updater)
    updater.checkForUpdates.mockRejectedValueOnce(Object.assign(new Error("ENOENT: no such file or directory, open '/App/Contents/Resources/app-update.yml'"), {
      code: 'ENOENT',
      path: '/App/Contents/Resources/app-update.yml',
    }))

    await expect(service.checkForUpdates()).resolves.toBeNull()
  })

  it('skips electron-updater when packaged update config is absent', async () => {
    const localUpdater = fakeUpdater()
    const tempDir = mkdtempSync(join(tmpdir(), 'agentmates-updater-'))
    try {
      const service = new ElectronUpdaterService(localUpdater, undefined, {
        updateConfigPath: join(tempDir, 'app-update.yml'),
      })

      await expect(service.checkForUpdates()).resolves.toBeNull()

      expect(localUpdater.checkForUpdates).not.toHaveBeenCalled()
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('treats missing GitHub channel metadata as no update', async () => {
    const service = new ElectronUpdaterService(updater)
    updater.checkForUpdates.mockRejectedValueOnce(Object.assign(
      new Error('Cannot find latest-mac.yml in the latest release artifacts (https://github.com/NanmiCoder/cc-haha/releases/download/v0.3.2/latest-mac.yml): HttpError: 404'),
      { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' },
    ))

    await expect(service.checkForUpdates()).resolves.toBeNull()
  })

  it('treats missing GitHub channel metadata as no update even without an error code', async () => {
    const service = new ElectronUpdaterService(updater)
    updater.checkForUpdates.mockRejectedValueOnce(
      new Error('Cannot find latest-mac.yml in the latest release artifacts (https://github.com/NanmiCoder/cc-haha/releases/download/v0.3.2/latest-mac.yml): HttpError: 404'),
    )

    await expect(service.checkForUpdates()).resolves.toBeNull()
  })

  it('treats stringified missing GitHub channel metadata as no update', async () => {
    const service = new ElectronUpdaterService(updater)
    updater.checkForUpdates.mockRejectedValueOnce(
      'Error: Cannot find latest-mac.yml in the latest release artifacts (https://github.com/NanmiCoder/cc-haha/releases/download/v0.3.2/latest-mac.yml): HttpError: 404',
    )

    await expect(service.checkForUpdates()).resolves.toBeNull()
  })

  it('reports a channel parse error even if the payload contains 404', async () => {
    const local = fakeUpdater()
    const error = Object.assign(new Error('Cannot parse update info from latest.yml, rawData: size: 40400'), {
      code: 'ERR_UPDATER_INVALID_UPDATE_INFO',
    })
    local.checkForUpdates.mockRejectedValueOnce(error)
    await expect(new ElectronUpdaterService(local).checkForUpdates()).rejects.toBe(error)
  })

  it('only forwards text from malformed optional release notes', async () => {
    const local = fakeUpdater()
    local.checkForUpdates.mockResolvedValue({ updateInfo: {
      version: '2.0.0', body: { invalid: true }, releaseNotes: [null, { note: 7 }, { note: 'Notes' }],
    } })
    await expect(new ElectronUpdaterService(local).checkForUpdates()).resolves.toEqual({ version: '2.0.0', body: 'Notes' })
  })

  it('applies manual updater proxy before checking and clears it when returning to system proxy', async () => {
    const localUpdater = fakeUpdater()
    const proxyController = {
      apply: vi.fn().mockResolvedValue(undefined),
    }
    localUpdater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.5' } })
    const service = new ElectronUpdaterService(localUpdater, proxyController)

    await service.checkForUpdates({ proxy: 'http://127.0.0.1:7890' })
    await service.checkForUpdates({ proxy: 'http://127.0.0.1:7890' })
    await service.checkForUpdates()

    expect(proxyController.apply).toHaveBeenNthCalledWith(1, 'http://127.0.0.1:7890')
    expect(proxyController.apply).toHaveBeenNthCalledWith(2, null)
    expect(proxyController.apply).toHaveBeenCalledTimes(2)
    expect(localUpdater.checkForUpdates).toHaveBeenCalledTimes(3)
  })

  it('disables differential downloads by default', () => {
    const localUpdater = fakeUpdater()

    void new ElectronUpdaterService(localUpdater)

    expect(localUpdater.disableDifferentialDownload).toBe(true)
  })

  it('enables differential downloads for the verified direct release feed', () => {
    const feedConfig = resolveUpdateFeedConfig({})
    const localUpdater = fakeUpdater()

    void new ElectronUpdaterService(localUpdater, undefined, {
      downloadFeedUrls: [DIRECT_GITHUB_RELEASE_FEED_URL],
      differentialDownload: true,
      differentialDownloadFeedUrls: feedConfig.differentialDownloadFeedUrls,
      differentialDownloadContracts: feedConfig.differentialDownloadContracts,
    })

    expect(localUpdater.disableDifferentialDownload).toBe(false)
  })

  it('uses single-range provider objects through metadata and download feed switching', async () => {
    const feedConfig = resolveUpdateFeedConfig({})
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '2.0.0', path: 'app.zip', sha2: 'a'.repeat(64) } })
    localUpdater.downloadUpdate.mockResolvedValue([])
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: feedConfig.metadataUrl,
      downloadFeedUrls: [DIRECT_GITHUB_RELEASE_FEED_URL],
      differentialDownload: true,
      differentialDownloadFeedUrls: feedConfig.differentialDownloadFeedUrls,
      differentialDownloadContracts: feedConfig.differentialDownloadContracts,
    })
    await service.checkForUpdates()
    await service.downloadUpdate(() => {})
    expect(localUpdater.setFeedURL.mock.calls).toEqual([
      [{ provider: 'generic', url: feedConfig.metadataUrl, useMultipleRangeRequest: false }],
      [{ provider: 'generic', url: DIRECT_GITHUB_RELEASE_FEED_URL, useMultipleRangeRequest: false }],
    ])
  })

  it('keeps differential downloads disabled for an unverified feed', () => {
    const feedConfig = resolveUpdateFeedConfig({})
    const localUpdater = fakeUpdater()

    void new ElectronUpdaterService(localUpdater, undefined, {
      downloadFeedUrls: ['https://mirror.example.com/update/'],
      differentialDownload: true,
      differentialDownloadFeedUrls: feedConfig.differentialDownloadFeedUrls,
      differentialDownloadContracts: feedConfig.differentialDownloadContracts,
    })

    expect(localUpdater.disableDifferentialDownload).toBe(true)
  })

  it('only enables differential downloads for each verified download feed', async () => {
    const feedConfig = resolveUpdateFeedConfig({})
    const localUpdater = fakeUpdater()
    const states: Array<boolean | undefined> = []
    localUpdater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '2.0.0', path: 'app.zip', sha2: 'a'.repeat(64) } })
    localUpdater.downloadUpdate.mockImplementation(async () => {
      states.push(localUpdater.disableDifferentialDownload)
      if (states.length === 1) throw new Error('mirror unavailable')
    })
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: feedConfig.metadataUrl,
      downloadFeedUrls: ['https://mirror.example.com/update/', DIRECT_GITHUB_RELEASE_FEED_URL],
      differentialDownload: true,
      differentialDownloadFeedUrls: feedConfig.differentialDownloadFeedUrls,
      differentialDownloadContracts: feedConfig.differentialDownloadContracts,
    })
    await service.checkForUpdates()
    await service.downloadUpdate(() => {})
    expect(states).toEqual([true, false])
  })

  it('maps proxy settings to the updater net session proxy config', () => {
    expect(updaterSessionProxyConfig(null)).toEqual({ mode: 'system' })
    expect(updaterSessionProxyConfig('http://127.0.0.1:7890')).toEqual({
      proxyRules: 'http://127.0.0.1:7890',
      proxyBypassRules: '<local>',
    })
  })

  it('does not hide non-metadata updater failures', async () => {
    const service = new ElectronUpdaterService(updater)
    updater.checkForUpdates.mockRejectedValueOnce(new Error('feed unavailable'))

    await expect(service.checkForUpdates()).rejects.toThrow('feed unavailable')
  })

  it('does not offer metadata that electron-updater marks unavailable', async () => {
    const localUpdater = fakeUpdater()
    // A release can be newer but unavailable due to its minimum OS version
    // or staged rollout. electron-updater still returns its metadata.
    localUpdater.checkForUpdates.mockResolvedValue({
      isUpdateAvailable: false,
      updateInfo: { version: '9.9.9', body: 'Not eligible for this installation' },
    })
    const service = new ElectronUpdaterService(localUpdater)

    await expect(service.checkForUpdates()).resolves.toBeNull()
    await expect(service.downloadUpdate(() => {})).rejects.toThrow('No Electron update')
    expect(localUpdater.downloadUpdate).not.toHaveBeenCalled()
  })

  it('offers metadata that electron-updater explicitly marks available', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates.mockResolvedValue({
      isUpdateAvailable: true,
      updateInfo: { version: '1.2.4', body: 'Eligible update' },
    })
    const service = new ElectronUpdaterService(localUpdater)

    await expect(service.checkForUpdates()).resolves.toEqual({ version: '1.2.4', body: 'Eligible update' })
    await service.downloadUpdate(() => {})
    expect(localUpdater.downloadUpdate).toHaveBeenCalledTimes(1)
  })

  it('stages then installs through quitAndInstall only after an update has downloaded', async () => {
    const service = new ElectronUpdaterService(updater)
    updater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.4' } })
    updater.downloadUpdate.mockResolvedValue(undefined)

    expect(() => service.stageDownloadedUpdate()).toThrow('No Electron update is ready')
    await service.checkForUpdates()
    expect(() => service.stageDownloadedUpdate()).toThrow('has not finished downloading')
    await service.downloadUpdate(() => {})
    service.stageDownloadedUpdate()
    service.quitAndInstallDownloadedUpdate()

    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('keeps ordinary quits and cached-download restarts from installing an update', async () => {
    const install = vi.fn()
    const cache = { downloaded: false }
    for (let restart = 0; restart < 3; restart += 1) {
      const app = new EventEmitter()
      const localUpdater = fakeUpdater()
      localUpdater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.4' } })
      localUpdater.downloadUpdate.mockImplementation(async () => {
        cache.downloaded = true
        // BaseUpdater registers this after either a fresh or cached download.
        app.once('quit', () => {
          if (localUpdater.autoInstallOnAppQuit && cache.downloaded) install()
        })
      })
      const service = new ElectronUpdaterService(localUpdater)
      await service.checkForUpdates()
      await service.downloadUpdate(() => {})
      app.emit('quit')
    }

    expect(cache.downloaded).toBe(true)
    expect(install).not.toHaveBeenCalled()
  })

  it('requires an explicit install request before the downloaded update may restart into installation', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.4' } })
    localUpdater.downloadUpdate.mockResolvedValue(undefined)
    const service = new ElectronUpdaterService(localUpdater)
    await service.checkForUpdates()
    await service.downloadUpdate(() => {})

    expect(service.hasStagedUpdate()).toBe(false)
    expect(() => service.quitAndInstallDownloadedUpdate({})).toThrow('has not been requested')
    expect(localUpdater.quitAndInstall).not.toHaveBeenCalled()

    service.stageDownloadedUpdate()
    expect(service.hasStagedUpdate()).toBe(true)
    service.quitAndInstallDownloadedUpdate({})

    expect(localUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
    expect(localUpdater.quitAndInstall).toHaveBeenCalledWith(false, true)
    expect(localUpdater.autoInstallOnAppQuit).toBe(false)
  })

  it('disarms canceled installs while keeping the download available for an explicit retry', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.4' } })
    localUpdater.downloadUpdate.mockResolvedValue(undefined)
    const service = new ElectronUpdaterService(localUpdater)
    await service.checkForUpdates()
    await service.downloadUpdate(() => {})
    service.stageDownloadedUpdate()
    service.cancelInstall()

    expect(service.hasDownloadedUpdate()).toBe(true)
    expect(service.hasStagedUpdate()).toBe(false)
    expect(() => service.quitAndInstallDownloadedUpdate({})).toThrow('has not been requested')

    await service.downloadUpdate(() => {})
    service.stageDownloadedUpdate()
    service.quitAndInstallDownloadedUpdate({})

    expect(localUpdater.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(localUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('keeps the selected release stable during downloads and rejects overlapping checks', async () => {
    const local = fakeUpdater()
    local.checkForUpdates.mockResolvedValue({ updateInfo: { version: '0.9.0' } })
    const service = new ElectronUpdaterService(local)
    const check = service.checkForUpdates()
    await expect(service.checkForUpdates()).rejects.toThrow('in progress')
    await check
    let finish!: () => void
    local.downloadUpdate.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    const download = service.downloadUpdate(() => {})
    // A same-version recheck reuses the active download instead of failing.
    await expect(service.checkForUpdates()).resolves.toEqual({ version: '0.9.0', body: null })
    expect(local.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(() => service.stageDownloadedUpdate()).toThrow('has not finished downloading')
    finish()
    await download
    expect(service.hasDownloadedUpdate()).toBe(true)
    expect(local.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(local.off).toHaveBeenCalledTimes(1)
  })

  it('invalidates stale selection before a failed proxy switch', async () => {
    const local = fakeUpdater()
    local.checkForUpdates.mockResolvedValue({ updateInfo: { version: '0.9.0' } })
    const apply = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('proxy failed'))
    const service = new ElectronUpdaterService(local, { apply })
    await service.checkForUpdates()
    await expect(service.checkForUpdates({ proxy: 'http://localhost:1234' })).rejects.toThrow('proxy failed')
    await expect(service.downloadUpdate(() => {})).rejects.toThrow('No Electron update')
    expect(local.downloadUpdate).not.toHaveBeenCalled()
  })

  it('does not carry install consent over to a newly checked version', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates
      .mockResolvedValueOnce({ updateInfo: { version: '1.2.4' } })
      .mockResolvedValueOnce({ updateInfo: { version: '1.2.5' } })
    localUpdater.downloadUpdate.mockResolvedValue(undefined)
    const service = new ElectronUpdaterService(localUpdater)
    await service.checkForUpdates()
    await service.downloadUpdate(() => {})
    service.stageDownloadedUpdate()
    await service.checkForUpdates()
    await service.downloadUpdate(() => {})

    expect(service.hasStagedUpdate()).toBe(false)
    expect(() => service.quitAndInstallDownloadedUpdate({})).toThrow('has not been requested')
    expect(localUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('joins a concurrent download and replays the current progress to the late subscriber', async () => {
    const local = fakeUpdater()
    let finishDownload!: () => void
    local.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.4', body: 'Fixes' } })
    local.downloadUpdate.mockImplementation(() => new Promise<void>(resolve => { finishDownload = resolve }))
    const logs: string[] = []
    const service = new ElectronUpdaterService(local, undefined, { log: message => logs.push(message) })
    await service.checkForUpdates()

    const firstEvents: unknown[] = []
    const secondEvents: unknown[] = []
    const firstDownload = service.downloadUpdate(event => firstEvents.push(event), { subscriberKey: 'a' })
    await Promise.resolve()
    local.emitProgress({ transferred: 40, total: 100 })
    expect(firstEvents).toHaveLength(2)

    const secondDownload = service.downloadUpdate(event => secondEvents.push(event), { subscriberKey: 'b' })
    expect(secondEvents).toEqual([
      { event: 'Started', data: { contentLength: 100 } },
      { event: 'Progress', data: { chunkLength: 40 } },
    ])

    local.emitProgress({ transferred: 100, total: 100 })
    finishDownload()
    await Promise.all([firstDownload, secondDownload])

    expect(local.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(local.off).toHaveBeenCalledTimes(1)
    expect(firstEvents.at(-1)).toEqual({ event: 'Finished' })
    expect(secondEvents.at(-1)).toEqual({ event: 'Finished' })
    expect(service.hasDownloadedUpdate()).toBe(true)
    expect(logs).toContain('download_start version=1.2.4 platform=' + process.platform)
    expect(logs.some(line => line.startsWith('download_join version=1.2.4 transferred=40 total=100'))).toBe(true)
    expect(logs.some(line => line.startsWith('download_progress version=1.2.4 percent=100'))).toBe(true)
    expect(logs.some(line => line.startsWith('download_complete version=1.2.4'))).toBe(true)
  })

  it('reuses the active download for a same-proxy recheck without hitting electron-updater', async () => {
    const local = fakeUpdater()
    let finishDownload!: () => void
    local.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.4', body: 'Fixes' } })
    local.downloadUpdate.mockImplementation(() => new Promise<void>(resolve => { finishDownload = resolve }))
    const service = new ElectronUpdaterService(local)
    await service.checkForUpdates()
    const downloading = service.downloadUpdate(() => {})

    await expect(service.checkForUpdates()).resolves.toEqual({ version: '1.2.4', body: 'Fixes' })
    expect(local.checkForUpdates).toHaveBeenCalledTimes(1)

    finishDownload()
    await downloading
    expect(service.hasDownloadedUpdate()).toBe(true)
  })

  it('keeps a completed download cached across a same-version, same-proxy recheck', async () => {
    const local = fakeUpdater()
    local.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.4', body: 'Fixes' } })
    local.downloadUpdate.mockResolvedValue(undefined)
    const service = new ElectronUpdaterService(local)
    await service.checkForUpdates()
    await service.downloadUpdate(() => {})
    expect(service.hasDownloadedUpdate()).toBe(true)

    await service.checkForUpdates()
    expect(service.hasDownloadedUpdate()).toBe(true)
    const events: unknown[] = []
    await service.downloadUpdate(event => events.push(event))
    expect(events).toEqual([{ event: 'Finished' }])
    expect(local.downloadUpdate).toHaveBeenCalledTimes(1)
  })

  it('drops a completed download when the recheck selects a different version', async () => {
    const local = fakeUpdater()
    local.checkForUpdates
      .mockResolvedValueOnce({ updateInfo: { version: '1.2.4', body: 'Fixes' } })
      .mockResolvedValueOnce({ updateInfo: { version: '1.2.5', body: 'Newer' } })
    local.downloadUpdate.mockResolvedValue(undefined)
    const service = new ElectronUpdaterService(local)
    await service.checkForUpdates()
    await service.downloadUpdate(() => {})

    await service.checkForUpdates()
    expect(service.hasDownloadedUpdate()).toBe(false)
    expect(() => service.stageDownloadedUpdate()).toThrow('has not finished downloading')
    await service.downloadUpdate(() => {})
    expect(local.downloadUpdate).toHaveBeenCalledTimes(2)
  })

  it('logs updater errors without leaking the proxy credentials or URL query', async () => {
    const local = fakeUpdater()
    const logs: string[] = []
    const apply = vi.fn().mockResolvedValue(undefined)
    const service = new ElectronUpdaterService(local, { apply }, { log: message => logs.push(message) })
    await service.checkForUpdates({ proxy: 'http://bob:secret@proxy.test:8080' })
    local.emitError(new Error('proxy http://bob:secret@proxy.test:8080 rejected Basic Ym9iOnNlY3JldA== and socks5://alice:pw@other.test'))
    const errorLine = logs.find(line => line.startsWith('updater_error'))!
    expect(errorLine).toBeDefined()
    expect(errorLine).not.toContain('secret')
    expect(errorLine).not.toContain('Ym9iOnNlY3JldA==')
    expect(errorLine).not.toContain('bob')
    expect(errorLine).not.toContain('alice')
    expect(errorLine).not.toContain('pw')
    expect(local.errorListenerCount()).toBe(1)
  })

  it('sanitizes proxy URL credentials, query strings and known secrets in diagnostics', () => {
    expect(sanitizeUpdaterDiagnostic('get http://user:pw@proxy.test:3128/feed?sig=1 failed'))
      .toBe('get http://[REDACTED]@proxy.test:3128/feed?[REDACTED] failed')
    expect(sanitizeUpdaterDiagnostic('token=abc123 retry', ['abc123'])).toBe('token=[REDACTED] retry')
    expect(sanitizeUpdaterDiagnostic('line1\nline2')).toBe('line1 line2')
    expect(sanitizeUpdaterDiagnostic('see https://example.com/a?b=c#d')).toBe('see https://example.com/a?[REDACTED]#[REDACTED]')
  })

  it('does not throw when the diagnostic log sink fails', async () => {
    const local = fakeUpdater()
    local.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.4' } })
    const service = new ElectronUpdaterService(local, undefined, { log: () => { throw new Error('disk full') } })
    await expect(service.checkForUpdates()).resolves.toEqual({ version: '1.2.4', body: null })
    local.emitError(new Error('boom'))
  })

  it('keeps the complete root while retiring old mode flags for the spawned installer', async () => {
    const service = new ElectronUpdaterService(updater)
    updater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.4' } })
    updater.downloadUpdate.mockResolvedValue(undefined)
    await service.checkForUpdates()
    await service.downloadUpdate(() => {})
    service.stageDownloadedUpdate()

    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: 'E:\\cc-haha-data',
      ECHOFLOW_APP_PORTABLE_DIR: '1',
      WEBVIEW2_USER_DATA_FOLDER: 'E:\\cc-haha-data\\EBWebView',
      APPDATA: 'C:\\Users\\someone\\AppData\\Roaming',
    }
    service.quitAndInstallDownloadedUpdate(env)

    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true)
    expect(env).toEqual({
      CLAUDE_CONFIG_DIR: 'E:\\cc-haha-data',
      WEBVIEW2_USER_DATA_FOLDER: 'E:\\cc-haha-data\\EBWebView',
      APPDATA: 'C:\\Users\\someone\\AppData\\Roaming',
    })
  })

  it('leaves an externally supplied CLAUDE_CONFIG_DIR untouched when installing', async () => {
    const service = new ElectronUpdaterService(updater)
    updater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '1.2.4' } })
    updater.downloadUpdate.mockResolvedValue(undefined)
    await service.checkForUpdates()
    await service.downloadUpdate(() => {})
    service.stageDownloadedUpdate()

    const env: NodeJS.ProcessEnv = { CLAUDE_CONFIG_DIR: 'E:\\external-data' }
    service.quitAndInstallDownloadedUpdate(env)

    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true)
    expect(env).toEqual({ CLAUDE_CONFIG_DIR: 'E:\\external-data' })
  })
})

const METADATA_FEED = 'https://code.echoflow.cn/update/'
const FALLBACK_FEED = 'https://github.com/LiuGuangHS/EchoFlow-ClaudeCode/releases/latest/download/'

function channelMetadataMissing(feedUrl: string): Error {
  return Object.assign(
    new Error(`Cannot find latest-mac.yml in the latest release artifacts (${feedUrl}latest-mac.yml): HttpError: 404`),
    { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' },
  )
}

// Regression coverage for the metadata/download multi-source fallback,
// cross-source fingerprint consistency, and feed-attempt diagnostics.
describe('Electron updater metadata fallback chain', () => {
  it.each([
    ['missing hash', [{ url: 'app.zip', size: 42 }]],
    ['invalid SHA-512 with a legacy hash', [{ url: 'app.zip', size: 42, sha512: 'invalid', sha2: 'a'.repeat(64) }]],
    ['invalid size', [{ url: 'app.zip', size: -1, sha512: Buffer.alloc(64).toString('base64') }]],
    ['malformed file list', { url: 'app.zip' }],
  ] as const)('reselects a usable metadata source after %s on the mirror', async (_reason, files) => {
    const local = fakeUpdater()
    const valid = { version: '2.0.0', files: [{ url: 'app.zip', size: 42, sha512: Buffer.alloc(64).toString('base64') }] }
    local.checkForUpdates
      .mockResolvedValueOnce({ updateInfo: { version: '2.0.0', files } })
      .mockResolvedValue({ updateInfo: valid })
    const service = new ElectronUpdaterService(local, undefined, {
      metadataFeedUrl: METADATA_FEED,
      metadataFallbackUrls: [FALLBACK_FEED],
      downloadFeedUrls: [FALLBACK_FEED],
    })
    await expect(service.checkForUpdates()).resolves.toMatchObject({ feedUrl: FALLBACK_FEED })
    expect(service.getLastFeedAttempts().map(attempt => attempt.result)).toEqual(['mismatched-metadata', 'selected'])
    await service.downloadUpdate(() => {})
    expect(local.downloadUpdate).toHaveBeenCalledTimes(1)
  })

  it('stops metadata fallback on cancellation and allows a fresh check', async () => {
    const local = fakeUpdater()
    local.checkForUpdates.mockRejectedValueOnce(new CancellationError())
      .mockResolvedValue({ updateInfo: { version: '2.0.0' } })
    const service = new ElectronUpdaterService(local, undefined, {
      metadataFeedUrl: METADATA_FEED,
      metadataFallbackUrls: [FALLBACK_FEED],
    })
    await expect(service.checkForUpdates()).rejects.toBeInstanceOf(CancellationError)
    expect(local.setFeedURL.mock.calls).toEqual([[METADATA_FEED]])
    await expect(service.downloadUpdate(() => {})).rejects.toThrow('No Electron update')
    await expect(service.checkForUpdates()).resolves.toMatchObject({ feedUrl: METADATA_FEED })
  })

  it.each(['Started', 'Progress', 'Finished'])('does not redownload when the renderer disappears on %s', async eventName => {
    const local = fakeUpdater()
    const files = [{ url: 'app.zip', size: 42, sha512: Buffer.alloc(64).toString('base64') }]
    local.checkForUpdates.mockResolvedValue({ updateInfo: { version: '2.0.0', files } })
    local.downloadUpdate.mockImplementation(async () => local.emitProgress({ transferred: 42, total: 42 }))
    const service = new ElectronUpdaterService(local, undefined, {
      downloadFeedUrls: [METADATA_FEED, FALLBACK_FEED],
    })
    await service.checkForUpdates()
    await expect(service.downloadUpdate(event => {
      if (event.event === eventName) throw new Error('Object has been destroyed')
    })).rejects.toThrow('Object has been destroyed')
    expect(local.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(service.hasDownloadedUpdate()).toBe(true)
    expect(service.hasStagedUpdate()).toBe(false)
    await service.downloadUpdate(() => {})
    expect(local.downloadUpdate).toHaveBeenCalledTimes(1)
  })

  it('falls back to the GitHub metadata feed when the own-domain mirror is missing', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates
      .mockRejectedValueOnce(channelMetadataMissing(METADATA_FEED))
      .mockResolvedValueOnce({ updateInfo: { version: '2.0.0', body: 'Notes' } })
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      metadataFallbackUrls: [FALLBACK_FEED],
    })

    const update = await service.checkForUpdates()

    expect(update).toMatchObject({ version: '2.0.0', feedUrl: FALLBACK_FEED })
    expect(localUpdater.setFeedURL.mock.calls).toEqual([[METADATA_FEED], [FALLBACK_FEED]])
    expect(service.getLastFeedAttempts()).toEqual([
      { feedUrl: METADATA_FEED, result: 'missing-metadata', error: expect.any(String) },
      { feedUrl: FALLBACK_FEED, result: 'selected' },
    ])
  })

  it('falls back after a plain network error on the primary feed instead of swallowing the check', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates
      .mockRejectedValueOnce(new Error('feed unavailable'))
      .mockResolvedValueOnce({ updateInfo: { version: '2.0.0' } })
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      metadataFallbackUrls: [FALLBACK_FEED],
    })

    await expect(service.checkForUpdates()).resolves.toMatchObject({ version: '2.0.0', feedUrl: FALLBACK_FEED })
    expect(service.getLastFeedAttempts()).toEqual([
      { feedUrl: METADATA_FEED, result: 'error', error: 'feed unavailable' },
      { feedUrl: FALLBACK_FEED, result: 'selected' },
    ])
  })

  it('queries the fallback feed when the primary feed reports no update', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ updateInfo: { version: '2.0.0' } })
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      metadataFallbackUrls: [FALLBACK_FEED],
    })

    await expect(service.checkForUpdates()).resolves.toMatchObject({ version: '2.0.0', feedUrl: FALLBACK_FEED })
    expect(service.getLastFeedAttempts()).toEqual([
      { feedUrl: METADATA_FEED, result: 'no-update' },
      { feedUrl: FALLBACK_FEED, result: 'selected' },
    ])
  })

  it('stays silent when every metadata feed is missing', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates
      .mockRejectedValueOnce(channelMetadataMissing(METADATA_FEED))
      .mockRejectedValueOnce(channelMetadataMissing(FALLBACK_FEED))
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      metadataFallbackUrls: [FALLBACK_FEED],
    })

    await expect(service.checkForUpdates()).resolves.toBeNull()
    expect(service.getLastFeedAttempts().map(attempt => attempt.result)).toEqual([
      'missing-metadata',
      'missing-metadata',
    ])
  })

  it('reports every attempted feed when all of them fail with plain errors', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates
      .mockRejectedValueOnce(new Error('mirror down'))
      .mockRejectedValueOnce(new Error('github down'))
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      metadataFallbackUrls: [FALLBACK_FEED],
    })

    const error = await service.checkForUpdates().then(() => null, (thrown: unknown) => thrown as Error)
    expect(error).toBeInstanceOf(Error)
    expect(error?.message).toContain('mirror down')
    expect(error?.message).toContain('github down')
    expect(service.getLastFeedAttempts().map(attempt => attempt.result)).toEqual(['error', 'error'])
  })

  it.each([
    ['version only', { version: '2.0.0' }],
    ['missing filename', { version: '2.0.0', files: [{ url: '', sha512: Buffer.alloc(64).toString('base64') }] }],
    ['missing hash', { version: '2.0.0', files: [{ url: 'app.zip' }] }],
    ['invalid hash', { version: '2.0.0', files: [{ url: 'app.zip', sha512: 'invalid' }] }],
  ])('rejects cross-source downloads with %s metadata', async (_label, updateInfo) => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates.mockResolvedValue({ updateInfo })
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      downloadFeedUrls: [FALLBACK_FEED],
    })
    await expect(service.checkForUpdates()).rejects.toThrow('Invalid update metadata')

    await expect(service.downloadUpdate(() => {})).rejects.toThrow()
    expect(localUpdater.downloadUpdate).not.toHaveBeenCalled()
  })

  it('rejects incomplete download metadata even when the selected metadata is complete', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates
      .mockResolvedValueOnce({ updateInfo: { version: '2.0.0', path: 'app.zip', sha2: 'a'.repeat(64) } })
      .mockResolvedValue({ updateInfo: { version: '2.0.0', path: 'app.zip' } })
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      downloadFeedUrls: [FALLBACK_FEED],
    })
    await service.checkForUpdates()

    await expect(service.downloadUpdate(() => {})).rejects.toThrow()
    expect(localUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(service.getLastFeedAttempts().at(-1)?.result).toBe('mismatched-metadata')
  })

  it('rejects a download when every download feed serves mismatched metadata', async () => {
    const localUpdater = fakeUpdater()
    const updateInfo = { version: '2.0.0', files: [{ url: 'EchoFlow-Code-2.0.0-mac-arm64.dmg', sha512: Buffer.alloc(64).toString('base64') }] }
    localUpdater.checkForUpdates.mockResolvedValue({ updateInfo })
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      downloadFeedUrls: ['https://dl1.test/feed/', 'https://dl2.test/feed/'],
    })
    await service.checkForUpdates()
    localUpdater.checkForUpdates.mockResolvedValue({
      updateInfo: { version: '2.0.0', files: [{ url: 'EchoFlow-Code-2.0.0-mac-arm64.dmg', sha512: Buffer.alloc(64, 1).toString('base64') }] },
    })

    await expect(service.downloadUpdate(() => {})).rejects.toThrow('Update download failed')
    expect(localUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(service.getLastFeedAttempts().map(attempt => attempt.result)).toEqual([
      'selected',
      'mismatched-metadata',
      'mismatched-metadata',
    ])
  })

  it('cancels without starting another mirror and releases the download for an explicit retry', async () => {
    const local = fakeUpdater()
    const files = [{ url: 'app.zip', sha512: Buffer.alloc(64).toString('base64') }]
    local.checkForUpdates.mockResolvedValue({ updateInfo: { version: '2.0.0', files } })
    local.downloadUpdate.mockRejectedValueOnce(new CancellationError()).mockResolvedValueOnce(undefined)
    const service = new ElectronUpdaterService(local, undefined, {
      downloadFeedUrls: ['https://dl1.test/', 'https://dl2.test/'],
    })
    await service.checkForUpdates()
    await expect(service.downloadUpdate(() => {})).rejects.toBeInstanceOf(CancellationError)
    expect(local.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(service.hasDownloadedUpdate()).toBe(false)
    await service.downloadUpdate(() => {})
    expect(service.hasDownloadedUpdate()).toBe(true)
  })

  it('tries the next download feed after the primary source fails', async () => {
    const firstFeed = 'https://dl1.test/feed/'
    const secondFeed = 'https://dl2.test/feed/'
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates
      .mockResolvedValueOnce({ updateInfo: { version: '2.0.0', files: [{ url: 'app.zip', sha512: Buffer.alloc(64).toString('base64') }] } })
      .mockResolvedValue({ updateInfo: { version: '2.0.0', files: [{ url: 'app.zip', sha512: Buffer.alloc(64).toString('base64') }] } })
    localUpdater.downloadUpdate
      .mockImplementationOnce(async () => {
        localUpdater.emitProgress({ transferred: 8, total: 10 })
        throw new Error('first source failed')
      })
      .mockImplementationOnce(async () => localUpdater.emitProgress({ transferred: 4, total: 10 }))
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      downloadFeedUrls: [firstFeed, secondFeed],
    })
    await service.checkForUpdates()

    const events: unknown[] = []
    await service.downloadUpdate(event => events.push(event))
    expect(events.slice(-3)).toEqual([
      { event: 'Started', data: { contentLength: 10 } },
      { event: 'Progress', data: { chunkLength: 4 } },
      { event: 'Finished' },
    ])
    expect(localUpdater.downloadUpdate).toHaveBeenCalledTimes(2)
    expect(localUpdater.setFeedURL).toHaveBeenNthCalledWith(1, METADATA_FEED)
    expect(localUpdater.setFeedURL).toHaveBeenNthCalledWith(2, firstFeed)
    expect(localUpdater.setFeedURL).toHaveBeenNthCalledWith(3, secondFeed)
    expect(service.hasDownloadedUpdate()).toBe(true)
  })

  it('reports every download source failure with feed diagnostics', async () => {
    const firstFeed = 'https://dl1.test/feed/'
    const secondFeed = 'https://dl2.test/feed/'
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates
      .mockResolvedValueOnce({ updateInfo: { version: '2.0.0', files: [{ url: 'app.zip', sha512: Buffer.alloc(64).toString('base64') }] } })
      .mockResolvedValue({ updateInfo: { version: '2.0.0', files: [{ url: 'app.zip', sha512: Buffer.alloc(64).toString('base64') }] } })
    localUpdater.downloadUpdate
      .mockRejectedValueOnce(new Error('first source failed'))
      .mockRejectedValueOnce(new Error('second source failed'))
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      downloadFeedUrls: [firstFeed, secondFeed],
    })
    await service.checkForUpdates()

    const error = await service.downloadUpdate(() => {}).then(() => null, thrown => thrown as Error)

    expect(error).toBeInstanceOf(Error)
    expect(error?.message).toContain(firstFeed)
    expect(error?.message).toContain(secondFeed)
    expect(service.hasDownloadedUpdate()).toBe(false)
  })

  it('hands out a copy of feed attempt diagnostics', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates.mockResolvedValueOnce({ updateInfo: { version: '2.0.0' } })
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      metadataFallbackUrls: [FALLBACK_FEED],
    })

    await service.checkForUpdates()
    const attempts = service.getLastFeedAttempts()
    attempts.push({ feedUrl: 'https://tampered.test/', result: 'error', error: 'injected' })

    expect(service.getLastFeedAttempts()).toEqual([
      { feedUrl: METADATA_FEED, result: 'selected' },
    ])
  })

  it('does not query a metadata feed twice when a fallback repeats the primary URL', async () => {
    const localUpdater = fakeUpdater()
    localUpdater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '2.0.0' } })
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      metadataFallbackUrls: [METADATA_FEED, FALLBACK_FEED, FALLBACK_FEED],
    })

    await expect(service.checkForUpdates()).resolves.toMatchObject({ version: '2.0.0' })
    expect(localUpdater.setFeedURL.mock.calls).toEqual([[METADATA_FEED]])
    expect(service.getLastFeedAttempts()).toEqual([
      { feedUrl: METADATA_FEED, result: 'selected' },
    ])
  })

  it('surfaces feed-switching failures as feed diagnostics instead of a raw TypeError', async () => {
    const localUpdater = fakeUpdater()
    Object.assign(localUpdater, { setFeedURL: undefined })
    const service = new ElectronUpdaterService(localUpdater, undefined, {
      metadataFeedUrl: METADATA_FEED,
      metadataFallbackUrls: [FALLBACK_FEED],
    })

    const error = await service.checkForUpdates().then(() => null, thrown => thrown as Error)

    expect(error).toBeInstanceOf(Error)
    expect(error?.message).toContain('does not support switching update feeds')
    expect(error?.message).toContain(METADATA_FEED)
    expect(error?.message).toContain(FALLBACK_FEED)
    expect(service.getLastFeedAttempts().map(attempt => attempt.result)).toEqual(['error', 'error'])
  })

  it('keeps the packaged metadata-file guard on the multi-feed path', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'echoflow-updater-'))
    try {
      const localUpdater = fakeUpdater()
      const service = new ElectronUpdaterService(localUpdater, undefined, {
        updateConfigPath: join(configDir, 'app-update.yml'),
        metadataFeedUrl: METADATA_FEED,
        metadataFallbackUrls: [FALLBACK_FEED],
      })

      await expect(service.checkForUpdates()).resolves.toBeNull()
      expect(localUpdater.checkForUpdates).not.toHaveBeenCalled()
      expect(service.getLastFeedAttempts().map(attempt => attempt.result)).toEqual([
        'no-update',
        'no-update',
      ])
    } finally {
      rmSync(configDir, { recursive: true, force: true })
    }
  })
})
