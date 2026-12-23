import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { lstat, open, readdir, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { CancellationError, type DownloadOptions } from 'builder-util-runtime'
import type { ElectronUpdateFileInfo } from './updater'

type Download = (url: URL, destination: string, options: DownloadOptions) => Promise<string>
type Session = { fetch: typeof fetch }
type UpdateTransport = { httpExecutor?: { download?: Download }, netSession?: Session }

// The updater empties pending/ on failure. Store partials beside it, keyed by digest.
async function partialFile(destination: string, sha512: string, total: number) {
  const root = dirname(dirname(destination))
  const name = 'echoflow-' + Buffer.from(sha512, 'base64').toString('hex') + '.part'
  const path = join(root, name)
  let offset = 0
  for (const entry of await readdir(root)) {
    if (!/^echoflow-[a-f0-9]{128}[.]part$/.test(entry)) continue
    const file = join(root, entry)
    const stat = await lstat(file)
    if (!stat.isFile() || stat.nlink !== 1) {
      if (file === path) return null
      continue
    }
    if (file !== path || stat.size > total || !stat.size) await unlink(file)
    else offset = stat.size
  }
  return { path, offset }
}

async function transfer(session: Session, url: URL, path: string, offset: number,
  total: number, options: DownloadOptions, controller: AbortController) {
  const { signal } = controller
  const headers: Record<string, string> = { Accept: '*/*' }
  if (offset) headers.Range = 'bytes=' + offset + '-'
  // Match the executor's one-minute inactivity timeout, not a whole-file deadline.
  const timeout = setTimeout(() => controller.abort(new Error('Update download timed out')), 60_000)
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const response = await session.fetch(url.href, { signal, headers, credentials: 'omit', cache: 'no-store' })
    reader = response.body?.getReader()
    if (!reader) return false
    const hadPartial = offset > 0
    const expectedRange = 'bytes ' + offset + '-' + (total - 1) + '/' + total
    if (response.status === 200) offset = 0
    else if (!offset || response.status !== 206 || response.headers.get('content-range') !== expectedRange) return false
    const length = response.headers.get('content-length')
    if (length !== null && length !== String(total - offset)) return false
    if (response.status === 206 && !length) return false
    const flags = constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0)
    const output = await open(path, hadPartial ? flags : flags | constants.O_CREAT | constants.O_EXCL, 0o600)
    try {
      const stat = await output.stat()
      if (!stat.isFile() || stat.nlink !== 1 || (offset && stat.size !== offset)) return false
      if (!offset && hadPartial) await output.truncate()
      let transferred = offset
      let reported = 0
      const start = Date.now()
      let nextReport = start
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        timeout.refresh()
        transferred += value.byteLength
        if (transferred > total) return false
        await output.writeFile(value)
        const now = Date.now()
        if (now >= nextReport || transferred === total) {
          options.onProgress?.({
            transferred, total, delta: transferred - reported, percent: 100 * transferred / total,
            bytesPerSecond: (transferred - offset) * 1000 / Math.max(1, now - start),
          })
          nextReport = now + 500
          reported = transferred
        }
      }
      if (transferred !== total) throw new Error('Incomplete update download')
      return true
    } finally {
      await output.close()
    }
  } finally {
    clearTimeout(timeout)
    await reader?.cancel().catch(() => {})
  }
}

export function enableFullUpdateResume(updater: object, files: () => ElectronUpdateFileInfo[] | undefined) {
  const host = updater as UpdateTransport
  const executor = host.httpExecutor
  if (!executor?.download || !('netSession' in host)) return
  const download = executor.download.bind(executor)
  executor.download = async (url, destination, options) => {
    const fallback = () => download(url, destination, options)
    const { sha512, cancellationToken } = options
    const total = files()?.find(file => file.sha512 === sha512)?.size
    // Leave authenticated and custom-header requests to the upstream executor.
    if (!total || !Number.isSafeInteger(total) || total < 1 || !sha512 || !/^[A-Za-z0-9+/]{85}[AQgw]==$/.test(sha512)
      || (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
      || basename(dirname(destination)) !== 'pending' || url.username || url.password
      || Object.entries(options.headers ?? {}).some(([key, value]) => key.toLowerCase() !== 'accept' || value !== '*/*')) return fallback()
    const session = host.netSession
    if (!session?.fetch) return fallback()
    const partial = await partialFile(destination, sha512, total).catch(() => null)
    if (!partial) return fallback()
    const { path, offset } = partial
    const controller = new AbortController()
    const cancel = () => controller.abort()
    if (cancellationToken.cancelled) throw new CancellationError()
    cancellationToken.once('cancel', cancel)
    try {
      if (offset === total || await transfer(session, url, path, offset, total, options, controller)) {
        const hash = createHash('sha512')
        for await (const chunk of createReadStream(path, { signal: controller.signal })) hash.update(chunk)
        if (hash.digest('base64') === sha512) {
          if (cancellationToken.cancelled) throw new CancellationError()
          await rename(path, destination)
          return destination
        }
        if (!offset) {
          await unlink(path)
          throw new Error('Update SHA512 checksum mismatch')
        }
      }
      await unlink(path).catch(() => {})
    } catch (error) {
      if (cancellationToken.cancelled) throw new CancellationError()
      throw error
    } finally {
      cancellationToken.off('cancel', cancel)
    }
    if (cancellationToken.cancelled) throw new CancellationError()
    return fallback()
  }
}
