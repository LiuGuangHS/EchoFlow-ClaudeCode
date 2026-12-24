import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { PRODUCT_IDENTITY } from '../../utils/productIdentity.generated.js'
import { MobileUpdateService } from '../services/mobileUpdateService.js'
import { handleMobileUpdateApi, isMobileUpdateRoute } from './mobileUpdate.js'

const root = 'https://paired.example/api/mobile-update/android'
const bytes = Buffer.from('PK fixture bytes')
const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
const tag = 'v0.9.0'
const repo = PRODUCT_IDENTITY.repoUrl
const releaseUrl = `https://api.github.com/repos${new URL(repo).pathname}/releases/latest`
const asset = `${PRODUCT_IDENTITY.mobileArtifactPrefix}-0.1.5-fixture.apk`
const urlFor = (name: string) => `${repo}/releases/download/${tag}/${name}`
const manifest = {
  platform: 'android', schemaVersion: 1, destination: 'github-release', version: '0.1.5',
  tag, asset, size: bytes.length, sha256: sha(bytes), packageName: PRODUCT_IDENTITY.mobilePackage,
  versionCode: 15, certificateSha256: 'd'.repeat(64), downloadUrl: urlFor(asset),
}
const apk = '/apk?tag=' + tag + '&sha256=' + manifest.sha256
const desktop = 'Bearer native_' + 'a'.repeat(43)
const access = {
  remoteBrowser: true, remoteDeviceId: 'paired', remoteDeviceExpiresAt: Date.now() + 60_000,
  mobileUpdateAccess: { kind: 'native' as const, isCurrent: () => true },
}
const attachment = (name: string, data: Uint8Array | string) => ({
  name, state: 'uploaded', size: Buffer.byteLength(data), digest: 'sha256:' + sha(data), browser_download_url: urlFor(name),
})

function fixture(options: {
  descriptor?: object
  release?: object
  attachment?: object
  redirect?: string
  body?: (headers: Headers, signal: AbortSignal) => Response
} = {}) {
  const calls: { url: string; headers: Headers; init: RequestInit }[] = []
  const json = JSON.stringify({ ...manifest, ...options.descriptor })
  const descriptor = attachment('mobile-release-android.json', json)
  const release = {
    draft: false, prerelease: false, tag_name: tag,
    assets: [descriptor, { ...attachment(asset, bytes), ...options.attachment }], ...options.release,
  }
  const service = new MobileUpdateService(async (url, init) => {
    const headers = new Headers(init.headers)
    calls.push({ url, headers, init })
    if (url === releaseUrl) return Response.json(release)
    if (url === descriptor.browser_download_url) return new Response(json)
    if (url === manifest.downloadUrl && options.redirect) return Response.redirect(options.redirect, 302)
    if (url !== (options.redirect ?? manifest.downloadUrl)) throw new Error('unexpected request')
    if (options.body) return options.body(headers, init.signal!)
    const range = headers.get('range')?.match(/^bytes=(\d+)-(\d+)$/)
    if (!range) return new Response(bytes)
    return new Response(bytes.subarray(Number(range[1]), Number(range[2]) + 1), {
      status: 206, headers: { 'Content-Range': `bytes ${range[1]}-${range[2]}/${bytes.length}` },
    })
  })
  function run(
    suffix = '',
    init: RequestInit = {},
    context: Parameters<typeof handleMobileUpdateApi>[2] = access,
    bearer = desktop,
  ) {
    const headers = new Headers(init.headers)
    if (bearer) headers.set('Authorization', bearer)
    const req = new Request(root + suffix, { ...init, headers })
    return handleMobileUpdateApi(req, new URL(req.url), context, service)
  }
  return { run, calls }
}

