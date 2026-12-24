import { createHash } from 'node:crypto'
import { PRODUCT_IDENTITY } from '../../utils/productIdentity.generated.js'
import { isAndroidUpdate, type AndroidUpdate } from '../../../mobile/src/core/androidUpdateManifest.js'

type UpdateFetch = (url: string, init: RequestInit) => Promise<Response>
type ReleaseAsset = { name: string; browser_download_url: string; state: string; size: number; digest?: string | null }
type Release = { draft: boolean; prerelease: boolean; tag_name: string; assets: ReleaseAsset[] }
type ByteRange = { start: number; end: number }

const repo = PRODUCT_IDENTITY.repoUrl
const latest = `https://api.github.com/repos${new URL(repo).pathname}/releases/latest`
const manifestName = 'mobile-release-android.json'
const assetOrigins = new Set(['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'])
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')

function releaseAsset(release: Release, name: string) {
  const matches = release.assets.filter(asset => asset.name === name)
  const asset = matches[0]
  if (matches.length !== 1 || !asset || asset.state !== 'uploaded' ||
      asset.browser_download_url !== `${repo}/releases/download/${release.tag_name}/${name}`) {
    throw new Error('Invalid release attachment')
  }
  return asset
}

export type UpdateRequest = { signal: AbortSignal; isCurrent(): boolean }

function check(request: UpdateRequest) {
  request.signal.throwIfAborted()
  if (!request.isCurrent()) throw new Error('Pairing revoked')
}

async function readJson(response: Response, max: number, request: UpdateRequest, asset?: ReleaseAsset) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing release information')
  const cancel = () => { void reader.cancel().catch(() => {}) }
  request.signal.addEventListener('abort', cancel, { once: true })
  try {
    check(request)
    if (response.status !== 200 || Number(response.headers.get('content-length')) > max) throw new Error('Invalid release response')
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      check(request)
      if (done) break
      size += value.byteLength
      if (size > max) throw new Error('Release information too large')
      chunks.push(value)
    }
    const bytes = Buffer.concat(chunks)
    if (asset && (asset.size !== size || (asset.digest && asset.digest !== digest(bytes)))) throw new Error('Invalid manifest digest')
    return JSON.parse(bytes.toString('utf8')) as unknown
  } finally {
    request.signal.removeEventListener('abort', cancel)
    cancel()
  }
}

/** No URL, headers or credentials from the paired request enter an upstream request. */
export class MobileUpdateService {
  constructor(private readonly request: UpdateFetch = (url, init) => fetch(url, init)) {}

  private async get(url: string, access: UpdateRequest, range?: string) {
    for (let hop = 0; hop <= 2; hop++) {
      check(access)
      const response = await this.request(url, {
        signal: access.signal,
        credentials: 'omit',
        redirect: 'manual',
        headers: {
          'User-Agent': PRODUCT_IDENTITY.slug,
          'Accept-Encoding': 'identity',
          Accept: url === latest ? 'application/vnd.github+json' : 'application/octet-stream',
          ...(range ? { Range: range } : {}),
        },
      })
      if (response.redirected || (response.url && response.url !== url) || !access.isCurrent() || access.signal.aborted) {
        void response.body?.cancel().catch(() => {})
        throw new Error('Unexpected source or revoked access')
      }
      if (![301, 302, 303, 307, 308].includes(response.status)) return response
      void response.body?.cancel().catch(() => {})
      const location = response.headers.get('location')
      if (url === latest || !location) throw new Error('Unexpected release redirect')
      const next = new URL(location, url)
      if (!assetOrigins.has(next.origin) || next.username || next.password || next.hash) throw new Error('Unexpected asset host')
      url = next.href
    }
    throw new Error('Too many release redirects')
  }

