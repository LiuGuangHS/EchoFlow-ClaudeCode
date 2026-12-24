import type { Stats } from 'node:fs'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveBackupPath, type FileHistoryBackup, type FileHistorySnapshot } from '../../utils/fileHistory.js'
import { isValidGitSha } from '../../utils/git/gitFilesystem.js'
import { ApiError } from '../middleware/errorHandler.js'
import { HISTORY_FULL_BYTES, HISTORY_FULL_SCAN_BYTES } from './boundedSessionHistory.js'
import { gitPathKey, readWorkspaceGit } from './workspaceGit.js'
import { isProtectedDownloadPath } from './workspaceService.js'
import {
  isHistoryText, MAX_FILE_BYTES, pinDirectory, readRuntimeFile, RuntimeBackups, runtimeHistoryScope,
  sameVersion, verifyDirectory, type ReadBudget, type RuntimeDirectory,
} from './runtimeFileHistoryFiles.js'

const MAX_FILES = 500
const MAX_BYTES = 32 * 1024 * 1024
const MAX_DIRECTORIES = 512
const MAX_ENTRIES = 8192
const MAX_GIT_BYTES = 2 * 1024 * 1024
const MAX_PATH_BYTES = 256 * 1024

type RuntimeRoot = RuntimeDirectory & { scope: ReturnType<typeof runtimeHistoryScope> }
type Boundary = Buffer | null
type GitState = { head: string | null; prefix: string; dirty: Map<string, string> }

export function parseGitPorcelainZ(data: Buffer | string): Map<string, string> {
  const fields = data.toString().split('\0')
  const paths = new Map<string, string>()
  // A partial last field (including a missing rename source) has no boundary.
  for (let i = 0; i < fields.length - 1; i++) {
    const record = fields[i]!
    if (record.length < 4 || record[2] !== ' ') continue
    const xy = record.slice(0, 2)
    const name = record.slice(3)
    if (/[RC]/.test(xy)) {
      if (++i >= fields.length - 1 || !fields[i]) break
      paths.set(name, xy)
      paths.set(fields[i]!, xy)
    } else {
      paths.set(name, xy)
    }
  }
  return paths
}

function eligible(root: RuntimeRoot, name: string): boolean {
  return root.scope.relativePath(name) === name && !isProtectedDownloadPath(name)
}

function gitPaths(root: RuntimeRoot) {
  return ['--', '.', ...root.scope.exclusions.map(path => ':(exclude,literal)' + path)]
}

async function gitState(root: RuntimeRoot): Promise<GitState | null> {
  const rev = await readWorkspaceGit(root.path, ['rev-parse', '--show-prefix', '--verify', '--quiet', 'HEAD'])
  if (rev.code === 128 && rev.stderr.includes('not a git repository')) return null
  const [prefix, head] = rev.stdout.split(/\r?\n/)
  if (prefix === undefined || rev.truncated ||
    !(rev.code === 1 && !head || rev.code === 0 && head && isValidGitSha(head))) {
    throw new Error('Cannot determine runtime workspace revision')
  }
  const status = await readWorkspaceGit(root.path, [
    'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all', ...gitPaths(root),
  ], MAX_GIT_BYTES)
  if (status.code !== 0 || status.truncated) throw new Error('Incomplete runtime Git status')
  const dirty = new Map<string, string>()
  for (const [repoPath, xy] of parseGitPorcelainZ(status.stdout)) {
    if (!repoPath.startsWith(prefix)) continue
    const name = repoPath.slice(prefix.length)
    if (eligible(root, name)) dirty.set(name, xy)
  }
  return { head: head || null, prefix, dirty }
}

