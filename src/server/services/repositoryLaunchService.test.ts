import { afterEach, expect, test } from 'bun:test'
import { execFile as execFileCallback } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { clearFilesystemAccessRootsForTests } from './filesystemAccessRoots.js'
import {
  getRepositoryContext,
  prepareRuntimeWorkspace,
  prepareSessionWorkspace,
  resolveSessionWorkspaceLaunch,
  verifyRuntimeWorkspace,
  withRuntimeCheckout,
} from './repositoryLaunchService.js'

const execFile = promisify(execFileCallback)
let fixture: string | undefined

afterEach(async () => {
  clearFilesystemAccessRootsForTests()
  if (fixture) await rm(fixture, { recursive: true, force: true })
  fixture = undefined
})

async function createRepository() {
  fixture = await realpath(await mkdtemp(join(tmpdir(), 'repository-context-batch-')))
  const main = join(fixture, 'main')
  await mkdir(main)
  const git = async (...args: string[]) => execFile('git', args, {
    cwd: main,
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(fixture!, 'empty-git-config'), GIT_CONFIG_NOSYSTEM: '1' },
  })
  await git('init', '--quiet', '--initial-branch=main')
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '--quiet', '-m', 'fixture')
  return { main, git, root: fixture }
}

test('runtime launch owns a single worktree across retries and verifies its checkout on resume', async () => {
  const { main, git } = await createRepository()
  const sessionId = 'deadbeef-owner'
  const plan = await resolveSessionWorkspaceLaunch(main, { branch: 'main', worktree: true }, sessionId)
  const headCommit = (await git('rev-parse', 'HEAD')).stdout.trim()
  expect(plan.workDir).toBe(main)
  const launch = await prepareRuntimeWorkspace(sessionId, plan)
  const cwd = launch.workDir
  expect(cwd).toBe(plan.repository!.worktreePath!)
  expect(launch.repository).toMatchObject({ headCommit, checkoutRoot: cwd, requestedWorkDir: main })
  expect((await git('-C', cwd, 'branch', '--show-current')).stdout.trim()).toBe(plan.repository!.worktreeBranch!)
  await writeFile(join(cwd, 'mine'), 'keep')
  expect(await prepareRuntimeWorkspace(sessionId, plan)).toEqual(launch)
  await expect(prepareRuntimeWorkspace('deadbeef-other', plan)).rejects.toThrow()
  await expect(prepareRuntimeWorkspace(sessionId, launch, { branch: 'main', worktree: false })).rejects.toThrow()
  expect(await readFile(join(cwd, 'mine'), 'utf8')).toBe('keep')
  await git('-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--allow-empty', '--quiet', '-m', 'advance')
  await verifyRuntimeWorkspace(sessionId, launch)
  await git('-C', cwd, 'switch', '-c', 'unrelated')
  await expect(verifyRuntimeWorkspace(sessionId, launch)).rejects.toThrow()
  await git('worktree', 'remove', '--force', cwd)
  await expect(prepareRuntimeWorkspace(sessionId, launch)).rejects.toThrow()
  expect((await git('worktree', 'list', '--porcelain')).stdout).not.toContain(cwd)
})

test('runtime checks branch occupancy and dirty switches, preserving nested cwd and ordinary directories', async () => {
  const { main, git, root } = await createRepository()
  const nested = join(main, 'nested')
  await mkdir(nested)
  await git('branch', 'topic')
  await git('worktree', 'add', '--quiet', '-b', 'busy', join(root, 'busy'))
  const info = { workDir: nested }
  await expect(prepareRuntimeWorkspace('new', info, { branch: 'busy' })).rejects.toThrow()
  await writeFile(join(main, 'mine'), 'keep')
  await expect(prepareRuntimeWorkspace('new', info, { branch: 'topic' })).rejects.toThrow()
  expect((await git('branch', '--show-current')).stdout.trim()).toBe('main')
  expect(await readFile(join(main, 'mine'), 'utf8')).toBe('keep')
  await rm(join(main, 'mine'))
  const result = await prepareRuntimeWorkspace('new', info, { branch: 'topic' })
  expect(result).toMatchObject({ workDir: nested, repository: { checkoutRoot: main, branch: 'topic' } })
  expect((await git('branch', '--show-current')).stdout.trim()).toBe('topic')
  await expect(prepareRuntimeWorkspace('new', { workDir: root }, { worktree: true })).rejects.toThrow()
  expect(await prepareRuntimeWorkspace('new', { workDir: root })).toEqual({ workDir: root })
})

