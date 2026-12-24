import { test, expect } from 'bun:test'
import { createHash } from 'node:crypto'
import { PRODUCT_IDENTITY } from '../../utils/productIdentity.generated.js'
import { handleMobileUpdateApi } from '../api/mobileUpdate.js'
import { MobileUpdateService } from './mobileUpdateService.js'
import { checkAndroidUpdate, downloadApk } from '../../../mobile/src/core/androidUpdateDownload.js'

test('a paired phone resumes over loopback after a truncated upstream stream and a fresh manifest check', async () => {
  const payload = Buffer.alloc(256 * 1024 + 5, 42)
  const prefix = 64 * 1024
  const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
  const tag = 'v0.9.0'
  const origin = PRODUCT_IDENTITY.repoUrl
  const asset = `${PRODUCT_IDENTITY.mobileArtifactPrefix}-0.1.5-test.apk`
  const urlFor = (name: string) => `${origin}/releases/download/${tag}/${name}`
  const manifest = Buffer.from(JSON.stringify({
    platform: 'android', schemaVersion: 1, destination: 'github-release', version: '0.1.5',
    tag, asset, size: payload.length, sha256: sha256(payload), packageName: PRODUCT_IDENTITY.mobilePackage,
    versionCode: 15, certificateSha256: 'd'.repeat(64), downloadUrl: urlFor(asset),
  }))
  const upload = (name: string, data: Buffer) => ({
    name, state: 'uploaded', size: data.length, digest: 'sha256:' + sha256(data), browser_download_url: urlFor(name),
  })
  const name = 'mobile-release-android.json'
  const requested: (string | null)[] = []
  const service = new MobileUpdateService(async (url, init) => {
    if (url === `https://api.github.com/repos${new URL(origin).pathname}/releases/latest`) {
      return Response.json({ draft: false, prerelease: false, tag_name: tag, assets: [upload(name, manifest), upload(asset, payload)] })
    }
    if (url === urlFor(name)) return new Response(manifest)
    if (url !== urlFor(asset)) throw new Error('unexpected request')
    const range = new Headers(init.headers).get('range')
    requested.push(range)
    if (!range) {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(payload.subarray(0, prefix))
          setTimeout(() => controller.close(), 40)
        },
      }))
    }
    return new Response(payload.subarray(prefix), {
      status: 206, headers: { 'Content-Range': `bytes ${prefix}-${payload.length - 1}/${payload.length}` },
    })
  })
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req) {
      const authorized = req.headers.get('authorization') === 'Bearer fixture-only'
      return handleMobileUpdateApi(req, new URL(req.url), {
        mobileUpdateAccess: { kind: 'lan', isCurrent: () => authorized },
      }, service)
    },
    error: () => new Response(null, { status: 502 }),
  })
  const host = { id: 'fixture', name: 'fixture', url: server.url.origin, auth: 'lan' as const }
  const relay = { host, credential: 'fixture-only' }
  const local = async (url: string, init: RequestInit) => {
    if (new URL(url).origin !== host.url) throw new Error('direct unavailable')
    return fetch(url, init)
  }
  const chunks: Uint8Array[] = []
  let offset = 0
  async function transfer() {
    const signal = new AbortController().signal
    const selected = await checkAndroidUpdate(local, signal, relay)
    return downloadApk({
      ...selected, signal, fetch: local, relay, offset,
      open(start) {
        expect(start).toBe(offset)
        return { write(chunk) { chunks.push(chunk) }, close() {} }
      },
      progress(bytes) { offset = bytes },
    })
  }
  try {
    await expect(transfer()).rejects.toThrow('network')
    expect(offset).toBe(prefix)
    await transfer()
    expect(requested).toEqual([null, `bytes=${prefix}-${payload.length - 1}`])
    expect(sha256(Buffer.concat(chunks))).toBe(sha256(payload))
  } finally {
    await server.stop(true)
  }
})
