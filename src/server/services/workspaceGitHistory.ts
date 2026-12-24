import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { formatPatch, structuredPatch } from 'diff'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { resolveBackupPath, type FileHistorySnapshot } from '../../utils/fileHistory.js'
import type { ReviewFile } from './reviewService.js'
import { gitPathKey, readWorkspaceGit } from './workspaceGit.js'
import { isSameOrInsidePathForPlatform } from './windowsDrivePath.js'

const MAX_HISTORY_PATHS = 64
const MAX_FILE_BYTES = 512 * 1024
const MAX_HISTORY_BYTES = 2 * 1024 * 1024

export type GitReviewFile = ReviewFile & { sessionOnly?: boolean }
export type GitPreviewFile = { file: GitReviewFile; diff?: string; truncated?: boolean; bytes?: number }
export type GitReviewHistory = (sessionId: string) => Promise<FileHistorySnapshot[]>

export function reviewablePath(name: string) {
  return !!name && !path.isAbsolute(name) && !name.includes('\0') &&
    !name.split(/[\\/]/).some(part => ['', '.', '..', '.git', '.hg', '.svn', '.jj', '.sl', '.bzr'].includes(part.toLowerCase()))
}

// A missing file is a valid deletion. An unreadable file, link or missing
// backup is an unknown boundary and must never become a synthetic addition.
async function readBoundary(root: string, relative: string, budget: { remaining: number }): Promise<Buffer | null> {
  const filePath = path.join(root, relative)
  const stat = await lstat(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return null
  if (!stat.isFile() || stat.nlink !== 1 || gitPathKey(await realpath(filePath)) !== gitPathKey(filePath)) {
    throw new Error('Unsafe review boundary')
  }
  if (stat.size > Math.min(budget.remaining, MAX_FILE_BYTES)) throw new Error('Review budget exceeded')
  budget.remaining -= stat.size
  const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.nlink !== 1) {
      throw new Error('Review boundary moved')
    }
    const buffer = Buffer.alloc(stat.size + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead !== stat.size) throw new Error('Review boundary changed')
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

function previewFile(name: string, before: Buffer | null, after: Buffer | null, normalize: boolean): GitPreviewFile | null {
  if (before === null && after === null) return null
  const binary = Boolean(before?.includes(0) || after?.includes(0))
  const file: GitReviewFile = {
    path: name, status: before === null ? 'added' : after === null ? 'deleted' : 'modified',
    additions: 0, deletions: 0, binary, staged: false, unstaged: false, conflicted: false, sessionOnly: true,
  }
  if (binary) return before?.equals(after ?? Buffer.alloc(0)) ? null : { file }
  const decode = (buffer: Buffer | null) => {
    const text = buffer?.toString('utf8') ?? ''
    return normalize ? text.replaceAll('\r\n', '\n') : text
  }
  const oldText = decode(before)
  const newText = decode(after)
  if (before && after && oldText === newText) return null
  const patch = structuredPatch(
    before ? `a/${name}` : '/dev/null', after ? `b/${name}` : '/dev/null',
    oldText, newText, '', '', { context: 3, timeout: 40, maxEditLength: 4096 },
  )
  if (!patch) return { file: { ...file, statsTruncated: true }, truncated: true, bytes: before?.length ?? after?.length }
  for (const hunk of patch.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) file.additions++
      if (line.startsWith('-')) file.deletions++
    }
  }
  return { file, diff: formatPatch(patch) }
}

export async function untrackedPreview(cwd: string, name: string, budget: { remaining: number }): Promise<GitPreviewFile | null> {
  try {
    const after = await readBoundary(cwd, name, budget)
    if (!after) return null
    const entry = previewFile(name, null, after, false)
    if (!entry) return null
    delete entry.file.sessionOnly
    entry.file.status = 'untracked'
    entry.file.unstaged = true
    return entry
  } catch {
    return null
  }
}

/** Only paths explicitly captured by this session can augment Git's ignored set. */
export async function ignoredGitPreviews(cwd: string, sessionId: string, history: GitReviewHistory) {
  const entries = new Map<string, GitPreviewFile>()
  const paths = new Map<string, string | null>()
  let partial = false
  let pathBytes = 0
  try {
    outer: for (const snapshot of await history(sessionId)) {
      for (const [trackingPath, backup] of Object.entries(snapshot.trackedFileBackups)) {
        const absolute = path.resolve(cwd, trackingPath)
        if (!isSameOrInsidePathForPlatform(absolute, cwd)) continue
        const name = path.relative(cwd, absolute).split(path.sep).join('/')
        if (!reviewablePath(name) || paths.has(name)) continue
        // Keep the full argv within the Windows command-line limit. Git C-quotes
        // control characters, so do not join a quoted record to a different path.
        if (/[\r\n\t"\\]/.test(name)) {
          partial = true
          continue
        }
        pathBytes += Buffer.byteLength(name) + 3
        if (paths.size === MAX_HISTORY_PATHS || pathBytes > 16_384) {
          partial = true
          break outer
        }
        paths.set(name, backup.backupFileName)
      }
    }
    if (!paths.size) return { entries, partial }
    const ignored = await readWorkspaceGit(cwd, ['check-ignore', '--', ...paths.keys()])
    if (ignored.code === 1) return { entries, partial }
    if (ignored.code !== 0) return { entries, partial: true }
    const config = await readWorkspaceGit(cwd, ['config', '--get', 'core.autocrlf'])
    const normalize = /^(true|input)$/i.test(config.stdout.trim())
    const budget = { remaining: MAX_HISTORY_BYTES }
    const configRoot = getClaudeConfigHomeDir()
    for (const name of ignored.stdout.split(/\r?\n/)) {
      const backup = paths.get(name)
      if (backup === undefined) continue
      try {
        const before = backup === null ? null : await readBoundary(configRoot, path.relative(configRoot, resolveBackupPath(backup, sessionId)), budget)
        if (backup !== null && !before) {
          partial = true
          continue
        }
        const after = await readBoundary(cwd, name, budget)
        const preview = previewFile(name, before, after, normalize)
        if (preview) entries.set(name, preview)
        if (preview?.truncated) partial = true
      } catch {
        partial = true
      }
    }
  } catch {
    partial = true
  }
  return { entries, partial }
}
