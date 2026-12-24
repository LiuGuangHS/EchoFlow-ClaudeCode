import { PRODUCT_IDENTITY } from '../config/productIdentity.generated'
import { FocusedRequests, type FocusedRequest } from './focusedRequests'
import {
  checkAndroidUpdate,
  downloadApk,
  UpdateError,
  type ApkWriter,
  type UpdateIssue,
  type UpdateRelay,
  type UpdateSource,
} from './androidUpdateDownload'
import { apkDescriptor, isAndroidUpdate, sameApk, type AndroidUpdate } from './androidUpdateManifest'
import type { DownloadFetch } from './workspaceDownload'

export type AndroidUpdateNative = {
  installed(): Promise<{ packageName: string; versionCode: number; certificateSha256: string }>
  verify(versionCode: number, sha256: string, size: number, version: string, certificateSha256: string):
    Promise<'verified' | 'identity' | 'signature' | 'integrity'>
  openInstaller(versionCode: number, sha256: string): 'permission' | 'installer'
}

export type ApkCache = {
  readNotice?(): { value: unknown; modified: number } | undefined
  saveNotice?(apk: AndroidUpdate): void
  files(): { name: string; size: number; modificationTime: number | null; delete(): void }[]
  open(name: string, offset: number): ApkWriter
}

export type AndroidUpdateState = {
  phase: 'checking' | 'current' | 'available' | 'downloading' | 'verifying' |
    'ready' | 'permission' | 'installer' | 'failed'
  apk?: AndroidUpdate
  source?: UpdateSource
  restored?: boolean
  bytes: number
  issue?: UpdateIssue
}

const maxCacheAge = 24 * 60 * 60 * 1000
const cacheName = (apk: AndroidUpdate) => `${apk.versionCode}-${apk.sha256}.apk`

/** Only this dedicated directory's versioned APKs are disposable. Never trust a saved "verified" flag. */
function cachedBytes(cache: ApkCache, now: number, installedCode: number, target?: AndroidUpdate) {
  let bytes = 0
  for (const file of cache.files()) {
    const match = /^([1-9]\d*)-([a-f0-9]{64})\.apk$/.exec(file.name)
    if (!match) continue
    const code = Number(match[1])
    const age = now - (file.modificationTime ?? 0)
    if (code <= installedCode || age < 0 || age >= maxCacheAge || (target && code < target.versionCode)) {
      file.delete()
    } else if (target) {
      if (file.name !== cacheName(target)) throw new UpdateError('mismatch')
      if (file.size > target.size) file.delete()
      else bytes = file.size
    }
  }
  return bytes
}

type Dependencies = {
  native: AndroidUpdateNative
  cache: ApkCache
  fetch: DownloadFetch
  now?: () => number
  changed(value: AndroidUpdateState): void
}

/** A focus change, cancellation or newer check invalidates every pending network and native result. */
export class AndroidUpdater {
  private requests = new FocusedRequests()
  private relay?: UpdateRelay
  private installedCode = 0
  private newest?: AndroidUpdate
  private state: AndroidUpdateState = { phase: 'checking', bytes: 0 }

  constructor(private deps: Dependencies) {}

  focus(relay?: UpdateRelay) {
    this.relay = relay
    this.requests.focus()
    return this.check()
  }

  blur() {
    this.requests.blur()
    this.relay = undefined
  }

  private show(value: AndroidUpdateState) {
    const previous = this.state
    this.state = value
    // Keep the exact byte count for cancellation while rendering at most once per percent.
    if (value.phase === 'downloading' && previous.phase === 'downloading' && value.apk &&
        previous.source === value.source &&
        Math.floor(previous.bytes * 100 / value.apk.size) === Math.floor(value.bytes * 100 / value.apk.size)) return
    this.deps.changed(value)
  }

  private cached(apk?: AndroidUpdate) {
    return cachedBytes(this.deps.cache, this.deps.now?.() ?? Date.now(), this.installedCode, apk)
  }

  private discovery(installed: Awaited<ReturnType<AndroidUpdateNative['installed']>>) {
    try {
      const entry = this.deps.cache.readNotice?.()
      if (!entry || !isAndroidUpdate(entry.value)) return
      const age = (this.deps.now?.() ?? Date.now()) - entry.modified
      const apk = entry.value
      if (age >= 0 && age < maxCacheAge && apk.packageName === installed.packageName &&
          apk.certificateSha256 === installed.certificateSha256 && apk.versionCode > installed.versionCode)
        return apkDescriptor(apk)
    } catch {
      // Cache eviction or a partial write cannot prevent a fresh check.
    }
  }

  async notice() {
    return this.discovery(await this.deps.native.installed())
  }

