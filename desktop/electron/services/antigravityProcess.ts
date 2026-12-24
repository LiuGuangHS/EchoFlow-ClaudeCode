import { spawnSync, type ChildProcess, type SpawnSyncOptions } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { resolveWindowsTaskkillExecutable } from './sidecarManager'

type ManagedChild = Pick<ChildProcess, 'kill'> & Partial<Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode'>>
type Taskkill = (command: string, args: string[], options: SpawnSyncOptions) => { status: number | null; error?: Error }

/** The supplied child must be a process we spawned in a new group. */
export function stopAntigravityProcess(
  child: ManagedChild,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  taskkill: Taskkill = spawnSync,
) {
  if (child.exitCode != null || child.signalCode != null) return
  if (child.pid && child.pid > 1) {
    try {
      if (platform !== 'win32') {
        process.kill(-child.pid, 'SIGKILL')
        return
      }
      const result = taskkill(resolveWindowsTaskkillExecutable(env), ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true, stdio: 'ignore', shell: false, timeout: 1_500,
      })
      if (!result.error && result.status === 0) return
    } catch {
      // A failed tree kill must still release the original child.
    }
  }
  try { child.kill('SIGKILL') } catch { /* The process has already exited. */ }
}

function ownerFile(binary: string) {
  return '.echoflow-acp-' + createHash('sha256').update(realpathSync.native(binary)).digest('hex')
}

function processIdentity(proc: string) {
  // Linux stat fields 4, 5, 6 and 22 follow a parenthesized name that may itself contain spaces.
  const line = readFileSync(join(proc, 'stat'), 'utf8')
  const fields = line.slice(line.lastIndexOf(')') + 2).split(' ')
  return { parent: fields[1], group: fields[2], session: fields[3], started: fields[19] }
}

/** Only management ACP commands have a private cwd and a verifiable process identity. */
export function recordAntigravityOwner(
  directory: string, binary: string, pid: number,
  { procRoot, owner } = { procRoot: '/proc', owner: process.pid },
) {
  if (process.platform !== 'linux') return
  try {
    const { started } = processIdentity(join(procRoot, String(pid)))
    if (!started) return
    writeFileSync(join(directory, ownerFile(binary)), JSON.stringify({ owner, pid, started }), { mode: 0o600, flag: 'wx' })
  } catch { /* A missing marker disables recovery for this child. */ }
}

/** A crashed desktop may leave a detached inspection behind. Only examine
 * private management directories, never discover processes by name alone. */
export async function recoverAntigravityProcesses(
  binary: string,
  { root, procRoot, signal } = { root: tmpdir(), procRoot: '/proc', signal: process.kill },
) {
  if (process.platform !== 'linux') return
  const uid = process.getuid!()
  const installation = realpathSync.native(binary)
  const marker = ownerFile(installation)
  const entries = await readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^echoflow-agy-[a-z0-9]{6}$/i.test(entry.name)) continue
    try {
      const cwd = join(root, entry.name)
      const directory = lstatSync(cwd)
      if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077)) continue
      const path = join(cwd, marker)
      const info = lstatSync(path)
      if (!info.isFile() || info.uid !== uid || info.size > 256 || (info.mode & 0o077)) continue
      const { owner, pid, started } = JSON.parse(readFileSync(path, 'utf8'))
      if (!Number.isSafeInteger(owner) || owner <= 1 || owner === process.pid || !Number.isSafeInteger(pid) || pid <= 1 ||
          typeof started !== 'string' || !/^\d+$/.test(started)) continue
      if (lstatSync(join(procRoot, String(owner)), { throwIfNoEntry: false })) continue
      const proc = join(procRoot, String(pid))
      const child = lstatSync(proc, { throwIfNoEntry: false })
      if (child) {
        if (child.uid !== uid || realpathSync.native(join(proc, 'exe')) !== installation ||
            realpathSync.native(join(proc, 'cwd')) !== realpathSync.native(cwd)) continue
        const argv = readFileSync(join(proc, 'cmdline'), 'utf8').split('\0')
        if (argv.length !== 4 || argv[1] !== 'acp' || !['--stdio', '--process-per-session', '--login'].includes(argv[2]!)) continue
        const identity = processIdentity(proc)
        if (identity.parent !== '1' || identity.started !== started ||
            identity.group !== String(pid) || identity.session !== String(pid)) continue
        signal(pid, 'SIGTERM')
        await delay(50)
        if (lstatSync(proc, { throwIfNoEntry: false })) continue
      }
      // At restart only the marker is ours to remove. Preserve any unexpected files.
      unlinkSync(path)
      rmdirSync(cwd)
    } catch { /* Racing exits and unverifiable owners are safe to leave alone. */ }
  }
}

export async function removeAntigravityDirectory(
  directory: string,
  remove: (path: string) => Promise<void> = path => rm(path, { recursive: true, force: true }),
) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await remove(directory)
      return
    } catch (error) {
      // Windows can hold the session cwd after the child closes. A cleanup
      // failure must never turn a successful login or logout into a retry.
      const code = (error as NodeJS.ErrnoException)?.code
      if (attempt === 3 || !code || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(code)) return
      await delay(50 * (attempt + 1))
    }
  }
}
