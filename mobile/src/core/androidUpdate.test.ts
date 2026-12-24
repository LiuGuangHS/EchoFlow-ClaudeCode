import { describe, expect, test } from 'bun:test'
import { PRODUCT_IDENTITY } from '../config/productIdentity.generated'
import { AndroidUpdater, type AndroidUpdateNative, type AndroidUpdateState, type ApkCache } from './androidUpdate'
import { androidManifestUrl, isAndroidUpdate, type AndroidUpdate } from './androidUpdateManifest'
import type { DownloadFetch } from './workspaceDownload'

const bytes = new Uint8Array([80, 75, 0, 255, 248, 55, 13, 10])
const hash = (input: Uint8Array) => new Bun.CryptoHasher('sha256').update(input).digest('hex')
const certificate = 'c'.repeat(64)
const asset = `${PRODUCT_IDENTITY.mobileArtifactPrefix}-0.1.5-test.apk`
const apk: AndroidUpdate = {
  schemaVersion: 1, platform: 'android', destination: 'github-release',
  packageName: PRODUCT_IDENTITY.mobilePackage, versionCode: 15, version: '0.1.5',
  certificateSha256: certificate, sha256: hash(bytes), size: bytes.length,
  tag: 'v0.9.0', asset, downloadUrl: `${PRODUCT_IDENTITY.repoUrl}/releases/download/v0.9.0/${asset}`,
}
const newer = { ...apk, versionCode: 16, version: '0.1.6', sha256: hash(bytes.slice(0, 7)), size: 7 }
const name = (target: AndroidUpdate) => `${target.versionCode}-${target.sha256}.apk`
const relay = {
  host: { id: 'a', name: 'desktop', auth: 'remote' as const, url: 'https://paired.example' },
  credential: 'fake-token',
}
const relayUrl = relay.host.url + '/api/mobile-update/android'

function partial(start: number, body = bytes.slice(start), range = `bytes ${start}-7/8`) {
  return new Response(body, { status: 206, headers: { 'Content-Range': range } })
}

function fixture(fetch: DownloadFetch = async url => url === androidManifestUrl ? Response.json(apk) : new Response(bytes)) {
  let now = Date.UTC(2026, 0, 1)
  const files = new Map<string, { data: Uint8Array; modified: number }>()
  let notice: { value: unknown; modified: number } | undefined
  const writes: number[] = []
  let open = 0
  function seed(key: string, data: Uint8Array) {
    files.set(key, { data, modified: now })
  }
  const cache: ApkCache = {
    readNotice: () => notice,
    saveNotice: value => { notice = { value: structuredClone(value), modified: now } },
    files: () => [...files].map(([key, file]) => ({
      name: key, size: file.data.length, modificationTime: file.modified, delete() { files.delete(key) },
    })),
    open(key, offset) {
      const old = files.get(key)
      if (offset && offset !== old?.data.length) throw new Error('wrong offset')
      if (!offset) seed(key, new Uint8Array())
      writes.push(offset)
      open++
      return {
        write(chunk) {
          seed(key, new Uint8Array([...files.get(key)!.data, ...chunk]))
        },
        close() { open-- },
      }
    },
  }
  const installed = { packageName: apk.packageName, versionCode: 14, certificateSha256: certificate }
  const launches: string[] = []
  const verified: number[] = []
  const native: AndroidUpdateNative = {
    installed: async () => installed,
    async verify(code, sha256, size, version, signer) {
      verified.push(code)
      const file = files.get(`${code}-${sha256}.apk`)
      if (signer !== installed.certificateSha256) return 'signature'
      if (version !== (code === 15 ? apk.version : newer.version)) return 'identity'
      return file?.data.length === size && hash(file.data) === sha256 ? 'verified' : 'integrity'
    },
    openInstaller(code, sha256) {
      launches.push(`${code}-${sha256}`)
      return 'installer'
    },
  }
  let state: AndroidUpdateState = { phase: 'checking', bytes: 0 }
  const makeUpdater = () => new AndroidUpdater({
    fetch, native, cache, now: () => now, changed: value => { state = value },
  })
  return {
    files, cache, seed, native, installed, launches, verified, writes, makeUpdater, updater: makeUpdater(),
    state: () => state, open: () => open, advance: (ms: number) => { now += ms },
  }
}

