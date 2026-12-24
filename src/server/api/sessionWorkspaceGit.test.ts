import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitPrStatusService, type WorkspaceGitStatus } from '../services/gitPrStatusService.js'
import { gitPathKey } from '../services/workspaceGit.js'
import { handleSessionWorkspaceGitRoute } from './sessionWorkspaceGit.js'

let root: string
let repo: string
let service: GitPrStatusService

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function commit(cwd: string, message: string) {
  git(cwd, 'commit', '--allow-empty', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

function initialize(cwd: string) {
  git(cwd, 'init', '-b', 'topic')
  git(cwd, 'remote', 'add', 'origin', 'git@github.com:fixture/project.git')
}

async function get(cwd = repo, revision?: string) {
  const req = new Request('http://localhost/api/sessions/s1/workspace/git' + (revision ? '?pr=' + revision : ''))
  const res = await handleSessionWorkspaceGitRoute(req, cwd, service)
  expect(res.headers.get('cache-control')).toBe('no-store')
  const status = await res.json() as WorkspaceGitStatus
  if (status.state !== 'ok') throw new Error(status.state)
  return status
}

async function fake(output: unknown, error?: string, delay = false) {
  await writeFile(join(root, 'response.json'), JSON.stringify({ output, error, delay }))
}

async function calls() {
  const text = await readFile(join(root, 'calls'), 'utf8')
  return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'workspace-git-'))
  repo = join(root, 'repo with spaces')
  await mkdir(repo)
  const script = join(root, 'fake-gh.mjs')
  await writeFile(script, `
    import { appendFileSync, existsSync, readFileSync } from 'node:fs'
    import { join } from 'node:path'
    const file = name => join(import.meta.dirname, name)
    const data = JSON.parse(readFileSync(file('response.json'), 'utf8'))
    appendFileSync(file('calls'), JSON.stringify(process.argv.slice(2)) + '\\n')
    while (data.delay && !existsSync(file('release'))) await Bun.sleep(10)
    if (data.error) {
      console.error(data.error)
      process.exit(1)
    }
    console.log(JSON.stringify(data.output))
  `)
  await writeFile(join(root, 'calls'), '')
  service = new GitPrStatusService([process.execPath, script])
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('session Git workspace', () => {
  it('re-probes init, nested repositories, detached HEAD, same-SHA branches, commits and removed worktrees', async () => {
    expect((await service.getStatus(repo)).state).toBe('not_git_repo')
    initialize(repo)
    expect(await get()).toMatchObject({ branch: 'topic', headSha: null })
    const sha = commit(repo, 'one')
    const first = await get()
    expect(first).toMatchObject({ branch: 'topic', headSha: sha, repository: 'fixture/project' })
    const subdir = join(repo, 'subdir')
    await mkdir(subdir)
    expect((await get(subdir)).revision).toBe(first.revision)
    initialize(subdir)
    expect(await get(subdir)).toMatchObject({ branch: 'topic', headSha: null })
    git(repo, 'switch', '-c', 'other')
    const other = await get()
    expect(other.revision).not.toBe(first.revision)
    expect(other.headSha).toBe(sha)
    const sha2 = commit(repo, 'two')
    expect(await get(repo, first.revision)).toMatchObject({ branch: 'other', headSha: sha2 })
    const worktree = join(root, 'checkout')
    git(repo, 'worktree', 'add', worktree, 'topic')
    expect((await get(worktree)).revision).not.toBe(first.revision)
    const sha3 = commit(worktree, 'three')
    expect((await get(worktree)).headSha).toBe(sha3)
    expect((await get()).headSha).toBe(sha2)
    git(repo, 'switch', '--detach')
    expect(await get()).toMatchObject({ branch: null, headSha: sha2 })
    git(repo, 'worktree', 'remove', worktree)
    expect((await service.getStatus(worktree)).state).toBe('missing_workdir')
    expect(await calls()).toEqual([])
  })

  it('folds Windows drive and UNC paths while retaining POSIX spelling', () => {
    expect(gitPathKey('D:/Project/code/', 'win32')).toBe(gitPathKey('d:\\project\\CODE', 'win32'))
    expect(gitPathKey('//Server/Share/Repo', 'win32')).toBe(gitPathKey('\\\\server\\share\\repo', 'win32'))
    expect(gitPathKey('/work/Code', 'linux')).not.toBe(gitPathKey('/work/code', 'linux'))
  })

  it('coalesces the same PR check, keeps new SHA queries independent and drops late results', async () => {
    initialize(repo)
    const headRefOid = commit(repo, 'first')
    const first = await get()
    const pr = { headRefOid, headRefName: 'topic', isCrossRepository: false, number: 42,
      state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED', mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN', statusCheckRollup: [{ conclusion: 'SUCCESS' }] }
    await fake([pr], undefined, true)
    const pending = Promise.all([get(repo, first.revision), get(repo, first.revision)])
    try {
      for (let i = 0; i < 100 && !(await calls()).length; i++) await Bun.sleep(10)
      const recorded = await calls()
      expect(recorded).toHaveLength(1)
      expect(recorded[0].slice(0, 6)).toEqual(['pr', 'list', '--repo', 'github.com/fixture/project', '--head', 'topic'])
      const currentSha = commit(repo, 'second')
      const current = await get()
      await fake([{ ...pr, headRefOid: currentSha, number: 43, mergeStateStatus: 'DIRTY',
        statusCheckRollup: [{ conclusion: 'FAILURE' }, { state: 'SUCCESS' }, { status: 'IN_PROGRESS' }, { state: 'OTHER' }] }])
      expect(await get(repo, current.revision)).toMatchObject({
        headSha: currentSha,
        pr: { state: 'ok', number: 43, merge: 'conflicts', review: 'approved',
          checks: { passed: 1, failed: 1, pending: 1, unknown: 1 } },
      })
    } finally {
      await writeFile(join(root, 'release'), '')
      const late = await pending
      for (const result of late) expect(result.pr).toBeUndefined()
    }
    expect(await calls()).toHaveLength(2)
  })

  it('distinguishes unavailable PR data without exposing stderr or attributing old checks', async () => {
    initialize(repo)
    const sha = commit(repo, 'one')
    const { revision } = await get()
    for (const [message, state] of [
      ['run gh auth login', 'unauthenticated'], ['HTTP 429', 'rate_limited'], ['dial tcp: network unreachable', 'offline'],
      ['unexpected details', 'error'],
    ] as const) {
      await fake(null, message)
      expect((await get(repo, revision)).pr).toEqual({ state })
    }
    await fake([])
    expect((await get(repo, revision)).pr).toEqual({ state: 'none' })
    const pr = { isCrossRepository: false, headRefName: 'topic', headRefOid: 'b'.repeat(40),
      state: 'OPEN', number: 7, statusCheckRollup: [{ state: 'SUCCESS' }] }
    await fake([pr])
    expect((await get(repo, revision)).pr).toEqual({ state: 'different_head' })
    await fake([{ ...pr, headRefOid: sha, isCrossRepository: true }])
    expect((await get(repo, revision)).pr).toEqual({ state: 'none' })
    await fake([{ ...pr, headRefOid: sha, state: 'MERGED' }])
    expect((await get(repo, revision)).pr).toMatchObject({ state: 'ok', review: 'merged', checks: { passed: 1 } })
    service = new GitPrStatusService([join(root, 'missing-cli')])
    expect((await get(repo, revision)).pr).toEqual({ state: 'unavailable' })
  })

  it('accepts only reads, rejects an invalid revision and never sends arbitrary remotes to gh', async () => {
    const url = 'http://localhost/api/sessions/s1/workspace/git'
    expect((await handleSessionWorkspaceGitRoute(new Request(url, { method: 'POST' }), repo, service)).status).toBe(405)
    expect((await handleSessionWorkspaceGitRoute(new Request(url + '?pr=branch'), repo, service)).status).toBe(400)
    initialize(repo)
    commit(repo, 'one')
    git(repo, 'remote', 'set-url', 'origin', 'https://fixture:fake@example.test/o/repo.git')
    const local = await get()
    expect(local.repository).toBeNull()
    expect(JSON.stringify(await get(repo, local.revision))).not.toContain('fake')
    expect(await calls()).toEqual([])
  })
})
