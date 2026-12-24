import { isUtf8 } from 'node:buffer'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { getDefaultEchoFlowConfigDir, getEchoFlowInternalDir } from '../../utils/echoFlowConfigRoot.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { resolveBackupPath, type FileHistoryBackup } from '../../utils/fileHistory.js'
import { canonicalizeFilesystemAccessPath } from './filesystemAccessRoots.js'
import { isSameOrInsidePathForPlatform } from './windowsDrivePath.js'

export const MAX_FILE_BYTES = 4 * 1024 * 1024
export type RuntimeDirectory = { path: string; stats: Stats }
export type ReadBudget = { remaining: number; exhausted?: boolean }

function storageRoots() {
  const selected = getClaudeConfigHomeDir()
  const roots = [selected, getDefaultEchoFlowConfigDir(), join(homedir(), '.claude')]
  // Internal state or backups can have a separate physical location on a
  // migrated installation. Resolve missing suffixes before the first write.
  const privateDirs = [getEchoFlowInternalDir(selected), join(selected, 'file-history'), join(selected, 'projects')]
  const aliases = (paths: string[]) => [...new Set(paths.flatMap(path =>
    [resolve(path), canonicalizeFilesystemAccessPath(path)]))]
  return { roots: aliases(roots), privateDirs: aliases(privateDirs) }
}

/** A workspace can contain a data root, be that root, or be inside it. */
export function runtimeHistoryScope(workDir: string, source: 'runtime' | 'workspace' = 'runtime') {
  const physical = canonicalizeFilesystemAccessPath(workDir)
  const storage = storageRoots()
  const excluded = new Set<string>()
  let blocked = false
  for (const base of new Set([resolve(workDir), physical])) {
    for (const state of [...storage.roots, ...storage.privateDirs]) {
      // Legacy workspaces can be source checkouts nested under a config
      // directory. Explicit runtime capture excludes the entire data tree.
      if (isSameOrInsidePathForPlatform(base, state)) {
        if (source === 'runtime' || storage.privateDirs.includes(state) || !relative(base, state)) blocked = true
      } else if (isSameOrInsidePathForPlatform(state, base)) {
        const name = relative(base, state).split(sep).join('/')
        if (![...excluded].some(parent => name.startsWith(parent + '/'))) excluded.add(name)
      }
    }
  }
  const key = (name: string) => process.platform === 'win32' || process.platform === 'darwin'
    ? name.normalize('NFC').toLowerCase()
    : name
  const prefixes = [...excluded].map(key)
  return {
    blocked,
    exclusions: [...excluded],
    current: () => JSON.stringify(storageRoots()) === JSON.stringify(storage),
    relativePath(candidate: string) {
      if (blocked) return
      const name = runtimeRelativePath(workDir, candidate) ?? runtimeRelativePath(physical, candidate)
      if (!name) return
      const normalized = key(name)
      if (prefixes.some(path => normalized === path || normalized.startsWith(path + '/'))) return
      return name
    },
  }
}

// The transcript and Git both use slash-separated names, including on Windows.
function runtimeRelativePath(root: string, candidate: string): string | undefined {
  if (!candidate || candidate.length > 4096 || candidate.includes('\0')) return
  const name = relative(root, resolve(root, candidate)).split(sep).join('/')
  if (!name || isAbsolute(name) || name.includes('\\') || name.includes('\ufffd')) return
  const parts = name.split('/')
  if (parts.length > 64 || parts.some(part => !part || part === '..' || part === '.' ||
    ['.git', '.hg', '.svn', '.bzr', '.jj', '.sl'].includes(part.toLowerCase()) ||
    (process.platform === 'win32' && /[. ]$|:/.test(part)))) return
  return name
}

function sameIdentity(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino
}

export function sameVersion(a: Stats, b: Stats) {
  return sameIdentity(a, b) && b.isFile() && b.nlink === 1 &&
    a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}

export async function pinDirectory(path: string): Promise<RuntimeDirectory> {
  const stats = await lstat(path)
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error('Unsafe file history directory')
  return { path, stats }
}

