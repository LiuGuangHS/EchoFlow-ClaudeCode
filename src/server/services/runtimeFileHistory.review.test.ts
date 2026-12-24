import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import type { FileHistoryBackup, FileHistorySnapshot } from '../../utils/fileHistory.js'

const previous = { ...process.env }
let sandbox: string
let configDir: string
let rewind: typeof import('./sessionRewindService.js')
let WorkspaceService: typeof import('./workspaceService.js').WorkspaceService
let sessionService: typeof import('./sessionService.js').sessionService

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'runtime-review-'))
  const env = createSandboxedTestEnvironment(sandbox, { DISABLE_TELEMETRY: '1' })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
  configDir = env.CLAUDE_CONFIG_DIR!
  rewind = await import('./sessionRewindService.js')
  WorkspaceService = (await import('./workspaceService.js')).WorkspaceService
  sessionService = (await import('./sessionService.js')).sessionService
})

afterAll(async () => {
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, previous)
  await rm(sandbox, { recursive: true, force: true })
})

type Call = { name: string; input: Record<string, string>; failed?: boolean }
type Turn = { id: string; calls?: Call[]; snapshot?: FileHistorySnapshot }

async function fixture(useHome = false) {
  const sessionId = crypto.randomUUID()
  const workDir = useHome ? sandbox : join(sandbox, sessionId)
  const project = join(configDir, 'projects', '-' + sessionId)
  const file = join(project, sessionId + '.jsonl')
  const history = join(configDir, 'file-history', sessionId)
  if (!useHome) await mkdir(workDir)
  await mkdir(project, { recursive: true })
  await mkdir(history, { recursive: true })
  const timestamp = new Date()
  const owner = { nativeSessionId: 'native-' + sessionId, accountFingerprint: 'a'.repeat(64) }
  const executionBinding = {
    schemaVersion: 1, engineId: 'antigravity', driverId: 'antigravity-acp',
    installationId: 'fixture', ...owner, cwd: workDir,
  }
  async function backup(content: string | null): Promise<FileHistoryBackup> {
    const backupFileName = content === null ? null : crypto.randomUUID()
    if (backupFileName) await writeFile(join(history, backupFileName), content!)
    return { backupFileName, version: 1, backupTime: timestamp }
  }
  async function record(...turns: Turn[]) {
    const rows: object[] = [{ type: 'session-meta', isMeta: true, workDir, executionBinding }]
    for (const { id, calls, snapshot } of turns) {
      rows.push({ type: 'user', uuid: id, message: { role: 'user', content: 'Update ' + id } })
      for (const { name, input, failed } of calls ?? []) {
        const tool = crypto.randomUUID()
        rows.push(
          { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: tool, name, input }] } },
          { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, is_error: !!failed, content: 'result' }] } },
        )
      }
      rows.push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] } })
      if (snapshot) rows.push({ type: 'file-history-snapshot', messageId: id, snapshot })
    }
    await writeFile(file, rows.map(row => JSON.stringify({
      sessionId, cwd: workDir, timestamp, uuid: crypto.randomUUID(), ...row,
    })).join('\n') + '\n')
  }
  const workspace = new WorkspaceService(
    async () => workDir,
    id => sessionService.getSessionMessages(id),
    id => sessionService.getSessionFileHistorySnapshots(id, { bounded: true }),
  )
  return { sessionId, workDir, owner, file, timestamp, history, backup, record, workspace }
}

const edit = { name: 'Edit', input: { file_path: 'a.txt', old_string: 'start', new_string: 'transient' } }

test('the runtime writer can append the active turn inside HOME without capturing its own JSONL', async () => {
  const { startRuntimeFileHistory } = await import('./runtimeFileHistory.js')
  const { sessionId, owner, workDir, record } = await fixture(true)
  await record()
  const uuid = crypto.randomUUID()
  const turn = await startRuntimeFileHistory(sessionId, workDir, uuid)
  await sessionService.appendRuntimeMessage(sessionId, owner, { text: 'Make the report', uuid })
  const tool = crypto.randomUUID()
  await sessionService.appendRuntimeMessage(sessionId, owner, {
    parentUuid: uuid, blocks: [{ type: 'tool_use', uuid: tool, id: tool, name: 'Bash', input: { command: 'report' } }],
  })
  await writeFile(join(workDir, 'report.txt'), 'result\n')
  const fileHistory = await turn.finish()
  expect(Object.keys(fileHistory!.trackedFileBackups)).toEqual(['report.txt'])
  await sessionService.appendRuntimeMessage(sessionId, owner, {
    parentUuid: tool, fileHistory, blocks: [
      { type: 'tool_result', uuid: crypto.randomUUID(), tool_use_id: tool, content: 'ok', is_error: false },
      { type: 'text', uuid: crypto.randomUUID(), text: 'Done' },
    ],
  })
  // The writer can lose its acknowledgement after the final append. Its
  // failure path must leave the already-referenced copies readable.
  await turn.dispose()
  expect(await sessionService.getSessionFileHistorySnapshots(sessionId)).toHaveLength(1)
  const [checkpoint] = await rewind.listSessionTurnCheckpoints(sessionId)
  expect(checkpoint?.code.filesChanged).toEqual([join(workDir, 'report.txt')])
  expect((await rewind.getSessionTurnCheckpointDiff(sessionId, { targetUserMessageId: uuid }, 'report.txt')).diff)
    .toContain('+result')
})

