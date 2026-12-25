/**
 * Strict tar.gz reader for main-station expert market archives.
 *
 * Provenance and adaptation record:
 * - Source: upstream desktop client account plugin (`src/market/targz.ts` inside
 *   the published upstream desktop client npm package version `0.1.0`, MIT license,
 *   installed artifact inspected on 2026-12-24).
 * - Scope adapted: 512-byte header checksum and octal parsing, ustar prefix,
 *   PAX `x`/`g` and GNU `L` longname handling, entry/total byte limits.
 * - Local adaptations: renamed `ArchiveError` to `TarGzError` with stable error
 *   codes, gzip byte ceiling, C1 control and Windows reserved-name rejection,
 *   `.echoflow-market.json` sidecar refusal, and Node `Buffer` bodies.
 */
import { gunzipSync } from 'node:zlib'

const BLOCK = 512

export const ARCHIVE_LIMITS = {
  maxArchiveBytes: 32 * 1024 * 1024,
  maxEntries: 2048,
  maxEntryBytes: 16 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
} as const

export type ArchiveLimits = typeof ARCHIVE_LIMITS

export type TarEntry = {
  path: string
  kind: 'file' | 'directory'
  body: Buffer
}

export type TarGzErrorCode =
  | 'not_gzip'
  | 'archive_too_large'
  | 'checksum'
  | 'bad_number'
  | 'big_number'
  | 'entry_too_large'
  | 'truncated'
  | 'link'
  | 'entry_type'
  | 'too_many_entries'
  | 'too_large'
  | 'empty'
  | 'unsafe_path'
  | 'reserved_sidecar'
  | 'duplicate_path'

export class TarGzError extends Error {
  constructor(
    readonly code: TarGzErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'TarGzError'
  }
}

export const EXPERT_SIDECAR_FILE = '.echoflow-market.json'

const WINDOWS_RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
])

function octal(header: Buffer, at: number, length: number): number {
  if (((header[at] ?? 0) & 128) !== 0) {
    throw new TarGzError('big_number', 'Base-256 tar numbers are not allowed')
  }
  const text = header.subarray(at, at + length).toString('utf8').replace(/\0.*$/, '').trim()
  if (text === '') return 0
  if (!/^[0-7]+$/.test(text)) throw new TarGzError('bad_number', `Invalid octal field: ${text}`)
  return Number.parseInt(text, 8)
}

function verifyChecksum(header: Buffer): void {
  const declared = octal(header, 148, 8)
  let sum = 0
  for (let index = 0; index < BLOCK; index += 1) {
    sum += index >= 148 && index < 156 ? 32 : header[index] ?? 0
  }
  if (sum !== declared) throw new TarGzError('checksum', 'Tar header checksum mismatch')
}

function headerName(header: Buffer): string {
  const base = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
  const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
  return prefix === '' ? base : `${prefix}/${base}`
}

function paxPath(body: Buffer): string | undefined {
  for (const record of body.toString('utf8').split('\n')) {
    const match = /^\d+ ([^=]+)=([\s\S]*)$/.exec(record)
    if (match?.[1] === 'path' && match[2] !== undefined) return match[2]
  }
  return undefined
}

function longName(body: Buffer): string {
  return body.toString('utf8').replace(/\0.*$/, '').replace(/\n$/, '')
}

export function isArchiveRoot(raw: string): boolean {
  return raw === '' || raw === '.' || raw === './' || raw === '/'
}