async function changedInGit(root: RuntimeRoot, initial: GitState) {
  const end = await gitState(root)
  if (!end || initial.prefix !== end.prefix) throw new Error('Runtime repository changed')
  const names = new Set(end.dirty.keys())
  if (initial.head === end.head) return names
  // Status alone misses a change already committed before the runtime stopped.
  const args = initial.head && end.head
    ? ['diff', '--relative', '--no-renames', '--no-ext-diff', '--no-textconv', '--name-only', '-z', initial.head, end.head]
    : ['ls-tree', '-r', '--name-only', '-z', (initial.head ?? end.head)!]
  // ls-tree only accepts simple pathspecs. Filter its names again below.
  const paths = args[0] === 'ls-tree' ? ['--', '.'] : gitPaths(root)
  const result = await readWorkspaceGit(root.path, [...args, ...paths], MAX_GIT_BYTES)
  if (result.code !== 0 || result.truncated) throw new Error('Incomplete runtime Git change list')
  for (const name of result.stdout.split('\0')) {
    if (eligible(root, name)) names.add(name)
  }
  return names
}

/** Only for a regular, initially clean worktree file. Never run a custom smudge driver. */
async function cleanGitBytes(root: string, initial: GitState, name: string, size: number): Promise<Buffer | undefined> {
  if (!initial.head || initial.dirty.has(name) || size > MAX_FILE_BYTES) return
  const tree = await readWorkspaceGit(root, ['ls-tree', '-lz', initial.head, '--', ':(literal)' + name])
  const item = /^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64}) +(\d+)\t/.exec(tree.stdout)
  if (tree.code !== 0 || !item || tree.stdout.slice(item[0].length) !== name + '\0') return
  const length = Number(item[2])
  if (length > MAX_FILE_BYTES) return
  const attr = await readWorkspaceGit(root, ['check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', name])
  const fields = attr.stdout.split('\0')
  if (attr.code !== 0 || fields.length !== 10 ||
      ![2, 5, 8].every(i => fields[i] === 'unspecified' || fields[i] === 'unset')) return
  // A clean LF file can still be checked out as CRLF under autocrlf. Use the
  // original on-disk length rather than normalizing either side of the diff.
  const format = size === length ? ['blob'] : ['--filters', '--path=' + initial.prefix + name]
  const result = await readWorkspaceGit(root, ['cat-file', ...format, item[1]!], MAX_FILE_BYTES)
  if (result.code !== 0 || result.truncated || result.stdout.includes('\ufffd')) return
  const bytes = Buffer.from(result.stdout)
  if (bytes.length === size && isHistoryText(bytes)) return bytes
}

type Inventory = {
  names: Set<string>
  complete: Set<string>
  unsafe: Set<string>
  files: string[]
  versions: Map<string, Stats>
}

function nameKey(name: string) {
  return process.platform === 'win32' ? name.toLowerCase() : name
}

/** Breadth first: exhausting a child directory cannot invalidate its siblings. */
async function inventory(root: RuntimeRoot, recordVersions: boolean): Promise<Inventory> {
  const names = new Set<string>()
  const complete = new Set<string>()
  const unsafe = new Set<string>()
  const files: string[] = []
  const versions = new Map<string, Stats>()
  const pending = ['']
  let remaining = MAX_ENTRIES
  for (const parent of pending) {
    if (remaining <= 0) break
    const path = join(root.path, parent)
    try {
      const pinned = await pinDirectory(path)
      if (gitPathKey(await realpath(path)) !== gitPathKey(path)) continue
      const directory = await opendir(path)
      try {
        await verifyDirectory(pinned)
        while (remaining > 0) {
          const entry = await directory.read()
          if (!entry) {
            await verifyDirectory(pinned)
            complete.add(nameKey(parent))
            break
          }
          remaining--
          const name = parent ? parent + '/' + entry.name : entry.name
          names.add(nameKey(name))
          if (!eligible(root, name)) continue
          if (entry.isDirectory()) {
            if (pending.length < MAX_DIRECTORIES && entry.name !== 'node_modules') pending.push(name)
          } else if (entry.isFile()) {
            files.push(name)
            if (recordVersions) {
              const stats = await lstat(join(root.path, name)).catch(() => null)
              if (stats?.isFile() && stats.nlink === 1 && stats.size <= MAX_FILE_BYTES) versions.set(nameKey(name), stats)
              else unsafe.add(nameKey(name))
            }
          } else {
            unsafe.add(nameKey(name))
          }
        }
      } finally {
        await directory.close()
      }
    } catch {
      // An unreadable or replaced directory is incomplete, never empty.
    }
  }
  await verifyDirectory(root)
  return { names, complete, unsafe, files, versions }
}