test('a stored Write or old snapshot cannot reintroduce product state into runtime review', async () => {
  const { sessionId, file, timestamp, backup, record, workDir, workspace } = await fixture(true)
  const id = crypto.randomUUID()
  const path = join(configDir, 'file-history', 'another', 'copy')
  await record({
    id, calls: [edit, { name: 'Write', input: { path: file, content: 'private\n' } }],
    snapshot: {
      messageId: id, timestamp, trackedFileBackups: { [path]: await backup(null) },
      completedFileBackups: { [path]: await backup('private\n') },
    },
  })
  const [checkpoint] = await rewind.listSessionTurnCheckpoints(sessionId)
  expect(checkpoint?.code.filesChanged).toEqual([join(workDir, 'a.txt')])
  for (const requested of [file, path]) {
    const result = await rewind.getSessionTurnCheckpointDiff(sessionId, { targetUserMessageId: id }, requested)
    expect(result.state).toBe('missing')
  }
  const live = await workspace.getStatus(sessionId)
  expect(live.changedFiles.map(entry => entry.path)).toEqual(['a.txt'])
  expect((await workspace.getDiff(sessionId, file)).diff).toBeUndefined()
})

test('both checkpoint views keep the recorded turn, including shell files and reverted edits', async () => {
  const { sessionId, workDir, timestamp, backup, record } = await fixture()
  const id = crypto.randomUUID()
  const next = crypto.randomUUID()
  const a = await backup('start\n')
  await record({
    id, calls: [edit, { name: 'Edit', input: { path: 'a.txt', old_string: 'transient', new_string: 'start' } }],
    snapshot: {
      messageId: id, timestamp, trackedFileBackups: { 'a.txt': a, 'generated.txt': await backup(null) },
      completedFileBackups: { 'a.txt': a, 'generated.txt': await backup('from shell\n') },
    },
  }, {
    id: next,
    snapshot: {
      messageId: next, timestamp, trackedFileBackups: { 'a.txt': await backup('other writer\n') },
      completedFileBackups: { 'a.txt': await backup('second\n') },
    },
  })
  await writeFile(join(workDir, 'a.txt'), 'today\n')
  for (const frozen of [true, false]) {
    const checkpoints = await rewind.listSessionTurnCheckpoints(sessionId, undefined, frozen)
    expect(checkpoints.map(c => c.code.filesChanged)).toEqual([[join(workDir, 'generated.txt')], [join(workDir, 'a.txt')]])
    expect(checkpoints.map(c => c.restoreAvailable)).toEqual([false, false])
    const first = { targetUserMessageId: id }
    expect((await rewind.getSessionTurnCheckpointDiff(sessionId, first, 'a.txt', frozen)).state).toBe('missing')
    expect((await rewind.getSessionTurnCheckpointDiff(sessionId, first, 'generated.txt', frozen)).diff).toContain('+from shell')
    const diff = await rewind.getSessionTurnCheckpointDiff(sessionId, { targetUserMessageId: next }, 'a.txt', frozen)
    expect(diff.diff).toContain('-other writer')
    expect(diff.diff).toContain('+second')
    expect(diff.diff).not.toContain('today')
  }
})

test('without captured bytes only successful recorded mutations contribute to review', async () => {
  const { sessionId, workDir, record } = await fixture()
  const id = crypto.randomUUID()
  await record({ id, calls: [
    edit, { name: 'Write', input: { path: 'b.txt', content: 'created\n' } },
    { name: 'Write', input: { path: 'denied.txt', content: 'denied\n' }, failed: true },
    { name: 'Write', input: { path: '../outside.txt', content: 'outside\n' } },
  ] })
  const [checkpoint] = await rewind.listSessionTurnCheckpoints(sessionId)
  expect(checkpoint).toMatchObject({
    restoreAvailable: false,
    code: { available: true, filesChanged: [join(workDir, 'a.txt'), join(workDir, 'b.txt')], insertions: 2, deletions: 1 },
  })
  const target = { targetUserMessageId: id }
  expect((await rewind.getSessionTurnCheckpointDiff(sessionId, target, 'a.txt')).diff).toContain('+transient')
  expect((await rewind.getSessionTurnCheckpointDiff(sessionId, target, 'b.txt')).diff).toContain('+created')
  expect((await rewind.getSessionTurnCheckpointDiff(sessionId, target, '../outside.txt')).state).toBe('missing')
})

