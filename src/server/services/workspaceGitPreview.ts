import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import * as path from 'node:path'
import type { ReviewSource, ResolvedReviewSource } from './reviewService.js'
import { readWorkspaceGit, type WorkspaceGitHead } from './workspaceGit.js'
import { reviewablePath, untrackedPreview, type GitPreviewFile } from './workspaceGitHistory.js'
import { parseStatus } from './workspaceService.js'

const MAX_FILES = 256
const MAX_STATUS_BYTES = 128 * 1024
const MAX_DIFF_BYTES = 1024 * 1024
const DIFF_ARGS = ['diff', '--relative', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color']

export type GitPreview = {
  source: ResolvedReviewSource
  snapshot: string
  entries: Map<string, GitPreviewFile>
  partial: boolean
  args: string[]
}

/** Keep only complete hunks. A prefix of a hunk is not a valid patch. */
export function limitReviewDiff(diff: string, incomplete = false) {
  if (!incomplete && Buffer.byteLength(diff) <= MAX_DIFF_BYTES) return { diff }
  const prefix = Buffer.from(diff.slice(0, MAX_DIFF_BYTES)).subarray(0, MAX_DIFF_BYTES).toString('utf8')
  const end = prefix.lastIndexOf('\n@@ ')
  if (end > prefix.indexOf('\n@@ ') && prefix.indexOf('\n@@ ') !== -1) {
    return { diff: prefix.slice(0, end + 1), partial: true }
  }
  return { truncated: true, partial: true, diff: undefined }
}

async function previewBase(cwd: string, source: ReviewSource, head: WorkspaceGitHead) {
  switch (source.kind) {
    case 'unstaged':
      return { args: [], source }
    case 'staged':
      return { args: ['--cached'], source: { ...source, resolvedBase: head.headSha ?? undefined } }
    case 'uncommitted': {
      // Hash, without writing, in this repository's object format.
      const base = head.headSha ?? (await readWorkspaceGit(cwd, ['hash-object', '-t', 'tree', '--stdin'])).stdout.trim()
      if (!base) return null
      return { args: [base], source: { ...source, resolvedBase: base } }
    }
    case 'branch': {
      if (!head.headSha || !source.baseRef || source.baseRef.startsWith('-')) return null
      const merge = await readWorkspaceGit(cwd, ['merge-base', head.headSha, source.baseRef])
      if (merge.code !== 0) return null
      const base = merge.stdout.trim()
      return { args: [base], source: { ...source, resolvedBase: base } }
    }
    default:
      return null
  }
}

function records(stdout: string) {
  // Never interpret the final, potentially truncated path as another file.
  return stdout.slice(0, stdout.lastIndexOf('\0') + 1).split('\0').slice(0, -1)
}

/** Leave complete comparisons with the existing review and write service. */
export async function boundedGitPreview(cwd: string, source: ReviewSource, head: WorkspaceGitHead): Promise<GitPreview | null> {
  const initial = !head.headSha && (source.kind === 'staged' || source.kind === 'uncommitted')
  // The legacy reader scans the whole repo before rebasing to the session.
  // Probe the same scope, without rename detection or any per-path stat calls.
  if (!initial) {
    const probe = await readWorkspaceGit(cwd, [
      'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all',
    ], MAX_STATUS_BYTES)
    if (!probe.truncated && probe.code === 0 && records(probe.stdout).length <= MAX_FILES) return null
  }

  const base = await previewBase(cwd, source, head)
  if (!base) return null
  const entries = new Map<string, GitPreviewFile>()
  const hash = createHash('sha256').update(JSON.stringify([base.source, head.revision]))
  const tracked = await readWorkspaceGit(cwd, [
    ...DIFF_ARGS, ...base.args, '--raw', '--no-abbrev', '-z', '--', '.',
  ], MAX_STATUS_BYTES)
  if (tracked.code !== 0 && !tracked.truncated) throw new Error('Cannot inspect the Git preview')
  const paths = records(tracked.stdout)
  let partial = tracked.truncated || paths.length > MAX_FILES * 2
  for (let i = 0; i + 1 < paths.length && entries.size < MAX_FILES; i += 2) {
    const raw = paths[i]!
    const name = paths[i + 1]!
    if (!reviewablePath(name)) {
      partial = true
      continue
    }
    // Raw object IDs protect staged changes whose worktree mtime is unchanged.
    hash.update(raw).update(name)
    const code = raw.slice(-1)
    const status = code === 'U' ? 'conflicted' : parseStatus(code + ' ')
    entries.set(name, { file: {
      path: name, status, binary: false, additions: 0, deletions: 0, conflicted: code === 'U',
      staged: source.kind === 'staged', unstaged: source.kind !== 'staged',
    } })
  }

  if (entries.size) {
    // A huge patch need not be constructed just to count a bounded list of files.
    const stats = await readWorkspaceGit(cwd, [
      ...DIFF_ARGS, ...base.args, '--numstat', '-z', '--', ...[...entries.keys()].map(name => `:(literal)${name}`),
    ], MAX_STATUS_BYTES)
    if (stats.code !== 0) partial = true
    for (const line of records(stats.stdout)) {
      const [added, removed, ...name] = line.split('\t')
      const entry = entries.get(name.join('\t'))
      if (!entry) continue
      entry.file.binary = added === '-' || removed === '-'
      entry.file.additions = Number(added) || 0
      entry.file.deletions = Number(removed) || 0
    }
    for (const name of entries.keys()) {
      const stat = await lstat(path.join(cwd, name)).catch(() => null)
      hash.update(JSON.stringify([stat?.size, stat?.mtimeMs, stat?.ctimeMs]))
    }
  }

  if (source.kind === 'unstaged' || source.kind === 'uncommitted') {
    const untracked = await readWorkspaceGit(cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'], MAX_STATUS_BYTES)
    if (untracked.code !== 0) partial = true
    const budget = { remaining: 2 * 1024 * 1024 }
    for (const name of records(untracked.stdout)) {
      if (entries.size >= MAX_FILES || budget.remaining <= 0) {
        partial = true
        break
      }
      if (!reviewablePath(name)) continue
      const preview = await untrackedPreview(cwd, name, budget)
      if (!preview) {
        partial = true
        continue
      }
      if (preview.truncated) partial = true
      entries.set(name, preview)
      hash.update(name).update(preview.diff ?? '')
    }
  }

  return { ...base, entries, partial, snapshot: hash.digest('hex') }
}

export async function previewGitDiff(cwd: string, preview: GitPreview, name: string) {
  const item = preview.entries.get(name)
  if (!item) return { state: 'missing' as const }
  if (item.file.status === 'untracked') {
    return { state: 'ok' as const, diff: item.diff, binary: item.file.binary, truncated: item.truncated, bytes: item.bytes }
  }
  const result = await readWorkspaceGit(cwd, [
    ...DIFF_ARGS, ...preview.args, '--', `:(literal)${name}`,
  ], MAX_DIFF_BYTES)
  if (result.truncated) return { state: 'ok' as const, ...limitReviewDiff(result.stdout, true) }
  if (result.code !== 0) return { state: 'error' as const }
  return { state: 'ok' as const, diff: result.stdout, binary: item.file.binary }
}