function initialPresence(initial: Inventory, name: string) {
  let parent = ''
  for (const part of nameKey(name).split('/')) {
    const child = parent ? parent + '/' + part : part
    if (initial.unsafe.has(child)) return 'unsafe'
    if (!initial.names.has(child)) return initial.complete.has(parent) ? 'absent' : 'unknown'
    parent = child
  }
  return 'present'
}

const pathKeys = [
  'file_path', 'filePath', 'FilePath', 'path', 'Path', 'uri', 'fileUri', 'file_uri',
  'target_file', 'targetFile', 'TargetFile', 'absolute_path', 'absolutePath', 'AbsolutePath',
  'notebook_path', 'notebookPath', 'sourcePath', 'destinationPath', 'old_path', 'new_path', 'oldPath', 'newPath',
  'file', 'filename', 'fileName', 'target_path', 'targetPath', 'TargetPath',
]
const nestedKeys = ['rawInput', 'input', 'arguments', 'locations', 'edits', 'files', 'paths', 'filePaths']

function toolPaths(root: RuntimeRoot, input: unknown) {
  const names = new Set<string>()
  const seen = new Set<object>()
  let remaining = MAX_FILES * 4
  function visit(value: unknown, depth: number) {
    if (depth > 6 || --remaining < 0) return
    if (typeof value === 'string') {
      if (value.length > MAX_PATH_BYTES) return
      if (value.trimStart().startsWith('{') || value.trimStart().startsWith('[')) {
        try { visit(JSON.parse(value), depth + 1) } catch { /* malformed ACP input */ }
        return
      }
      let path = value
      if (/^file:/i.test(path)) {
        try { path = fileURLToPath(path) } catch { return }
      } else if (!isAbsolute(path) && /^[a-z][a-z0-9+.-]*:/i.test(path)) {
        return
      }
      const name = root.scope.relativePath(path)
      if (name && !isProtectedDownloadPath(name)) names.add(name)
      return
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      for (const item of value) {
        if (remaining <= 0) break
        visit(item, depth + 1)
      }
      return
    }
    const record = value as Record<string, unknown>
    if (record.kind === 'read' || record.kind === 'search' || record.kind === 'fetch') return
    // ACP may describe an edit entirely as diff content. Only the path is
    // evidence for capture, never the tool's proposed old or new text.
    if (Array.isArray(record.content)) {
      for (const item of record.content) {
        if (--remaining < 0) break
        if (item?.type === 'diff' && typeof item.path === 'string') visit(item.path, depth + 1)
      }
    }
    for (const key of pathKeys) {
      if (typeof record[key] === 'string') visit(record[key], depth + 1)
    }
    for (const key of nestedKeys) {
      if (record[key] !== undefined) visit(record[key], depth + 1)
    }
  }
  visit(input, 0)
  return names
}

type Baseline = {
  root: RuntimeRoot
  git: GitState | null
  initial: Inventory
  before: Map<string, Boundary | undefined>
  pending: Set<string>
  budget: ReadBudget
}

