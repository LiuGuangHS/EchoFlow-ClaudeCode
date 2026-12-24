import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { execa } from 'execa'
import { parseGitRemote } from '../../utils/detectRepository.js'
import { isValidGitSha } from '../../utils/git/gitFilesystem.js'
import { normalizeDriveRootPathForPlatform } from './windowsDrivePath.js'

export type WorkspaceGitHead = {
  state: 'ok'
  branch: string | null
  headSha: string | null
  repository: string | null
  /** Opaque repository, worktree, origin, branch and commit identity. */
  revision: string
}

export type WorkspaceGitIdentity = WorkspaceGitHead | {
  state: 'not_git_repo' | 'missing_workdir' | 'error'
}

export function gitPathKey(directory: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return directory
  return path.win32.resolve(normalizeDriveRootPathForPlatform(directory, platform)).toLowerCase()
}

export async function readWorkspaceGit(cwd: string, args: string[], maxBuffer = 64 * 1024) {
  const env = { ...process.env }
  // Observe the session's own index, even when the server was launched by Git.
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX', 'GIT_CEILING_DIRECTORIES']) delete env[name]
  const result = await execa('git', [
    '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args,
  ], {
    cwd, maxBuffer, timeout: 3_000, windowsHide: true, reject: false, extendEnv: false, stdin: 'ignore',
    stripFinalNewline: false,
    env: { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
  })
  return { code: result.exitCode ?? -1, stdout: result.stdout, stderr: result.stderr, truncated: result.isMaxBuffer }
}

function githubRepository(remote: string): string | null {
  const parsed = parseGitRemote(remote)
  if (parsed?.host.toLowerCase() !== 'github.com') return null
  if (!/^[\w-]+$/.test(parsed.owner) || !/^[\w.-]+$/.test(parsed.name) || /^\.+$/.test(parsed.name)) return null
  return `${parsed.owner}/${parsed.name}`
}

/** Do not memoize the root: git init in a nested workspace can replace its parent immediately. */
export async function readWorkspaceGitHead(workDir: string): Promise<WorkspaceGitIdentity> {
  const cwd = await realpath(normalizeDriveRootPathForPlatform(workDir)).catch(() => null)
  if (!cwd) return { state: 'missing_workdir' }
  const result = await readWorkspaceGit(cwd, [
    'rev-parse', '--show-toplevel', '--absolute-git-dir', '--path-format=absolute', '--git-common-dir',
    '--verify', '--quiet', 'HEAD',
  ])
  if (result.code === 128 && result.stderr.includes('not a git repository')) return { state: 'not_git_repo' }
  // --verify exits 1 on an unborn branch, after printing the three paths.
  const paths = result.stdout.trimEnd().split(/\r?\n/)
  const [root, gitDir, commonDir, headSha = null] = paths
  if (!root || !gitDir || !commonDir || paths.length > 4 ||
      !(result.code === 1 && !headSha || result.code === 0 && headSha && isValidGitSha(headSha))) {
    return { state: 'error' }
  }
  const [symbolic, origin] = await Promise.all([
    readWorkspaceGit(cwd, ['branch', '--show-current']),
    readWorkspaceGit(cwd, ['remote', 'get-url', 'origin']),
  ])
  if (symbolic.code !== 0) return { state: 'error' }
  const branch = symbolic.stdout.trim() || null
  const repository = origin.code === 0 ? githubRepository(origin.stdout.trim()) : null
  const revision = createHash('sha256').update(JSON.stringify([
    gitPathKey(commonDir), gitPathKey(gitDir), gitPathKey(root), repository, branch, headSha,
  ])).digest('hex')
  return { state: 'ok', branch, headSha, repository, revision }
}