describe('Android release selection', () => {
  test('a discovered version survives offline restart without an APK and does not retain credentials or unknown metadata', async () => {
    let offline = false
    const f = fixture(async () => {
      if (offline) throw new Error('offline')
      return Response.json({ ...apk, diagnostics: 'private' })
    })
    await f.updater.focus(relay)
    f.updater.blur()
    expect(f.files.size).toBe(0)
    expect(f.cache.readNotice?.()?.value).toEqual(apk)
    offline = true
    const restored = f.makeUpdater()
    expect(await restored.notice()).toEqual(apk)
    await restored.focus()
    expect(f.state()).toMatchObject({ phase: 'available', restored: true, bytes: 0, apk, issue: 'network' })
    f.advance(86_400_000)
    expect(await restored.notice()).toBeUndefined()
    await restored.check()
    expect(f.state()).toMatchObject({ phase: 'failed', issue: 'network' })
    await restored.download()
    expect(f.launches).toEqual([])
  })

  test('a cached discovery cannot supersede a newer check or bypass package, version, signature and integrity checks', async () => {
    const f = fixture(async () => { throw new Error('offline') })
    f.cache.saveNotice?.(apk)
    f.seed(name(apk), bytes)
    const restored = f.makeUpdater()
    await restored.focus()
    expect(f.state()).toMatchObject({ phase: 'ready', apk })
    expect(f.verified).toEqual([15])
    expect(f.launches).toEqual([])
    f.seed(name(apk), new Uint8Array(bytes.length))
    await restored.install()
    expect(f.state().issue).toBe('integrity')
    expect(f.launches).toEqual([])
    for (const patch of [{ versionCode: 14 }, { certificateSha256: 'a'.repeat(64) },
      { packageName: 'another' }, { downloadUrl: 'https://untrusted.example/a.apk' }]) {
      f.cache.saveNotice?.({ ...apk, ...patch })
      expect(await restored.notice()).toBeUndefined()
    }
    const stalled = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    const overlap = fixture(async () => { started.resolve(); return stalled.promise })
    const first = overlap.updater.focus()
    await started.promise
    overlap.cache.saveNotice?.(newer)
    stalled.resolve(Response.json(apk))
    await first
    expect(overlap.state().issue).toBe('mismatch')
    expect(await overlap.makeUpdater().notice()).toEqual(newer)
  })

  test('only a complete, installable, official manifest is eligible', () => {
    expect(isAndroidUpdate(apk)).toBe(true)
    for (const delta of [
      { schemaVersion: 2 }, { platform: 'ios' }, { versionCode: 0 }, { versionCode: 1.5 },
      { packageName: 'app.cchaha.mobile' }, { certificateSha256: null }, { sha256: 'ff' },
      { size: 0 }, { size: 2 ** 40 }, { version: 'latest' }, { downloadUrl: 'http://other.invalid' },
      { asset: '../test.apk' }, { tag: 'v0.9.6' }, { downloadUrl: apk.downloadUrl + '?token=x' },
    ]) expect(isAndroidUpdate({ ...apk, ...delta })).toBe(false)
  })

  test('refuses old identity and wrong signers, skips installed or newer builds', async () => {
    for (const [change, expected] of [
      [{ packageName: 'app.cchaha.mobile' }, { phase: 'failed', issue: 'identity' }],
      [{ certificateSha256: 'b'.repeat(64) }, { phase: 'failed', issue: 'signature' }],
      [{ versionCode: 15 }, { phase: 'current' }],
      [{ versionCode: 16 }, { phase: 'current' }],
    ] as const) {
      const f = fixture()
      Object.assign(f.installed, change)
      await f.updater.focus()
      await f.updater.download()
      await f.updater.install()
      expect(f.state()).toMatchObject(expected)
      expect(f.writes).toEqual([])
      expect(f.launches).toEqual([])
    }
  })

  test('never bypasses a malformed direct manifest via a paired desktop', async () => {
    const calls: string[] = []
    const f = fixture(async url => {
      calls.push(url)
      return url === androidManifestUrl ? Response.json({ ...apk, size: undefined }) : Response.json(apk)
    })
    await f.updater.focus(relay)
    expect(f.state().issue).toBe('manifest')
    expect(calls).toEqual([androidManifestUrl])
  })
})