export async function verifyDirectory(entry: RuntimeDirectory): Promise<void> {
  const current = await pinDirectory(entry.path)
  if (!sameIdentity(entry.stats, current.stats)) throw new Error('File history directory changed')
}

async function verifyChain(entries: RuntimeDirectory[]) {
  for (const entry of entries) await verifyDirectory(entry)
}

export function isHistoryText(bytes: Buffer): boolean {
  return bytes.length <= MAX_FILE_BYTES && !bytes.includes(0) && isUtf8(bytes)
}

/** null is a proven absence. All other failures leave the boundary unknown. */
export async function readRuntimeFile(
  root: RuntimeDirectory,
  name: string,
  budget?: ReadBudget,
): Promise<Buffer | null | undefined> {
  if (runtimeRelativePath(root.path, name) !== name) return
  const parents = [root]
  try {
    await verifyDirectory(root)
    let current = root.path
    let stats: Stats
    const path = join(root.path, name)
    try {
      for (const part of name.split('/').slice(0, -1)) {
        current = join(current, part)
        parents.push(await pinDirectory(current))
      }
      stats = await lstat(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
      await verifyChain(parents)
      return null
    }
    if (!stats.isFile() || stats.nlink !== 1 || stats.size > MAX_FILE_BYTES) return
    if (budget) {
      if (stats.size > budget.remaining) {
        budget.exhausted = true
        return
      }
      budget.remaining -= stats.size
    }
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      if (!sameVersion(stats, await file.stat())) return
      await verifyChain(parents)
      const bytes = Buffer.alloc(stats.size + 1)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
      if (bytesRead !== stats.size || !sameVersion(stats, await file.stat())) return
      await verifyChain(parents)
      if (!sameVersion(stats, await lstat(path))) return
      const content = bytes.subarray(0, bytesRead)
      return isHistoryText(content) ? content : undefined
    } finally {
      await file.close()
    }
  } catch {
    return undefined
  }
}

async function ensureBackupDirectory(sessionId: string) {
  const config = getClaudeConfigHomeDir()
  const directory = dirname(resolveBackupPath('runtime', sessionId))
  await mkdir(config, { recursive: true })
  const entries = [await pinDirectory(config)]
  for (const path of [dirname(directory), directory]) {
    await verifyChain(entries)
    await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    entries.push(await pinDirectory(path))
  }
  return entries
}

/** Files belong to this turn until the caller appends its snapshot. */
export class RuntimeBackups {
  private directories?: RuntimeDirectory[]
  private readonly created = new Map<string, Stats>()

  constructor(private readonly sessionId: string) {}

  async write(bytes: Buffer | null, version: number, backupTime: Date): Promise<FileHistoryBackup> {
    if (bytes === null) return { backupFileName: null, version, backupTime }
    this.directories ??= await ensureBackupDirectory(this.sessionId)
    const backupFileName = 'runtime-' + crypto.randomUUID()
    const path = resolveBackupPath(backupFileName, this.sessionId)
    if (dirname(path) !== this.directories.at(-1)?.path) throw new Error('Runtime backup root changed')
    await verifyChain(this.directories)
    const file = await open(path, 'wx', 0o600)
    try {
      const initial = await file.stat()
      this.created.set(path, initial)
      await verifyChain(this.directories)
      if (!sameVersion(initial, await lstat(path))) throw new Error('Unsafe runtime backup')
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      try {
        this.created.set(path, await file.stat())
      } finally {
        await file.close()
      }
    }
    if (this.created.get(path)!.size !== bytes.length) throw new Error('Incomplete runtime backup')
    return { backupFileName, version, backupTime }
  }

  async verify(): Promise<void> {
    if (!this.directories) return
    await verifyChain(this.directories)
    for (const [path, stats] of this.created) {
      if (!sameVersion(stats, await lstat(path))) throw new Error('Runtime backup changed')
    }
    await verifyChain(this.directories)
  }

  async dispose(): Promise<void> {
    if (!this.directories) return
    for (const [path, stats] of this.created) {
      try {
        await verifyChain(this.directories)
        if (sameVersion(stats, await lstat(path))) await unlink(path)
        this.created.delete(path)
      } catch {
        // Never follow a replacement or delete a directory shared with another turn.
      }
    }
  }
}