  async manifest(access: UpdateRequest): Promise<AndroidUpdate> {
    const request = { ...access, signal: AbortSignal.any([access.signal, AbortSignal.timeout(12_000)]) }
    const release = await readJson(await this.get(latest, request), 1024 * 1024, request) as Release
    if (release?.draft !== false || release.prerelease !== false || !/^v\d+\.\d+\.\d+$/.test(release.tag_name) ||
        !Array.isArray(release.assets)) throw new Error('Expected a published stable release')
    const descriptor = releaseAsset(release, manifestName)
    const manifest = await readJson(await this.get(descriptor.browser_download_url, request), 64 * 1024, request, descriptor)
    if (!isAndroidUpdate(manifest, repo) || manifest.tag !== release.tag_name) throw new Error('Invalid Android manifest')
    const asset = releaseAsset(release, manifest.asset)
    if (asset.size !== manifest.size || asset.digest !== 'sha256:' + manifest.sha256) throw new Error('APK metadata mismatch')
    return manifest
  }

  async download(apk: AndroidUpdate, range: ByteRange | null, access: UpdateRequest): Promise<Response> {
    if (!isAndroidUpdate(apk, repo)) throw new Error('Invalid Android update')
    const stop = new AbortController()
    const signal = AbortSignal.any([access.signal, stop.signal])
    const request = { ...access, signal }
    const requested = range ? `bytes=${range.start}-${range.end}` : undefined
    let timer = setTimeout(() => stop.abort(), 15_000)
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    const cancel = () => {
      clearTimeout(timer)
      void reader?.cancel().catch(() => {})
      stop.abort()
    }
    try {
      const upstream = await this.get(apk.downloadUrl, request, requested)
      reader = upstream.body?.getReader()
      const contentRange = upstream.headers.get('content-range')
      const encoding = upstream.headers.get('content-encoding')
      if (upstream.status === 416 && range && contentRange === `bytes */${apk.size}`) {
        cancel()
        return unsatisfiable(apk.size)
      }
      // A host that ignores Range sends a full 200. The mobile writer truncates on that status.
      const partial = upstream.status === 206 ? range : null
      const expectedRange = partial ? `bytes ${partial.start}-${partial.end}/${apk.size}` : null
      const size = partial ? partial.end - partial.start + 1 : apk.size
      const length = upstream.headers.get('content-length')
      if (!reader || upstream.status !== (partial ? 206 : 200) || contentRange !== expectedRange ||
          (length !== null && length !== String(size)) || (encoding && encoding !== 'identity')) {
        throw new Error('Incorrect APK response')
      }
      const input = reader
      const hash = size === apk.size ? createHash('sha256') : undefined
      let received = 0
      let active = true
      let output: ReadableStreamDefaultController<Uint8Array>
      const finish = () => {
        active = false
        signal.removeEventListener('abort', fail)
        cancel()
      }
      function fail() {
        if (!active) return
        finish()
        output.error(new Error('APK transfer interrupted'))
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          output = controller
          signal.addEventListener('abort', fail, { once: true })
          if (signal.aborted) fail()
        },
        async pull(controller) {
          try {
            check(request)
            clearTimeout(timer)
            timer = setTimeout(() => stop.abort(), 30_000)
            const { done, value } = await input.read()
            if (!active) return
            check(request)
            if (done || (received += value.byteLength) > size) throw new Error('Incorrect APK length')
            hash?.update(value)
            // Withhold the final chunk until EOF and the full-body digest are confirmed.
            // A range is bound to the release asset digest. Android rehashes the assembled file.
            if (received === size) {
              const end = await input.read()
              if (!active) return
              check(request)
              if (!end.done || (hash && hash.digest('hex') !== apk.sha256)) throw new Error('Invalid APK digest')
              controller.enqueue(value)
              controller.close()
              finish()
            } else {
              controller.enqueue(value)
            }
          } catch {
            fail()
          }
        },
        cancel: finish,
      })
      return new Response(body, {
        status: upstream.status,
        headers: {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Length': String(size),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, no-store, no-transform',
          'X-Content-Type-Options': 'nosniff',
          ETag: `"${apk.sha256}"`,
          ...(expectedRange ? { 'Content-Range': expectedRange } : {}),
        },
      })
    } catch (error) {
      cancel()
      throw error
    }
  }
}

export function unsatisfiable(size: number) {
  return new Response(null, { status: 416, headers: {
    'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
  } })
}
