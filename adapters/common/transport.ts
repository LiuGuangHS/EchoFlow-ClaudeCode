import { adapterMigrationLifecycle } from './migration-lifecycle.js'

export type TransportOptions = { timeoutMs?: number; signal?: AbortSignal }

/** Bound both the transport and the awaiting queue, including SDK calls that ignore abort. */
export async function withDeadline<T>(
  label: string,
  operation: (signal: AbortSignal) => Promise<T>,
  { timeoutMs = 30_000, signal: parent = adapterMigrationLifecycle.signal }: TransportOptions = {},
): Promise<T> {
  parent.throwIfAborted()
  const controller = new AbortController()
  const signal = controller.signal
  const cancel = () => controller.abort(parent.reason)
  const expired = Promise.withResolvers<never>()
  const reject = () => expired.reject(signal.reason)
  signal.addEventListener('abort', reject, { once: true })
  parent.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => controller.abort(new DOMException(`${label} timed out`, 'TimeoutError')), timeoutMs)
  try {
    return await Promise.race([operation(signal), expired.promise])
  } finally {
    clearTimeout(timer)
    parent.removeEventListener('abort', cancel)
    signal.removeEventListener('abort', reject)
  }
}

export async function readResponseBytes(response: Response, signal: AbortSignal, maxBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    const chunks: Buffer[] = []
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return Buffer.concat(chunks, size)
      size += value.byteLength
      if (size > maxBytes) throw Error('IM response exceeds size limit')
      chunks.push(Buffer.from(value))
    }
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}