async function captureStart(workDir: string): Promise<Baseline | undefined> {
  if (!isAbsolute(workDir)) throw new Error('An absolute runtime working directory is required')
  const scope = runtimeHistoryScope(workDir)
  if (scope.blocked) return
  const root = { ...await pinDirectory(await realpath(workDir)), scope }
  const git = await gitState(root)
  const initial = await inventory(root, !!git)
  const budget: ReadBudget = { remaining: MAX_BYTES }
  const before = new Map<string, Boundary | undefined>()
  for (const name of git ? git.dirty.keys() : initial.files) {
    if (before.size >= MAX_FILES || budget.exhausted) break
    before.set(name, await readRuntimeFile(root, name, budget))
  }
  await verifyDirectory(root)
  return { root, git, initial, before, pending: new Set(), budget }
}

async function capturePending(state: Baseline, input: unknown, signal: AbortSignal) {
  const { root, git, before, initial, pending, budget } = state
  for (const name of toolPaths(root, input)) {
    if (signal.aborted || budget.exhausted) return
    if (pending.has(name)) continue
    if (pending.size >= MAX_FILES) {
      budget.exhausted = true
      break
    }
    pending.add(name)
    if (before.has(name)) continue
    const presence = initialPresence(initial, name)
    if (presence === 'unsafe') continue
    const bytes = await readRuntimeFile(root, name, budget)
    before.set(name, bytes !== undefined && presence === 'absent' ? null : bytes)
    const original = initial.versions.get(nameKey(name))
    if (bytes === undefined || !git || !original || git.dirty.has(name)) continue
    // An earlier command may already have edited this path. Retain the
    // pending bytes for ignored files, which have no Git baseline.
    const current = await lstat(join(root.path, name)).catch(() => null)
    if (current && sameVersion(original, current)) continue
    const clean = await cleanGitBytes(root.path, git, name, original.size)
    if (clean) {
      budget.remaining += (bytes?.length ?? 0) - clean.length
      if (budget.remaining < 0) budget.exhausted = true
      before.set(name, clean)
    }
  }
}

async function captureEnd(state: Baseline, signal: AbortSignal) {
  const { root, git, initial, pending, before } = state
  if (state.budget.exhausted || !root.scope.current()) return
  await verifyDirectory(root)
  const candidates = new Set([...pending, ...before.keys()])
  const discovered = git ? await changedInGit(root, git) : (await inventory(root, false)).files
  for (const name of discovered) candidates.add(name)
  const pairs = new Map<string, { start: Boundary; end: Boundary }>()
  const budget: ReadBudget = { remaining: MAX_BYTES }
  let pathBytes = 0
  for (const name of candidates) {
    if (signal.aborted) return
    let start = before.get(name)
    if (!before.has(name)) {
      const presence = initialPresence(initial, name)
      if (presence === 'absent') {
        start = null
      } else if (git && presence === 'present') {
        const size = initial.versions.get(nameKey(name))?.size
        if (size !== undefined) {
          if (size > state.budget.remaining) return
          start = await cleanGitBytes(root.path, git, name, size)
          if (start) state.budget.remaining -= start.length
        }
      }
    }
    if (start === undefined) continue
    const end = await readRuntimeFile(root, name, budget)
    if (budget.exhausted) return
    if (end === undefined) continue
    const same = start === null ? end === null : end !== null && start.equals(end)
    if (same && !pending.has(name)) continue
    pathBytes += Buffer.byteLength(name)
    if (pairs.size >= MAX_FILES || pathBytes > MAX_PATH_BYTES) return
    pairs.set(name, { start, end: same ? start : end })
  }
  await verifyDirectory(root)
  return pairs
}

// Keep steer/finish and pre-permission reads ordered even when the caller
// receives several events before an earlier filesystem operation resolves.
const tails = new Map<string, Promise<void>>()

function ordered<T>(id: string, task: () => Promise<T>): Promise<T> {
  const result = (tails.get(id) ?? Promise.resolve()).then(task)
  const tail = result.then(() => {}, () => {})
  tails.set(id, tail)
  void tail.then(() => {
    if (tails.get(id) === tail) tails.delete(id)
  })
  return result
}