describe('Android APK delivery', () => {
  test('stream interruption on GitHub continues only through the same APK on the paired desktop', async () => {
    const calls: string[] = []
    const f = fixture(async (url, init) => {
      calls.push(url)
      const headers = new Headers(init.headers)
      expect(init.credentials).toBe('omit')
      if (url.startsWith(relayUrl)) {
        expect(init.redirect).toBe('error')
        expect(headers.get('Authorization')).toBe('Bearer fake-token')
        expect(headers.get('Origin')).toBe(relay.host.url)
        if (url === relayUrl) return Response.json(apk)
        expect(headers.get('Range')).toBe('bytes=3-')
        return partial(3)
      }
      expect(headers.has('Authorization')).toBe(false)
      expect(headers.has('Origin')).toBe(false)
      if (url === androidManifestUrl) return Response.json(apk)
      return new Response(bytes.slice(0, 3))
    })
    await f.updater.focus(relay)
    await f.updater.download()
    expect(f.state()).toMatchObject({ phase: 'ready', source: 'relay', bytes: 8 })
    expect(calls).toEqual([androidManifestUrl, apk.downloadUrl, relayUrl, relayUrl + '/apk?tag=v0.9.0&sha256=' + apk.sha256])
    expect(f.writes).toEqual([0, 3])
    expect(f.open()).toBe(0)
    expect(f.launches).toEqual([])
    await f.updater.install()
    expect(f.verified).toEqual([15, 15])
    expect(f.launches).toEqual(['15-' + apk.sha256])
  })

  test('relay can serve the manifest when GitHub is offline and must not redirect', async () => {
    const f = fixture(async url => {
      if (url === androidManifestUrl) throw new Error('offline')
      if (url === relayUrl) return Response.json(apk)
      return new Response(bytes)
    })
    await f.updater.focus(relay)
    await f.updater.download()
    expect(f.state()).toMatchObject({ phase: 'ready', source: 'relay' })
    for (const [response, issue] of [
      [Object.defineProperty(Response.json(apk), 'redirected', { value: true }), 'mismatch'],
      [Object.defineProperty(Response.json(apk), 'url', { value: 'https://other.example' }), 'mismatch'],
      [new Response('', { status: 404 }), 'desktop'],
    ] as const) {
      const other = fixture(async url => url === androidManifestUrl ? new Response('', { status: 503 }) : response)
      await other.updater.focus(relay)
      expect(other.state().issue).toBe(issue)
    }
  })

  test('different desktop APK never receives any byte request or replaces the direct candidate', async () => {
    for (const change of [
      { versionCode: 20 }, { sha256: 'd'.repeat(64) }, { size: 7 }, { certificateSha256: 'b'.repeat(64) },
    ]) {
      const calls: string[] = []
      const f = fixture(async url => {
        calls.push(url)
        if (url === androidManifestUrl) return Response.json(apk)
        if (url === relayUrl) return Response.json({ ...apk, ...change })
        throw new Error('offline')
      })
      await f.updater.focus(relay)
      await f.updater.download()
      expect(f.state().issue).toBe('mismatch')
      expect(calls).toEqual([androidManifestUrl, apk.downloadUrl, relayUrl])
      expect(f.writes).toEqual([])
    }
  })

  test('a restart restores the partial file and a full cache is always reverified', async () => {
    let requests = 0
    const f = fixture(async (url, init) => {
      if (url === androidManifestUrl) return Response.json(apk)
      requests++
      if (requests === 1) return new Response(bytes.slice(0, 4))
      expect(new Headers(init.headers).get('Range')).toBe('bytes=4-')
      return partial(4)
    })
    await f.updater.focus()
    await f.updater.download()
    expect(f.state()).toMatchObject({ phase: 'available', issue: 'network', bytes: 4 })
    f.updater.blur()
    const restarted = f.makeUpdater()
    await restarted.focus()
    expect(f.state().bytes).toBe(4)
    await restarted.download()
    expect(f.state().phase).toBe('ready')
    restarted.blur()
    await f.makeUpdater().focus()
    expect(f.state().phase).toBe('ready')
    expect(requests).toBe(2)
    expect(f.verified).toEqual([15, 15])
    expect(f.open()).toBe(0)
  })

  test('a 200 that ignores Range replaces partial bytes, malformed ranges cannot append', async () => {
    const f = fixture()
    f.seed(name(apk), bytes.slice(0, 3))
    await f.updater.focus()
    await f.updater.download()
    expect(f.writes).toEqual([0])
    expect(f.files.get(name(apk))?.data).toEqual(bytes)
    for (const range of ['bytes 0-7/8', 'bytes 3-7/9', 'bytes 3-5/8']) {
      const bad = fixture(async url => url === androidManifestUrl ? Response.json(apk) : partial(3, bytes.slice(3), range))
      bad.seed(name(apk), bytes.slice(0, 3))
      await bad.updater.focus()
      await bad.updater.download()
      expect(bad.state().issue).toBe('integrity')
      expect(bad.writes).toEqual([])
    }
  })

  test('an unsatisfiable resume retries once from zero, preserving the prefix until the server answers', async () => {
    const ranges: (string | null)[] = []
    const f = fixture(async (url, init) => {
      if (url === androidManifestUrl) return Response.json(apk)
      ranges.push(new Headers(init.headers).get('Range'))
      if (ranges.length === 1) return new Response(null, { status: 416 })
      expect(f.files.get(name(apk))?.data).toEqual(bytes.slice(0, 3))
      return new Response(bytes)
    })
    f.seed(name(apk), bytes.slice(0, 3))
    await f.updater.focus()
    await f.updater.download()
    expect(ranges).toEqual(['bytes=3-', null])
    expect(f.state().phase).toBe('ready')
    expect(f.writes).toEqual([0])
  })

  test('a corrupt range is discarded before retry, and a missing relay remains recoverable via direct', async () => {
    let count = 0
    const f = fixture(async (url, init) => {
      if (url === androidManifestUrl) return Response.json(apk)
      if (url === relayUrl) return new Response(null, { status: 404 })
      count++
      if (count === 1) return partial(3, bytes.slice(3), 'bytes 1-7/8')
      expect(new Headers(init.headers).has('Range')).toBe(false)
      if (count === 2) return new Response(null, { status: 503 })
      return new Response(bytes)
    })
    f.seed(name(apk), bytes.slice(0, 3))
    await f.updater.focus(relay)
    await f.updater.download()
    expect(f.state().issue).toBe('integrity')
    expect(f.files.has(name(apk))).toBe(false)
    await f.updater.download()
    expect(f.state().issue).toBe('desktop')
    await f.updater.download()
    expect(f.state().phase).toBe('ready')
  })

  test('a bad hash, extra bytes or native package/signature failure never enters the installer', async () => {
    for (const broken of [bytes.slice().reverse(), new Uint8Array(9)]) {
      const f = fixture(async url => url === androidManifestUrl ? Response.json(apk) : new Response(broken))
      await f.updater.focus()
      await f.updater.download()
      await f.updater.install()
      expect(f.state().issue).toBe('integrity')
      expect(f.launches).toEqual([])
      expect(f.open()).toBe(0)
    }
    for (const result of ['identity', 'signature', 'integrity'] as const) {
      const f = fixture()
      await f.updater.focus()
      await f.updater.download()
      f.native.verify = async () => result
      await f.updater.install()
      expect(f.state().issue).toBe(result)
      expect(f.files.has(name(apk))).toBe(false)
      expect(f.launches).toEqual([])
    }
  })

  test('expiration before resume or install, and system cache eviction invalidate the file', async () => {
    const f = fixture()
    f.seed(name(apk), bytes.slice(0, 3))
    f.seed('unrelated', bytes)
    f.advance(24 * 60 * 60 * 1000)
    await f.updater.focus()
    expect(f.state().bytes).toBe(0)
    expect(f.files.has('unrelated')).toBe(true)
    await f.updater.download()
    f.advance(24 * 60 * 60 * 1000)
    await f.updater.install()
    expect(f.state().issue).toBe('expired')
    await f.updater.download()
    f.files.delete(name(apk))
    await f.updater.install()
    expect(f.state().issue).toBe('expired')
    expect(f.launches).toEqual([])
  })

  test('unknown sources settings require another tap, a second verify and a single installer invocation', async () => {
    const f = fixture()
    const open = f.native.openInstaller
    f.native.openInstaller = () => 'permission'
    await f.updater.focus()
    await f.updater.download()
    await f.updater.install()
    expect(f.state().phase).toBe('permission')
    expect(f.launches).toEqual([])
    f.native.openInstaller = open
    await Promise.all([f.updater.install(), f.updater.install()])
    expect(f.launches).toHaveLength(1)
    expect(f.verified).toHaveLength(3)
  })
})

