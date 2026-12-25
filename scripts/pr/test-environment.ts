import { execFileSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'

const SAFE_INHERITED_ENV_NAMES = new Set([
  'CI',
  'COMSPEC',
  'GITHUB_ACTIONS',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'MISE_DATA_DIR',
  'NUMBER_OF_PROCESSORS',
  'OS',
  'PATH',
  'PATHEXT',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'RUNNER_ARCH',
  'RUNNER_OS',
  'SHELL',
  'SYSTEMROOT',
  'TEMP',
  'TERM',
  'TMP',
  'TMPDIR',
  'TZ',
  'USERPROFILE',
  'WINDIR',
])

export function createOfflineTestEnvironment(
  overrides: Record<string, string>,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const environment: Record<string, string> = {}
  for (const safeName of SAFE_INHERITED_ENV_NAMES) {
    const entry = Object.entries(source).find(([name]) => name.toUpperCase() === safeName)
    if (entry?.[1] !== undefined) {
      environment[safeName] = entry[1]
    }
  }

  return {
    ...environment,
    ...overrides,
  }
}

const disableToolInstallation = { MISE_AUTO_INSTALL: '0', MISE_NOT_FOUND_AUTO_INSTALL: '0', MISE_OFFLINE: '1' }

export function resolveMiseDataDir(executable: string): string | undefined {
  try {
    const binDirectory = dirname(realpathSync(executable))
    const versionDirectory = dirname(binDirectory)
    const toolDirectory = dirname(versionDirectory)
    const installsDirectory = dirname(toolDirectory)
    if (
      basename(binDirectory) !== 'bin' ||
      basename(toolDirectory) !== 'bun' ||
      basename(installsDirectory) !== 'installs'
    ) {
      return undefined
    }
    return dirname(installsDirectory)
  } catch {
    return undefined
  }
}

/** Resolve the installed binary before switching HOME, where a shim would lose its toolchain. */
export function resolveTestNodeExecutable(): string {
  // A piped console write can be lost on process exit under process isolation.
  const executable = execFileSync('node', ['-e', 'require("node:fs").writeSync(1, process.execPath)'], {
    encoding: 'utf8',
    timeout: 5_000,
    env: { ...createOfflineTestEnvironment(disableToolInstallation), NODE_ENV: 'test' },
  }).trim()
  if (!isAbsolute(executable)) throw new Error('Could not resolve the installed Node executable before entering the test sandbox')
  return executable
}

export function createSandboxedTestEnvironment(
  sandboxHome: string,
  overrides: Record<string, string> = {},
  source: NodeJS.ProcessEnv = process.env,
) {
  const configHome = join(sandboxHome, '.config')
  const dataHome = join(sandboxHome, '.local', 'share')
  const cacheHome = join(sandboxHome, '.cache')
  const stateHome = join(sandboxHome, '.local', 'state')
  const tempHome = join(sandboxHome, 'tmp')
  for (const directory of [configHome, dataHome, cacheHome, stateHome, tempHome]) {
    mkdirSync(directory, { recursive: true })
  }

  const runtimePath: Record<string, string> = process.versions.bun && overrides.PATH === undefined
    ? { PATH: [dirname(process.execPath), source.PATH].filter(Boolean).join(delimiter) }
    : {}
  const runtimeMiseDataDir = process.versions.bun ? resolveMiseDataDir(process.execPath) : undefined
  return createOfflineTestEnvironment({
    ...disableToolInstallation,
    ...runtimePath,
    ...(runtimeMiseDataDir ? { MISE_DATA_DIR: runtimeMiseDataDir } : {}),
    HOME: sandboxHome,
    USERPROFILE: sandboxHome,
    APPDATA: configHome,
    LOCALAPPDATA: join(sandboxHome, '.local'),
    XDG_CONFIG_HOME: configHome,
    XDG_DATA_HOME: dataHome,
    XDG_CACHE_HOME: cacheHome,
    XDG_STATE_HOME: stateHome,
    CODEX_HOME: join(sandboxHome, '.codex'),
    GH_CONFIG_DIR: join(configHome, 'gh'),
    CLAUDE_CONFIG_DIR: join(sandboxHome, '.claude'),
    TEMP: tempHome,
    TMP: tempHome,
    TMPDIR: tempHome,
    BUN_OPTIONS: '--no-env-file',
    ECHOFLOW_DISABLE_TERMINAL_SHELL_ENV: '1',
    NODE_ENV: 'test',
    ...overrides,
  }, source)
}

function openDirectoryTree(directory: string) {
  const stat = lstatSync(directory)
  if (!stat.isDirectory()) return
  if ((stat.mode & 0o700) !== 0o700) chmodSync(directory, stat.mode | 0o700)
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) openDirectoryTree(join(directory, entry.name))
  }
}

function describeCleanupError(error: unknown) {
  if (!(error instanceof Error)) return String(error)
  const systemError = error as NodeJS.ErrnoException
  return JSON.stringify({ message: error.message, code: systemError.code, syscall: systemError.syscall, path: systemError.path })
}

function describeSandboxRemainder(directory: string) {
  // Metadata only: bound the output and never traverse symlinks or read test data.
  try {
    const entries = readdirSync(directory).sort()
    return JSON.stringify({
      entries: entries.slice(0, 12).map(name => {
        try {
          const stat = lstatSync(join(directory, name))
          return { name, type: stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : 'file', mode: (stat.mode & 0o777).toString(8) }
        } catch (error) {
          return { name, error: describeCleanupError(error) }
        }
      }),
      omitted: Math.max(0, entries.length - 12),
    })
  } catch (error) {
    return describeCleanupError(error)
  }
}

/**
 * Remove a lane's sandbox HOME without letting a test's leftovers turn a finished,
 * passing run red. A read-only directory left under the sandboxed TMPDIR blocks a
 * plain recursive rm on POSIX, so open the tree up (never following links) and
 * retry; anything still in the way (macOS runners have reported EROFS) becomes a
 * warning. The sandbox lives under the OS temp dir, so nothing user-owned leaks.
 */
export function removeTestSandbox(directory: string, label: string, warn: (message: string) => void = console.warn) {
  let initialError: unknown
  try {
    rmSync(directory, { recursive: true, force: true })
    return
  } catch (error) {
    initialError = error
  }
  let stage = 'open-directory-tree'
  try {
    openDirectoryTree(directory)
    stage = 'retry-rm'
    rmSync(directory, { recursive: true, force: true })
  } catch (error) {
    const prefix = process.env.GITHUB_ACTIONS === 'true' ? '::warning::' : ''
    warn(`${prefix}${label}: could not remove test sandbox ${directory}: ${describeCleanupError(error)}; stage=${stage}; initial=${describeCleanupError(initialError)}; platform=${process.platform}; bun=${process.versions.bun ?? 'none'}; remaining=${describeSandboxRemainder(directory)}`)
    return { error }
  }
}
