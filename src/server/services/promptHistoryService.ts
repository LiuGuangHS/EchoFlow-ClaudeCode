import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { parseReferences } from '../../history.js'
import { getClaudeConfigHomeDir, isEnvTruthy } from '../../utils/envUtils.js'
import { lock, withLease } from '../../utils/lockfile.js'
import { ApiError } from '../middleware/errorHandler.js'
import { isSideChatId } from './sideChatRegistry.js'
import { HISTORY_PAGE_BYTES, HISTORY_RECORD_BYTES, HISTORY_SCAN_BYTES, withHistoryReadBudget } from './boundedSessionHistory.js'

export const MAX_PROMPT_BYTES = 64 * 1024
export const MAX_PROMPTS = 100
export type PromptHistoryScope = { project: string; projectRoot?: string; sessionId?: string; sessionOnly?: boolean }
type Entry = { display: string; timestamp: number; sessionId?: string }

const denied = () => new ApiError(403, 'Prompt history is unavailable', 'FORBIDDEN')
const changed = () => ApiError.conflict('Prompt history changed')
const historyPath = () => path.join(getClaudeConfigHomeDir(), 'history.jsonl')

export function projectIdentity(value: string): string {
  const resolved = path.resolve(value)
  if (process.platform === 'win32') return resolved.toLowerCase()
  return process.platform === 'darwin' ? resolved.normalize('NFC') : resolved
}

async function verifyFile(file: string, handle: fs.FileHandle) {
  const opened = await handle.stat()
  const current = await fs.lstat(file)
  if (!opened.isFile() || !current.isFile() || current.nlink !== 1 || opened.nlink !== 1 ||
    opened.dev !== current.dev || opened.ino !== current.ino) throw denied()
  return opened.size
}

async function openHistory(file: string, write: boolean) {
  const flags = write ? constants.O_RDWR | constants.O_APPEND | constants.O_CREAT : constants.O_RDONLY
  const current = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (current && (!current.isFile() || current.nlink !== 1)) throw denied()
  const handle = await fs.open(file, flags | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), 0o600)
  try {
    const size = await verifyFile(file, handle)
    return { handle, size }
  } catch (error) {
    await handle.close()
    throw error
  }
}

// Keep a single verified descriptor and a bounded suffix even if the CLI wrote
// an enormous pasted entry. Split on LF bytes before decoding multibyte text.
async function* reverseLines(handle: fs.FileHandle, size: number, signal: AbortSignal) {
  const floor = Math.max(0, size - HISTORY_SCAN_BYTES)
  let carry: Buffer | null = Buffer.alloc(0)
  while (size > floor) {
    signal.throwIfAborted()
    const length = Math.min(size - floor, 64 * 1024)
    size -= length
    const chunk = Buffer.alloc(length)
    const { bytesRead } = await handle.read(chunk, 0, length, size)
    if (bytesRead !== length) throw changed()
    signal.throwIfAborted()
    let end = length
    while (end > 0) {
      const lf = chunk.lastIndexOf(10, end - 1)
      const part = chunk.subarray(lf + 1, end)
      if (carry && part.length + carry.length > HISTORY_RECORD_BYTES) carry = null
      if (carry && part.length) carry = carry.length ? Buffer.concat([part, carry]) : part
      if (lf < 0) break
      if (carry?.length) yield carry
      carry = Buffer.alloc(0)
      end = lf
    }
  }
  if (!floor && carry?.length) yield carry
}

function displayText(display: string, pasted: unknown): string | undefined {
  if (!display.trim() || Buffer.byteLength(display) > MAX_PROMPT_BYTES) return
  if (!pasted || typeof pasted !== 'object') return display
  const parts: string[] = []
  let bytes = 0
  let start = 0
  for (const ref of parseReferences(display)) {
    const item: unknown = (pasted as Record<number, unknown>)[ref.id]
    if (!item || typeof item !== 'object' || !('type' in item) || item.type !== 'text' ||
      !('content' in item) || typeof item.content !== 'string' || !ref.match.startsWith('[Pasted text')) continue
    const before = display.slice(start, ref.index)
    bytes += Buffer.byteLength(before) + Buffer.byteLength(item.content)
    if (bytes > MAX_PROMPT_BYTES) return
    parts.push(before, item.content)
    start = ref.index + ref.match.length
  }
  const tail = display.slice(start)
  if (bytes + Buffer.byteLength(tail) > MAX_PROMPT_BYTES) return
  return parts.join('') + tail
}