// A close or transport failure can follow a successful append. Reconcile
// only on the exceptional cleanup path, using the existing session reader.
async function hasRecordedCopies(sessionId: string, snapshot: FileHistorySnapshot) {
  const { sessionService, createTranscriptReadBudget } = await import('./sessionService.js')
  const budget = createTranscriptReadBudget({
    maxSourceBytes: HISTORY_FULL_SCAN_BYTES,
    maxRetainedBytes: HISTORY_FULL_BYTES,
    overBudgetError: new ApiError(413, 'File history cleanup exceeds the read budget'),
  })
  try {
    const history = await sessionService.getSessionFileHistorySnapshots(sessionId, { budget })
    const recorded = history.find(entry => entry.messageId === snapshot.messageId)
    if (!recorded) return false
    const copies = (entry: FileHistorySnapshot) => [
      ...Object.values(entry.trackedFileBackups), ...Object.values(entry.completedFileBackups ?? {}),
    ]
    const names = new Set(copies(snapshot).map(backup => backup.backupFileName))
    return copies(recorded).some(backup => backup?.backupFileName && names.has(backup.backupFileName))
  } catch (error) {
    // Keep copies when persistence is uncertain. A confirmed absent session
    // has no references to preserve.
    return !(error instanceof ApiError && error.statusCode === 404)
  }
}

export type RuntimeFileHistory = {
  beforeTool(input: unknown): Promise<void>
  finish(): Promise<FileHistorySnapshot | undefined>
  dispose(): Promise<void>
}

export async function startRuntimeFileHistory(
  sessionId: string,
  workDir: string,
  messageId: string,
): Promise<RuntimeFileHistory> {
  if (!sessionId.trim() || !messageId.trim() || /[\0:]/.test(sessionId)) throw new Error('Invalid runtime history identity')
  resolveBackupPath('runtime', sessionId)
  const timestamp = new Date()
  let state = await ordered(sessionId, () => captureStart(workDir)).catch(() => undefined)
  const backups = new RuntimeBackups(sessionId)
  const cancellation = new AbortController()
  const { signal } = cancellation
  let finishing: Promise<FileHistorySnapshot | undefined> | undefined

  async function finish() {
    try {
      if (!state || signal.aborted) return
      const pairs = await captureEnd(state, signal)
      if (!pairs?.size || signal.aborted || !state.root.scope.current()) return
      const trackedFileBackups: Record<string, FileHistoryBackup> = Object.create(null)
      const completedFileBackups: Record<string, FileHistoryBackup> = Object.create(null)
      const completedAt = new Date()
      for (const [name, { start, end }] of pairs) {
        if (signal.aborted) return
        const original = await backups.write(start, 1, timestamp)
        trackedFileBackups[name] = original
        completedFileBackups[name] = start === end ? original : await backups.write(end, 2, completedAt)
      }
      await backups.verify()
      await verifyDirectory(state.root)
      if (!state.root.scope.current()) throw new Error('Runtime storage changed during capture')
      if (signal.aborted) return
      return {
        schemaVersion: 2 as const, messageId: messageId as FileHistorySnapshot['messageId'],
        timestamp, trackedFileBackups, completedFileBackups,
      }
    } catch {
      await backups.dispose()
      return undefined
    } finally {
      state = undefined
    }
  }

  return {
    async beforeTool(input) {
      if (signal.aborted || finishing) return
      await ordered(sessionId, async () => {
        if (state && !state.root.scope.current()) state = undefined
        if (state && !signal.aborted) await capturePending(state, input, signal)
      })
    },
    async finish() {
      if (signal.aborted) return
      finishing ??= ordered(sessionId, finish)
      return finishing
    },
    async dispose() {
      cancellation.abort()
      await ordered(sessionId, async () => {
        state = undefined
        const snapshot = await finishing
        if (snapshot && await hasRecordedCopies(sessionId, snapshot)) return
        await backups.dispose()
      })
    },
  }
}
