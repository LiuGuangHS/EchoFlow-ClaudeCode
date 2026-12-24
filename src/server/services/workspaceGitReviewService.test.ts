import { afterEach, beforeEach, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveBackupPath, type FileHistorySnapshot } from '../../utils/fileHistory.js'
import { WorkspaceGitReviewService } from './workspaceGitReviewService.js'

let root: string
let cwd: string
let sessionId: string
const originalConfig = process.env.CLAUDE_CONFIG_DIR
const all = { kind: 'uncommitted' } as const
const staged = { kind: 'staged' } as const

function git(...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'git-review-'))
  process.env.CLAUDE_CONFIG_DIR = join(root, 'config')
  cwd = join(root, 'work')
  sessionId = crypto.randomUUID()
  await mkdir(cwd)
  git('init', '-b', 'first')
})

afterEach(async () => {
  if (originalConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalConfig
  await rm(root, { recursive: true, force: true })
})

it('previews the index and worktree separately before the first commit, then follows real branches and commits', async () => {
  const service = new WorkspaceGitReviewService(async () => cwd)
  const file = join(cwd, 'new file')
  await writeFile(file, 'staged\n')
  git('add', 'new file')
  await writeFile(file, 'newer\n')
  await writeFile(join(cwd, 'fresh'), 'untracked\n')
  const status = await service.getStatus(sessionId, all)
  expect(status.state).toBe('ok')
  expect(status.files.map(item => item.path).sort()).toEqual(['fresh', 'new file'])
  expect(status).toMatchObject({ readOnly: true, git: { branch: 'first', headSha: null } })
  expect((await service.getFileDiff(sessionId, { path: 'new file', source: all })).diff).toContain('+newer')
  expect((await service.getFileDiff(sessionId, { path: 'fresh', source: all })).diff).toContain('+untracked')
  expect((await service.getStatus(sessionId, staged)).files.map(item => item.path)).toEqual(['new file'])
  expect((await service.getFileDiff(sessionId, { path: 'new file', source: staged })).diff).toContain('+staged')
  const before = await service.getRevision(sessionId, all)
  git('commit', '-m', 'first')
  const first = await service.getStatus(sessionId, all)
  expect(first.git?.headSha).toBe(git('rev-parse', 'HEAD'))
  expect(first.viewRevision).not.toBe(before.viewRevision)
  git('switch', '-c', 'second')
  const second = await service.getStatus(sessionId, all)
  expect(second.viewRevision).not.toBe(first.viewRevision)
  expect(second.git?.branch).toBe('second')
  expect((await service.getRevision(sessionId, all)).viewRevision).toBe(second.viewRevision)
  expect((await service.getFileDiff(sessionId, { path: 'new file', source: all })).viewRevision).toBe(second.viewRevision)
  git('commit', '--allow-empty', '-m', 'second')
  expect((await service.getRevision(sessionId, all)).viewRevision).not.toBe(second.viewRevision)
  const current = await service.getStatus(sessionId, all)
  expect((await service.stage(sessionId, { source: all, snapshot: current.snapshot, paths: ['new file'] })).state).toBe('ok')
  expect(git('show', ':new file')).toBe('newer')
})

it('uses a saved baseline for ignored edits, suppresses CRLF churn and never enumerates unrelated ignored files', async () => {
  git('config', 'core.autocrlf', 'true')
  await writeFile(join(cwd, '.gitignore'), '*.local\n')
  await writeFile(join(cwd, 'tracked'), 'one\ntwo\nthree\n')
  git('add', '.gitignore', 'tracked')
  git('commit', '-m', 'base')
  await writeFile(join(cwd, 'tracked'), 'one\r\nchanged\r\nthree\r\n')
  await writeFile(join(cwd, 'edit.local'), 'one\r\nchanged\r\nthree\r\n')
  await writeFile(join(cwd, 'line.local'), 'one\r\ntwo\r\nthree\r\n')
  await writeFile(join(cwd, 'other.local'), 'private')
  await writeFile(join(cwd, 'missing.local'), 'old file with no surviving backup')
  const backup = resolveBackupPath('before', sessionId)
  expect(backup).toBe(join(root, 'config', 'file-history', sessionId, 'before'))
  const timestamp = new Date()
  const snapshots: FileHistorySnapshot[] = [{
    timestamp, messageId: crypto.randomUUID(),
    trackedFileBackups: Object.fromEntries(['edit.local', 'line.local', 'missing.local'].map(name =>
      [name, { backupFileName: name === 'missing.local' ? 'gone' : 'before', version: 1, backupTime: timestamp }])),
  }]
  const service = new WorkspaceGitReviewService(async () => cwd, { history: async () => snapshots })
  await mkdir(dirname(backup), { recursive: true })
  try {
    await writeFile(backup, 'one\ntwo\nthree\n')
    const status = await service.getStatus(sessionId, all)
    expect(status.files.map(file => file.path).sort()).toEqual(['edit.local', 'tracked'])
    expect(status.partial).toBe(true)
    expect(status.files.find(file => file.path === 'edit.local')).toMatchObject({ sessionOnly: true, additions: 1, deletions: 1 })
    for (const path of ['edit.local', 'tracked']) {
      const diff = await service.getFileDiff(sessionId, { source: all, path })
      expect(diff.diff).toContain('-two\n+changed')
      expect(diff.diff).not.toContain('-one')
      expect(diff.diff).not.toContain('+three')
    }
    for (const path of ['missing.local', 'other.local', 'line.local']) {
      expect((await service.getFileDiff(sessionId, { source: all, path })).diff).toBeUndefined()
    }
    await writeFile(join(cwd, 'edit.local'), 'one\r\nnext\r\nthree\r\n')
    expect((await service.getRevision(sessionId, all)).viewRevision).not.toBe(status.viewRevision)
    expect(await readFile(backup, 'utf8')).toBe('one\ntwo\nthree\n')
  } finally {
    await rm(dirname(backup), { recursive: true, force: true })
  }
})

it('bounds large nested reviews and exposes only a partial read-only comparison', async () => {
  git('commit', '--allow-empty', '-m', 'first')
  await writeFile(join(cwd, 'outside.txt'), 'outside')
  const nested = join(cwd, 'nested')
  await mkdir(nested)
  await Promise.all(Array.from({ length: 300 }, (_, index) => writeFile(join(nested, `file-${index}`), 'data\n')))
  const service = new WorkspaceGitReviewService(async () => nested)
  const status = await service.getStatus(sessionId, all)
  expect(status).toMatchObject({ state: 'ok', partial: true, readOnly: true })
  expect(status.files.length).toBeLessThan(300)
  expect(status.files.length).toBeGreaterThan(0)
  expect(status.files.every(file => file.path.startsWith('file-'))).toBe(true)
  const diff = await service.getFileDiff(sessionId, { source: all, path: status.files[0]!.path })
  expect(diff.diff).toContain('+data')
  expect(diff.viewRevision).toBe(status.viewRevision)
  expect((await service.getFileDiff(sessionId, { source: all, path: '../outside.txt' })).diff).toBeUndefined()
})

it('rechecks the live checkout when history arrives after a branch change', async () => {
  git('commit', '--allow-empty', '-m', 'first')
  let changed = false
  const service = new WorkspaceGitReviewService(async () => cwd, {
    history: async () => {
      if (!changed) {
        changed = true
        git('switch', '-c', 'new-branch')
        git('commit', '--allow-empty', '-m', 'new commit')
      }
      return []
    },
  })
  const result = await service.getStatus(sessionId, all)
  expect(result.git).toMatchObject({ branch: 'new-branch', headSha: git('rev-parse', 'HEAD') })
  expect(result.source.resolvedBase).toBe(result.git?.headSha)
})

it('keeps complete hunks in an oversized tracked diff and flags the partial result', async () => {
  const file = join(cwd, 'large.txt')
  const gap = 'line\n'.repeat(20)
  await writeFile(file, 'first\n' + gap + 'last\n')
  git('add', 'large.txt')
  git('commit', '-m', 'first')
  await writeFile(file, 'changed\n' + gap + 'x'.repeat(1024 * 1024) + '\n')
  const service = new WorkspaceGitReviewService(async () => cwd)
  const result = await service.getFileDiff(sessionId, { path: 'large.txt', source: all })
  expect(result.partial).toBe(true)
  expect(result.diff).toContain('+changed')
  expect(result.diff).not.toContain('-last')
  expect(result.diff?.length).toBeLessThan(1024)
})

it.skipIf(process.platform === 'win32')('keeps symbolic links outside the preview, including ignored history aliases', async () => {
  await writeFile(join(root, 'outside'), 'private')
  await writeFile(join(cwd, '.gitignore'), 'link\n')
  await symlink(root, join(cwd, 'link'))
  const timestamp = new Date()
  const history = async (): Promise<FileHistorySnapshot[]> => [{
    timestamp, messageId: crypto.randomUUID(),
    trackedFileBackups: { 'link/outside': { backupFileName: null, version: 1, backupTime: timestamp } },
  }]
  const service = new WorkspaceGitReviewService(async () => cwd, { history })
  const status = await service.getStatus(sessionId, all)
  expect(status.files.map(file => file.path)).toEqual(['.gitignore'])
  expect((await service.getFileDiff(sessionId, { source: all, path: 'link/outside' })).diff).toBeUndefined()
})