test('non-Git status and diff use the earliest recorded bytes and suppress reverted transcript fragments', async () => {
  const { sessionId, workDir, timestamp, backup, record, workspace } = await fixture()
  const id = crypto.randomUUID()
  await record({
    id, calls: [edit],
    snapshot: {
      messageId: id, timestamp, trackedFileBackups: { 'a.txt': await backup('context\nstart\n') },
      completedFileBackups: { 'a.txt': await backup('context\ncaptured\n') },
    },
  })
  await writeFile(join(workDir, 'a.txt'), 'context\nlatest\n')
  expect((await workspace.getStatus(sessionId)).changedFiles).toMatchObject([{ path: 'a.txt', additions: 1, deletions: 1 }])
  const patch = (await workspace.getDiff(sessionId, 'a.txt')).diff
  expect(patch).toContain('+latest')
  expect(patch).toContain('\n context\n-start\n+latest')
  expect(patch).not.toContain('-context')
  await writeFile(join(workDir, 'a.txt'), 'context\nstart\n')
  expect((await workspace.getStatus(sessionId)).changedFiles).toEqual([])
  expect((await workspace.getDiff(sessionId, 'a.txt')).diff).toBeUndefined()
})

test('unknown or unsafe history and disk boundaries never imply a creation or deletion', async () => {
  const { sessionId, workDir, timestamp, history, backup, record, workspace } = await fixture()
  const id = crypto.randomUUID()
  const text = await backup('text\n')
  const lost = await backup('expired\n')
  await rm(join(history, lost.backupFileName!))
  await writeFile(join(workDir, 'lost.txt'), 'still here\n')
  await writeFile(join(workDir, 'binary'), Buffer.from([0, 1]))
  await writeFile(join(workDir, 'invalid'), Buffer.from([0xff]))
  await symlink(history, join(workDir, 'linked'), 'dir')
  await record({ id, snapshot: {
    messageId: id, timestamp, trackedFileBackups: {
      'lost.txt': lost, binary: text, invalid: text, 'linked/absent': text, 'removed.txt': text,
      ['linked/' + text.backupFileName]: await backup(null),
    },
  } })
  expect((await workspace.getStatus(sessionId)).changedFiles).toEqual([
    { path: 'removed.txt', status: 'deleted', additions: 0, deletions: 1 },
  ])
})

test('an external native conversation rejects rewind before any transcript or disk mutation', async () => {
  const { sessionId, file, record } = await fixture()
  const id = crypto.randomUUID()
  await record({ id })
  const original = await readFile(file, 'utf8')
  const target = { targetUserMessageId: id }
  await expect(rewind.previewSessionRewind(sessionId, target)).rejects.toThrow(/Antigravity/)
  for (const mode of ['conversation', 'code', 'both'] as const) {
    await expect(rewind.executeSessionRewind(sessionId, target, mode)).rejects.toThrow(/Antigravity/)
  }
  expect(await readFile(file, 'utf8')).toBe(original)
})

test('session routes reload runtime pairs independently of binary output, later edits and the live workspace', async () => {
  const { startRuntimeFileHistory } = await import('./runtimeFileHistory.js')
  const { handleSessionsApi } = await import('../api/sessions.js')
  const { sessionId, workDir, record } = await fixture()
  async function get(resource: string) {
    const url = new URL('http://localhost/api/sessions/' + sessionId + '/' + resource)
    const response = await handleSessionsApi(new Request(url), url, url.pathname.split('/').filter(Boolean))
    expect(response.status).toBe(200)
    return response.json()
  }
  const a = join(workDir, 'a.txt')
  await writeFile(a, 'start\n')
  const id = crypto.randomUUID()
  const first = await startRuntimeFileHistory(sessionId, workDir, id)
  await first.beforeTool(edit.input)
  await writeFile(a, 'transient\n')
  await writeFile(a, 'start\n')
  const one = await first.finish()
  expect(one).toBeDefined()
  const nextId = crypto.randomUUID()
  const second = await startRuntimeFileHistory(sessionId, workDir, nextId)
  await writeFile(a, 'captured\n')
  await writeFile(join(workDir, 'shot.png'), Buffer.from([137, 80, 78, 71, 0, 255]))
  const two = await second.finish()
  expect(two).toBeDefined()
  await record(
    { id, calls: [edit], snapshot: one },
    { id: nextId, calls: [{ name: 'Bash', input: { command: 'generate' } }], snapshot: two },
  )
  await writeFile(a, 'live\n')
  for (const frozen of ['true', 'false']) {
    expect(await get('turn-checkpoints?frozen=' + frozen)).toMatchObject({
      checkpoints: [
        { restoreAvailable: false, code: { available: true, filesChanged: [], insertions: 0, deletions: 0 } },
        { restoreAvailable: false, code: { available: true, filesChanged: [a], insertions: 1, deletions: 1 } },
      ],
    })
  }
  const diff = 'turn-checkpoints/diff?path=a.txt&targetUserMessageId='
  expect(await get(diff + id)).toMatchObject({ state: 'missing' })
  expect(await get(diff + nextId)).toMatchObject({ state: 'ok', diff: expect.stringContaining('+captured') })
  expect(await get('workspace/status')).toMatchObject({
    isGitRepo: false, changedFiles: [{ path: 'a.txt', status: 'modified', additions: 1, deletions: 1 }],
  })
  expect(await get('workspace/diff?path=a.txt')).toMatchObject({ state: 'ok', diff: expect.stringContaining('+live') })
})