export async function listPromptHistory(scope: PromptHistoryScope, limit: number, signal: AbortSignal): Promise<Entry[]> {
  const projects = new Set([projectIdentity(scope.project)])
  if (scope.projectRoot) projects.add(projectIdentity(scope.projectRoot))
  const file = historyPath()
  return withHistoryReadBudget(signal, async () => {
    const opened = await openHistory(file, false).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!opened) return []
    const { handle, size } = opened
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true })
      const own: { entry: Entry; bytes: number }[] = []
      const others: typeof own = []
      for await (const line of reverseLines(handle, size, signal)) {
        let row: Record<string, unknown>
        try { row = JSON.parse(decoder.decode(line)) } catch { continue }
        if (!row || typeof row.project !== 'string' || !path.isAbsolute(row.project) || !projects.has(projectIdentity(row.project)) ||
          typeof row.timestamp !== 'number' || !Number.isSafeInteger(row.timestamp) || row.timestamp < 0 ||
          typeof row.display !== 'string') continue
        if (typeof row.sessionId === 'string' && isSideChatId(row.sessionId)) continue
        const current = !!scope.sessionId && row.sessionId === scope.sessionId
        if (scope.sessionOnly && !current) continue
        const display = displayText(row.display, row.pastedContents)
        if (!display) continue
        const id = typeof row.sessionId === 'string' && /^[\w-]{1,128}$/.test(row.sessionId) ? row.sessionId : undefined
        const entry = { display, timestamp: row.timestamp, ...(id ? { sessionId: id } : {}) }
        const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1
        if (bytes > HISTORY_PAGE_BYTES - 16) continue
        const group = current ? own : others
        group.push({ entry, bytes })
        if (own.length + others.length >= MAX_PROMPTS) break
      }
      signal.throwIfAborted()
      if (await verifyFile(file, handle) < size) throw changed()
      let remaining = HISTORY_PAGE_BYTES - 16
      const page: Entry[] = []
      for (const { entry, bytes } of [...own, ...others]) {
        if (remaining < bytes || page.length === limit) break
        page.push(entry)
        remaining -= bytes
      }
      return page
    } finally {
      await handle.close()
    }
  })
}

const writers = new Map<string, Promise<void>>()

export async function appendPromptHistory(scope: PromptHistoryScope, display: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (isEnvTruthy(process.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY)) return
  // JSON escaping can turn a small control-heavy prompt into a record that
  // cannot be returned even as the sole item on a page.
  if (Buffer.byteLength(display) > MAX_PROMPT_BYTES ||
    Buffer.byteLength(JSON.stringify({ display, sessionId: scope.sessionId, timestamp: Date.now() })) + 17 > HISTORY_PAGE_BYTES) {
    throw new ApiError(413, 'Prompt history entry is too large', 'PAYLOAD_TOO_LARGE')
  }
  const file = historyPath()
  const previous = writers.get(file)
  const writing = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
    signal.throwIfAborted()
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    // Use the CLI's sibling lock so a desktop writer and a CLI flush serialize.
    await withLease(onCompromised => lock(file, {
      realpath: false, stale: 10000, retries: { retries: 3, minTimeout: 50 }, onCompromised,
    }), async lease => {
      signal.throwIfAborted()
      const { handle, size } = await openHistory(file, true)
      try {
        const tail = Buffer.alloc(1)
        if (size && (await handle.read(tail, 0, 1, size - 1)).bytesRead !== 1) throw changed()
        const prefix = size && tail[0] !== 10 ? '\n' : ''
        const record = { display, pastedContents: {}, timestamp: Date.now(), project: scope.project, sessionId: scope.sessionId }
        const payload = Buffer.from(prefix + JSON.stringify(record) + '\n')
        if (await verifyFile(file, handle) !== size) throw changed()
        signal.throwIfAborted()
        lease.assertHeld()
        try {
          await handle.appendFile(payload)
        } catch (error) {
          // Reconcile a reported write failure before deciding what to undo.
          lease.assertHeld()
          const added = await verifyFile(file, handle) - size
          if (added <= 0 || added > payload.length) throw error
          const actual = Buffer.alloc(added)
          const { bytesRead } = await handle.read(actual, 0, added, size)
          if (bytesRead !== added || !actual.equals(payload.subarray(0, added))) throw error
          if (added === payload.length) return
          if (await verifyFile(file, handle) !== size + added) throw error
          lease.assertHeld()
          await handle.truncate(size)
          throw error
        }
      } finally {
        await handle.close()
      }
    })
  })
  writers.set(file, writing)
  try { await writing } finally {
    if (writers.get(file) === writing) writers.delete(file)
  }
}