test('a branch switch never overwrites an ignored local file tracked by the target', async () => {
  const { main, git } = await createRepository()
  await writeFile(join(main, '.gitignore'), 'local.config\n')
  await git('add', '.gitignore')
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'ignore local files')
  await git('switch', '-c', 'tracked')
  const file = join(main, 'local.config')
  await writeFile(file, 'tracked')
  await git('add', '-f', 'local.config')
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'track file')
  await git('switch', 'main')
  await writeFile(file, 'local')
  await expect(prepareRuntimeWorkspace('new', { workDir: main }, { branch: 'tracked' })).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe('local')
  expect((await git('branch', '--show-current')).stdout.trim()).toBe('main')
})

test('a running turn protects its entire checkout, allows isolated work and releases on failure', async () => {
  const { main, git } = await createRepository()
  await git('branch', 'topic')
  const nested = join(main, 'app')
  await mkdir(nested)
  const interrupted = await withRuntimeCheckout(nested, async () => {
    const runtimeError = await prepareRuntimeWorkspace('new', { workDir: main }, { branch: 'topic' }).catch(error => error)
    const cliError = await prepareSessionWorkspace(main, { branch: 'topic' }, 'cli').catch(error => error)
    expect(runtimeError.message).toContain('in use')
    expect(cliError.message).toContain('in use')
    const isolated = await prepareRuntimeWorkspace('other', { workDir: main }, { branch: 'topic', worktree: true })
    expect(isolated.workDir).not.toBe(main)
    throw new Error('turn interrupted')
  }).catch(error => error)
  expect(interrupted.message).toBe('turn interrupted')
  await prepareRuntimeWorkspace('new', { workDir: main }, { branch: 'topic' })
  expect((await git('branch', '--show-current')).stdout.trim()).toBe('topic')
})

test('an interrupted Git add can finish ownership only with its own lock and original SHA', async () => {
  const { main, git } = await createRepository()
  const id = 'deadbeef-interrupted'
  const plan = await resolveSessionWorkspaceLaunch(main, { branch: 'main', worktree: true }, id)
  const { worktreePath, worktreeBranch } = plan.repository!
  const sha = (await git('rev-parse', 'HEAD')).stdout.trim()
  await git('worktree', 'add', '--lock', '--reason', 'echoflow:' + id + ':' + sha, '-b', worktreeBranch!, worktreePath!, sha)
  await expect(prepareRuntimeWorkspace('deadbeef-other', plan)).rejects.toThrow()
  expect((await git('worktree', 'list', '--porcelain')).stdout).toContain('locked echoflow:')
  const launch = await prepareRuntimeWorkspace(id, plan)
  expect(launch.workDir).toBe(worktreePath!)
  expect((await git('worktree', 'list', '--porcelain')).stdout).not.toContain('locked')
  expect(await prepareRuntimeWorkspace(id, plan)).toEqual(launch)
})

test('a nested worktree subdirectory identifies only its own checkout and HEAD', async () => {
  const { main, git } = await createRepository()
  const nested = join(main, '.claude', 'worktrees', 'feature')
  await git('worktree', 'add', '--quiet', '-b', 'feature', nested, 'HEAD')
  await git('-C', nested, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--allow-empty', '--quiet', '-m', 'feature')
  const subdirectory = join(nested, 'src')
  await mkdir(subdirectory)
  const context = await getRepositoryContext(subdirectory)
  expect(context.state).toBe('ok')
  expect(context.repoRoot).toBe(main)
  expect(context.currentBranch).toBe('feature')
  expect(context.headCommit).toBe((await git('rev-parse', 'refs/heads/feature')).stdout.trim())
  expect(context.worktrees).toEqual([
    { path: main, branch: 'main', current: false },
    { path: nested, branch: 'feature', current: true },
  ])
})

test('repository context resolves every canonical worktree beyond the directory I/O pool capacity', async () => {
  const { main, git, root } = await createRepository()
  const expected = [{ path: main, branch: 'main', current: true }]
  for (let index = 1; index < 20; index++) {
    const directory = join(root, `worktree-${String(index).padStart(2, '0')}`)
    const branch = `fixture-${index}`
    await git('worktree', 'add', '--quiet', '-b', branch, directory, 'HEAD')
    expected.push({ path: directory, branch, current: false })
    if (expected.length < 18) continue

    const context = await getRepositoryContext(main)
    expect({ total: expected.length, state: context.state, error: context.error }).toEqual({
      total: expected.length, state: 'ok', error: undefined,
    })
    expect(context.repoRoot).toBe(main)
    expect(context.worktrees).toEqual(expected)
    for (const worktree of expected) {
      expect(context.branches.find(branch => branch.name === worktree.branch)).toMatchObject({
        checkedOut: true, worktreePath: worktree.path, current: worktree.current,
      })
    }
  }
}, 30_000)