describe('paired Android release relay', () => {
  test('requires listener-verified LAN or live native pairing, never a caller-supplied identity', async () => {
    const { run, calls } = fixture()
    for (const context of [
      {}, { remoteBrowser: true }, { remoteDeviceId: 'paired' },
      { ...access, remoteDeviceId: undefined }, { ...access, remoteDeviceExpiresAt: 0 },
      { ...access, mobileUpdateAccess: { kind: 'native' as const, isCurrent: () => false } },
    ]) {
      expect([401, 403]).toContain((await run('', { headers: { 'X-Device-Id': 'paired' } }, context)).status)
    }
    expect((await run('', { headers: { Cookie: 'fake=browser' } }, access, '')).status).toBe(401)
    expect((await run('', {}, access, 'Bearer not-native')).status).toBe(403)
    expect(calls).toHaveLength(0)
    const response = await run('', {}, { mobileUpdateAccess: { kind: 'lan', isCurrent: () => true } }, 'Bearer fake-lan')
    expect(await response.json()).toEqual(manifest)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  test('the public allowlist and business handler accept only the two exact GETs', async () => {
    const { run, calls } = fixture()
    expect(isMobileUpdateRoute(new URL(root), 'GET')).toBe(true)
    expect(isMobileUpdateRoute(new URL(root + apk), 'GET')).toBe(true)
    for (const suffix of ['/apk', '/', '/other', '?url=https://example.invalid', apk + '&tag=' + tag, apk + '&sha256=' + manifest.sha256, apk + '&asset=x']) {
      expect(isMobileUpdateRoute(new URL(root + suffix), 'GET')).toBe(false)
      expect((await run(suffix)).status).toBe(400)
    }
    expect(isMobileUpdateRoute(new URL(root), 'POST')).toBe(false)
    expect((await run('', { method: 'POST' })).status).toBe(405)
    expect(calls).toHaveLength(0)
  })

  test('locks the tag, manifest, APK name, package and GitHub-published digest before fetching bytes', async () => {
    for (const options of [
      { release: { draft: true } }, { release: { prerelease: true } }, { release: { tag_name: 'nightly' } },
      { release: { assets: [] } }, { descriptor: { tag: 'v0.9.1' } }, { descriptor: { size: 123 } },
      { descriptor: { certificateSha256: '' } }, { descriptor: { packageName: 'app.cchaha.mobile' } },
      { descriptor: { downloadUrl: 'https://other.example/installer.apk' } },
      { attachment: { state: 'started' } }, { attachment: { browser_download_url: 'https://other.example/apk' } },
      { attachment: { digest: 'sha256:' + 'a'.repeat(64) } },
    ]) {
      const { run, calls } = fixture(options)
      expect((await run(apk)).status).toBe(502)
      expect(calls.every(call => call.url === releaseUrl || call.url === urlFor('mobile-release-android.json'))).toBe(true)
    }
    for (const stale of [apk.replace(tag, 'v0.8.0'), apk.replace(manifest.sha256, 'b'.repeat(64))]) {
      const { run, calls } = fixture()
      expect((await run(stale)).status).toBe(409)
      expect(calls).toHaveLength(2)
    }
  })

  test('passes Range only to the pinned asset and its HTTPS delivery host, discarding all client secrets', async () => {
    const redirect = 'https://release-assets.githubusercontent.com/binary?ticket=fixture'
    const { run, calls } = fixture({ redirect })
    const response = await run(apk, { headers: { Range: 'bytes=3-', Cookie: 'fake=1', Origin: 'https://paired.example' } })
    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe('bytes 3-15/16')
    expect(response.headers.get('content-length')).toBe('13')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(3))
    expect(calls.map(c => c.url)).toEqual([releaseUrl, urlFor('mobile-release-android.json'), manifest.downloadUrl, redirect])
    expect(calls.map(c => c.headers.get('range'))).toEqual([null, null, 'bytes=3-15', 'bytes=3-15'])
    for (const call of calls) {
      expect(call.init.redirect).toBe('manual')
      expect(call.init.credentials).toBe('omit')
      for (const key of ['cookie', 'authorization', 'origin']) expect(call.headers.has(key)).toBe(false)
    }
    for (const bad of ['https://other.example/x', 'http://objects.githubusercontent.com/x', 'https://user@release-assets.githubusercontent.com/x']) {
      const blocked = fixture({ redirect: bad })
      expect((await blocked.run(apk)).status).toBe(502)
      expect(blocked.calls).toHaveLength(3)
    }
  })

  test('normalizes closed and suffix ranges, rejects invalid ranges without requesting the APK', async () => {
    for (const [range, result] of [['bytes=1-2', bytes.subarray(1, 3)], ['bytes=-4', bytes.subarray(-4)]] as const) {
      const response = await fixture().run(apk, { headers: { Range: range } })
      expect(response.status).toBe(206)
      expect(Buffer.from(await response.arrayBuffer())).toEqual(result)
    }
    for (const range of ['bytes=16-', 'bytes=4-1', 'bytes=1-2,7-8', 'bytes=-', 'bad']) {
      const { run, calls } = fixture()
      const response = await run(apk, { headers: { Range: range } })
      expect(response.status).toBe(416)
      expect(response.headers.get('content-range')).toBe('bytes */16')
      expect(calls).toHaveLength(2)
    }
  })

  test('forwards upstream 416 or a verified whole 200, rejects lying range headers and corrupt bodies', async () => {
    const request = { headers: { Range: 'bytes=3-' } }
    const missing = fixture({ body: () => new Response(null, { status: 416, headers: { 'content-range': 'bytes */16' } }) })
    expect((await missing.run(apk, request)).status).toBe(416)
    const whole = await fixture({ body: () => new Response(bytes) }).run(apk, request)
    expect(whole.status).toBe(200)
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(bytes)
    for (const headers of [{ 'content-range': 'bytes 1-15/16' }, { 'content-range': 'bytes 3-15/16', 'content-length': '16' }]) {
      const invalid = fixture({ body: () => new Response(bytes, { status: 206, headers }) })
      expect((await invalid.run(apk, request)).status).toBe(502)
    }
    for (const payload of [Buffer.alloc(16), bytes.subarray(0, 5), Buffer.alloc(20)]) {
      const response = await fixture({ body: () => new Response(payload) }).run(apk)
      await expect(response.arrayBuffer()).rejects.toThrow()
    }
  })

  test('request abort, device revocation and downstream cancellation release the stalled upstream', async () => {
    for (const reason of ['request', 'revoke', 'cancel']) {
      const client = new AbortController()
      const revoke = new AbortController()
      let canceled = 0
      let upstream: AbortSignal | undefined
      const { run } = fixture({ body: (_, signal) => {
        upstream = signal
        return new Response(new ReadableStream({
          start(controller) { controller.enqueue(bytes.subarray(0, 4)) },
          cancel() { canceled++ },
        }))
      } })
      const context = { ...access, mobileUpdateAccess: { ...access.mobileUpdateAccess, signal: revoke.signal } }
      const response = await run(apk, { signal: client.signal }, context)
      const reader = response.body!.getReader()
      expect((await reader.read()).value).toEqual(bytes.subarray(0, 4))
      if (reason === 'cancel') await reader.cancel()
      else {
        if (reason === 'revoke') revoke.abort()
        else client.abort()
        await expect(reader.read()).rejects.toThrow()
      }
      expect(upstream?.aborted).toBe(true)
      expect(canceled).toBe(1)
    }
  })
})