  async check() {
    const request = this.requests.begin()
    if (!request) return
    this.show({ phase: 'checking', bytes: 0 })
    try {
      const installed = await this.deps.native.installed()
      if (!request.isCurrent()) return
      if (installed.packageName !== PRODUCT_IDENTITY.mobilePackage) throw new UpdateError('identity')
      this.installedCode = installed.versionCode
      this.cached()
      const checked = await checkAndroidUpdate(this.deps.fetch, request.signal, this.relay).catch(error => {
        if (!request.isCurrent() || !(error instanceof UpdateError) ||
            (error.issue !== 'network' && error.issue !== 'desktop')) throw error
        const apk = this.discovery(installed)
        if (!apk) throw error
        return { apk, source: 'direct' as const, restored: true as const, issue: error.issue }
      })
      if (!request.isCurrent()) return
      const { apk, source } = checked
      if (apk.certificateSha256 !== installed.certificateSha256) throw new UpdateError('signature')
      // Another screen may have discovered a newer build while this request was in flight.
      for (const known of [this.newest, this.discovery(installed)]) {
        if (known && (apk.versionCode < known.versionCode ||
          (apk.versionCode === known.versionCode && !sameApk(known, apk)))) throw new UpdateError('mismatch')
      }
      const bytes = this.cached(apk)
      if (apk.versionCode <= installed.versionCode) {
        this.show({ phase: 'current', bytes: 0 })
        return
      }
      this.newest = apk
      if (!('restored' in checked)) {
        try { this.deps.cache.saveNotice?.(apkDescriptor(apk)) }
        catch { /* A missing notice does not make the live response invalid. */ }
      }
      this.show({ phase: 'available', apk, source, bytes,
        ...('restored' in checked && { restored: true, issue: checked.issue }) })
      if (bytes === apk.size) await this.verify(request, apk, false)
    } catch (error) {
      if (request.isCurrent()) this.fail(error)
    }
  }

  cancel() {
    this.requests.invalidate()
    if (this.state.apk) this.show({ ...this.state, phase: 'available', issue: undefined })
  }

  async download() {
    const { apk, source, phase } = this.state
    if (!apk || !source || phase !== 'available') return
    const request = this.requests.begin()
    if (!request) return
    try {
      const offset = this.cached(apk)
      this.show({ phase: 'downloading', apk, source, bytes: offset })
      if (offset < apk.size) {
        await downloadApk({
          apk, source, signal: request.signal, relay: this.relay, fetch: this.deps.fetch, offset,
          open: start => this.deps.cache.open(cacheName(apk), start),
          progress: (bytes, via) => {
            if (request.isCurrent()) this.show({ phase: 'downloading', apk, source: via, bytes })
          },
        })
      }
      if (request.isCurrent()) await this.verify(request, apk, false)
    } catch (error) {
      if (request.isCurrent()) this.fail(error)
    }
  }

  async install() {
    const { apk, phase } = this.state
    if (!apk || !['ready', 'permission', 'installer'].includes(phase)) return
    const request = this.requests.begin()
    if (!request) return
    try {
      await this.verify(request, apk, true)
    } catch (error) {
      if (request.isCurrent()) this.fail(error)
    }
  }

  private async verify(request: FocusedRequest, apk: AndroidUpdate, install: boolean) {
    if (this.cached(apk) !== apk.size) throw new UpdateError('expired')
    this.show({ ...this.state, phase: 'verifying', issue: undefined })
    const result = await this.deps.native.verify(
      apk.versionCode, apk.sha256, apk.size, apk.version, apk.certificateSha256
    )
    if (!request.isCurrent()) return
    if (result !== 'verified') throw new UpdateError(result)
    if (this.cached(apk) !== apk.size) throw new UpdateError('expired')
    if (!install) {
      this.show({ ...this.state, phase: 'ready' })
      return
    }
    // The OS launch is synchronous with the final focus check and only follows an explicit tap.
    try {
      const phase = this.deps.native.openInstaller(apk.versionCode, apk.sha256)
      this.show({ ...this.state, phase })
    } catch {
      this.show({ ...this.state, phase: 'ready', issue: 'installer' })
    }
  }

  private fail(error: unknown) {
    const issue = error instanceof UpdateError ? error.issue : 'storage'
    const { apk } = this.state
    if (apk && ['integrity', 'identity', 'signature'].includes(issue)) {
      try {
        this.deps.cache.files().find(file => file.name === cacheName(apk))?.delete()
      } catch {
        this.show({ phase: 'failed', bytes: 0, issue: 'storage' })
        return
      }
    }
    if (apk && ['network', 'desktop', 'storage', 'integrity', 'expired'].includes(issue)) {
      this.show({ ...this.state, phase: 'available', bytes: ['expired', 'integrity'].includes(issue) ? 0 : this.state.bytes, issue })
    } else {
      this.show({ phase: 'failed', bytes: 0, issue })
    }
  }
}