export function safeTarPath(raw: string): string {
  if (raw.includes('\\')) throw new TarGzError('unsafe_path', `Backslash in archive path: ${raw}`)
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) {
    throw new TarGzError('unsafe_path', `Absolute path in archive: ${raw}`)
  }
  let relative = raw.replace(/\/+$/, '')
  while (relative.startsWith('./')) relative = relative.slice(2)
  if (relative === '') throw new TarGzError('unsafe_path', 'Empty path in archive')
  if (relative.length > 255) throw new TarGzError('unsafe_path', `Archive path exceeds 255 characters: ${relative.slice(0, 40)}`)
  for (const segment of relative.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new TarGzError('unsafe_path', `Unsafe path segment in archive: ${relative}`)
    }
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f-\u009f<>:"|?*]/.test(segment)) {
      throw new TarGzError('unsafe_path', `Forbidden character in archive path: ${relative}`)
    }
    if (/[ .]$/.test(segment)) {
      throw new TarGzError('unsafe_path', `Trailing space or dot in archive path: ${relative}`)
    }
    const stem = (segment.split('.')[0] ?? '').toLowerCase()
    if (WINDOWS_RESERVED_NAMES.has(stem)) {
      throw new TarGzError('unsafe_path', `Windows reserved name in archive path: ${relative}`)
    }
  }
  return relative
}

export function readTarGz(archive: Buffer, limits: ArchiveLimits = ARCHIVE_LIMITS): TarEntry[] {
  if (archive.byteLength > limits.maxArchiveBytes) {
    throw new TarGzError('archive_too_large', `Archive exceeds ${limits.maxArchiveBytes} bytes`)
  }
  let tar: Buffer
  try {
    tar = gunzipSync(archive, { maxOutputLength: limits.maxTotalBytes + limits.maxEntryBytes })
  } catch (error) {
    throw new TarGzError('not_gzip', error instanceof Error ? error.message : String(error))
  }

  const entries: TarEntry[] = []
  const paths = new Set<string>()
  let total = 0
  let override: string | undefined
  for (let offset = 0; offset + BLOCK <= tar.length;) {
    const header = tar.subarray(offset, offset + BLOCK)
    offset += BLOCK
    if (header.every(byte => byte === 0)) break
    verifyChecksum(header)
    const size = octal(header, 124, 12)
    if (size > limits.maxEntryBytes) {
      throw new TarGzError('entry_too_large', `Archive entry exceeds ${limits.maxEntryBytes} bytes`)
    }
    const body = tar.subarray(offset, offset + size)
    if (body.length < size) throw new TarGzError('truncated', 'Truncated archive entry')
    offset += Math.ceil(size / BLOCK) * BLOCK

    const flagByte = header[156] ?? 0
    const flag = flagByte === 0 ? '0' : String.fromCharCode(flagByte)
    if (flag === 'x' || flag === 'g') {
      const path = paxPath(body)
      if (flag === 'x' && path !== undefined) override = path
      continue
    }
    if (flag === 'L') {
      override = longName(body)
      continue
    }
    const raw = override ?? headerName(header)
    override = undefined
    if (flag === '1' || flag === '2') {
      throw new TarGzError('link', `Links are not allowed in market archives: ${raw}`)
    }
    if (flag !== '0' && flag !== '5' && flag !== '\0') {
      throw new TarGzError('entry_type', `Unsupported tar entry type ${JSON.stringify(flag)} for ${raw}`)
    }
    if (isArchiveRoot(raw)) continue
    const kind = flag === '5' || raw.endsWith('/') ? 'directory' : 'file'
    const path = safeTarPath(raw)
    const basename = path.slice(path.lastIndexOf('/') + 1)
    if (basename === EXPERT_SIDECAR_FILE) {
      throw new TarGzError('reserved_sidecar', `Archive must not contain ${EXPERT_SIDECAR_FILE}`)
    }
    if (paths.has(path)) {
      throw new TarGzError('duplicate_path', `Archive contains duplicate path: ${path}`)
    }
    if (entries.length >= limits.maxEntries) {
      throw new TarGzError('too_many_entries', `Archive exceeds ${limits.maxEntries} entries`)
    }
    total += body.length
    if (total > limits.maxTotalBytes) {
      throw new TarGzError('too_large', `Unpacked archive exceeds ${limits.maxTotalBytes} bytes`)
    }
    paths.add(path)
    entries.push({ path, kind, body: kind === 'directory' ? Buffer.alloc(0) : Buffer.from(body) })
  }
  if (entries.length === 0) throw new TarGzError('empty', 'Archive contains no entries')
  return entries
}