describe('update cancellation and replacement', () => {
  test('cancel releases a blocked reader immediately, retains a safe prefix and resumes once', async () => {
    let canceled = 0
    let attempts = 0
    const prefixWritten = Promise.withResolvers<void>()
    const f = fixture(async (url, init) => {
      if (url === androidManifestUrl) return Response.json(apk)
      if (attempts++) {
        expect(new Headers(init.headers).get('Range')).toBe('bytes=3-')
        return partial(3)
      }
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(bytes.slice(0, 3)) },
        pull() { setTimeout(() => prefixWritten.resolve(), 0) },
        cancel() { canceled++ },
      }))
    })
    await f.updater.focus()
    const pending = f.updater.download()
    await prefixWritten.promise
    expect(f.state().bytes).toBe(3)
    f.updater.cancel()
    expect(canceled).toBe(1)
    await pending
    expect(f.open()).toBe(0)
    expect(f.state().phase).toBe('available')
    await Promise.all([f.updater.download(), f.updater.download()])
    expect(f.state().phase).toBe('ready')
    expect(f.writes).toEqual([0, 3])
  })

  test('a late manifest or binary from an old request cannot replace the new release', async () => {
    for (const stall of ['manifest', 'download']) {
      const blocked = Promise.withResolvers<Response>()
      const started = Promise.withResolvers<void>()
      let latest = apk
      const f = fixture(async url => {
        if (url === androidManifestUrl && (latest === newer || stall === 'download')) return Response.json(latest)
        if (latest === newer) return new Response(bytes.slice(0, 7))
        started.resolve()
        return blocked.promise
      })
      const first = f.updater.focus()
      if (stall === 'download') await first
      const pending = stall === 'manifest' ? first : f.updater.download()
      await started.promise
      latest = newer
      await f.updater.check()
      await f.updater.download()
      blocked.resolve(stall === 'manifest' ? Response.json(apk) : new Response(bytes))
      await pending
      expect(f.state()).toMatchObject({ apk: newer, phase: 'ready' })
      expect([...f.files.keys()]).toEqual([name(newer)])
      expect(f.open()).toBe(0)
    }
  })

  test('late failure and success of a native verification cannot delete new bytes or launch an installer', async () => {
    for (const outcome of ['verified', 'integrity'] as const) {
      let latest = apk
      const f = fixture(async url => url === androidManifestUrl ? Response.json(latest) : new Response(bytes.slice(0, latest.size)))
      await f.updater.focus()
      await f.updater.download()
      const result = Promise.withResolvers<typeof outcome>()
      const verify = f.native.verify
      f.native.verify = () => result.promise
      const pending = f.updater.install()
      f.native.verify = verify
      latest = newer
      await f.updater.check()
      await f.updater.download()
      result.resolve(outcome)
      await pending
      expect(f.launches).toEqual([])
      expect(f.state()).toMatchObject({ phase: 'ready', apk: newer })
      expect([...f.files.keys()]).toEqual([name(newer)])
    }
  })

  test('a stale desktop after restart cannot downgrade or swap a cached version', async () => {
    const f = fixture()
    for (const target of [newer, { ...newer, versionCode: apk.versionCode }]) {
      f.files.clear()
      f.seed(name(target), bytes.slice(0, 3))
      await f.makeUpdater().focus()
      expect(f.state().issue).toBe('mismatch')
      expect([...f.files.keys()]).toEqual([name(target)])
    }
  })
})
