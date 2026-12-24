import { connectionHeaders, hostOrigin } from './connection'
import { androidManifestUrl, isAndroidUpdate, sameApk, type AndroidUpdate } from './androidUpdateManifest'
import type { Host } from './types'
import type { DownloadFetch } from './workspaceDownload'

export type UpdateRelay = { host: Host; credential: string }
export type UpdateSource = 'direct' | 'relay'
export type UpdateIssue = 'network' | 'desktop' | 'manifest' | 'mismatch' | 'integrity' |
  'identity' | 'signature' | 'storage' | 'installer' | 'expired' | 'unavailable'

export class UpdateError extends Error {
  constructor(readonly issue: UpdateIssue) {
    super(issue)
  }
}

export type ApkWriter = { write(bytes: Uint8Array): void; close(): void }

const relayPath = '/api/mobile-update/android'
const maxManifestBytes = 64 * 1024
const githubHosts = ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']

type ResponseHeaders = Awaited<ReturnType<DownloadFetch>>
type Sink = { write(bytes: Uint8Array): void; finish(): void; close?(): void }

/** Only the paired origin gets connection headers. Public GitHub release assets use HTTPS redirects. */
async function stream(
  fetch: DownloadFetch,
  signal: AbortSignal,
  relay: UpdateRelay | undefined,
  path: string,
  offset: number,
  start: (response: ResponseHeaders) => Sink
) {
  const url = relay ? hostOrigin(relay.host) + path : path
  const headers: Record<string, string> = {
    ...(relay ? connectionHeaders(relay.host, relay.credential) : {}),
    'Accept-Encoding': 'identity',
    'Cache-Control': 'no-cache',
  }
  if (offset) headers.Range = `bytes=${offset}-`
  const controller = new AbortController()
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let sink: Sink | undefined
  const abort = () => {
    controller.abort()
    // Some transports do not wake a pending read when only fetch's signal is aborted.
    void reader?.cancel().catch(() => {})
    reader = undefined
    sink?.close?.()
    sink = undefined
  }
  if (signal.aborted) throw new UpdateError('network')
  signal.addEventListener('abort', abort, { once: true })
  let timer = setTimeout(abort, 15_000)
  let finished = false
  try {
    const response = await fetch(url, {
      headers, signal: controller.signal, redirect: relay ? 'error' : 'follow', credentials: 'omit',
    })
    reader = response.body?.getReader()
    if (controller.signal.aborted) throw new UpdateError('network')
    if (relay) {
      if (response.redirected || (response.url && response.url !== url)) throw new UpdateError('mismatch')
      if (response.status === 404 || response.status === 501) throw new UpdateError('desktop')
    } else if (response.url) {
      const final = new URL(response.url)
      if (final.protocol !== 'https:' || !githubHosts.includes(final.host)) throw new UpdateError('mismatch')
    }
    if (offset > 0 && response.status === 416) return 'restart'
    if (!response.ok || !reader) throw new UpdateError('network')
    sink = start(response)
    while (true) {
      clearTimeout(timer)
      timer = setTimeout(abort, 30_000)
      const { done, value } = await reader.read()
      // An old reader may resolve even after cancellation, including on a new host.
      if (controller.signal.aborted) throw new UpdateError('network')
      if (done) break
      if (value.length) sink.write(value)
    }
    sink.finish()
    finished = true
  } catch (error) {
    if (error instanceof UpdateError) throw error
    throw new UpdateError('network')
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    if (!finished) abort()
    else sink?.close?.()
  }
}

async function manifest(fetch: DownloadFetch, signal: AbortSignal, relay?: UpdateRelay) {
  const bytes = new Uint8Array(maxManifestBytes)
  let size = 0
  await stream(fetch, signal, relay, relay ? relayPath : androidManifestUrl, 0, response => {
    if (response.status !== 200) throw new UpdateError('manifest')
    return {
      write(chunk) {
        if (size + chunk.length > bytes.length) throw new UpdateError('manifest')
        bytes.set(chunk, size)
        size += chunk.length
      },
      finish() {},
    }
  })
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)))
  } catch {
    throw new UpdateError('manifest')
  }
  if (!isAndroidUpdate(value)) throw new UpdateError('manifest')
  return value
}

export async function checkAndroidUpdate(fetch: DownloadFetch, signal: AbortSignal, relay?: UpdateRelay) {
  try {
    return { apk: await manifest(fetch, signal), source: 'direct' as const }
  } catch (error) {
    if (signal.aborted || !relay || !(error instanceof UpdateError) || error.issue !== 'network') throw error
    return { apk: await manifest(fetch, signal, relay), source: 'relay' as const }
  }
}

function rangeStart(response: ResponseHeaders, offset: number, size: number) {
  const range = response.headers.get('content-range')
  const length = response.headers.get('content-length')
  const encoding = response.headers.get('content-encoding')
  if (encoding && encoding !== 'identity') throw new UpdateError('integrity')
  // A server may legally ignore Range. Truncate before consuming that complete body.
  if (response.status === 200 && !range) offset = 0
  else if (response.status !== 206 || range !== `bytes ${offset}-${size - 1}/${size}`) {
    throw new UpdateError('integrity')
  }
  if (length !== null && length !== String(size - offset)) throw new UpdateError('integrity')
  return offset
}

export async function downloadApk(options: {
  apk: AndroidUpdate
  source: UpdateSource
  fetch: DownloadFetch
  signal: AbortSignal
  relay?: UpdateRelay
  offset: number
  open(offset: number): ApkWriter
  progress(bytes: number, source: UpdateSource): void
}) {
  const { apk, fetch, signal, relay } = options
  let offset = options.offset
  async function receive(source: UpdateSource) {
    let path = apk.downloadUrl
    if (source === 'relay') {
      if (!relay) throw new UpdateError('desktop')
      const remote = await manifest(fetch, signal, relay)
      if (!sameApk(apk, remote)) throw new UpdateError('mismatch')
      path = `${relayPath}/apk?tag=${remote.tag}&sha256=${apk.sha256}`
    }
    const request = () => stream(fetch, signal, source === 'relay' ? relay : undefined, path, offset, response => {
      offset = rangeStart(response, offset, apk.size)
      const writer = options.open(offset)
      options.progress(offset, source)
      return {
        write(chunk) {
          if (offset + chunk.length > apk.size) throw new UpdateError('integrity')
          writer.write(chunk)
          offset += chunk.length
          options.progress(offset, source)
        },
        finish() {
          if (offset !== apk.size) throw new UpdateError('network')
        },
        close: () => writer.close(),
      }
    })
    if (await request() === 'restart') {
      offset = 0
      await request()
    }
  }
  try {
    await receive(options.source)
  } catch (error) {
    if (signal.aborted || !relay || options.source === 'relay' || offset === apk.size ||
      !(error instanceof UpdateError) || error.issue !== 'network') throw error
    await receive('relay')
  }
}
