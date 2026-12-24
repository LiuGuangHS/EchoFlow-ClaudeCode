import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, link, mkdir, mkdtemp, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { deflateSync } from 'node:zlib'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { getDefaultEchoFlowConfigDir, getEchoFlowInternalDir } from '../../utils/echoFlowConfigRoot.js'
import type { FileHistorySnapshot } from '../../utils/fileHistory.js'

let sandbox: string
let configDir: string
let startRuntimeFileHistory: typeof import('./runtimeFileHistory.js').startRuntimeFileHistory
let parseGitPorcelainZ: typeof import('./runtimeFileHistory.js').parseGitPorcelainZ
let readBackupFileSafely: typeof import('../../utils/fileHistory.js').readBackupFileSafely
const previous = { ...process.env }

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'runtime-file-history-'))
  const env = createSandboxedTestEnvironment(sandbox, {
    CLAUDE_CONFIG_DIR: join(sandbox, 'isolated data [1]'),
    DISABLE_TELEMETRY: '1', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'true',
  })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
  configDir = env.CLAUDE_CONFIG_DIR!
  const history = await import('./runtimeFileHistory.js')
  startRuntimeFileHistory = history.startRuntimeFileHistory
  parseGitPorcelainZ = history.parseGitPorcelainZ
  readBackupFileSafely = (await import('../../utils/fileHistory.js')).readBackupFileSafely
})

afterAll(async () => {
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, previous)
  await rm(sandbox, { recursive: true, force: true })
})

async function workspace() {
  const id = crypto.randomUUID()
  const root = join(sandbox, id)
  await mkdir(root)
  return {
    root, id, history: join(configDir, 'file-history', id),
    begin: (messageId: string = crypto.randomUUID()) => startRuntimeFileHistory(id, root, messageId),
  }
}

async function pairs(sessionId: string, snapshot?: FileHistorySnapshot) {
  if (!snapshot) throw new Error('Missing snapshot')
  expect(snapshot.schemaVersion).toBe(2)
  expect(Object.keys(snapshot.trackedFileBackups)).toEqual(Object.keys(snapshot.completedFileBackups!))
  const result: Record<string, (string | null)[]> = Object.create(null)
  for (const [name, backup] of Object.entries(snapshot.trackedFileBackups)) {
    result[name] = []
    for (const { backupFileName } of [backup, snapshot.completedFileBackups![name]!]) {
      const content = backupFileName === null ? null :
        (await readBackupFileSafely(backupFileName, sessionId)).content.toString('utf8')
      result[name]!.push(content)
    }
  }
  return result
}

// A tree is a valid tree-ish for status, diff and cat-file. Use only fixture
// blobs and trees, with a detached HEAD and disposable index, no commits.
async function gitFixture(root: string) {
  const git = join(root, '.git')
  await mkdir(join(git, 'refs'), { recursive: true })
  await mkdir(join(git, 'objects'))
  await writeFile(join(git, 'HEAD'), 'ref: refs/heads/unborn\n')
  async function object(kind: string, bytes: Buffer) {
    const data = Buffer.concat([Buffer.from(kind + ' ' + bytes.length + '\0'), bytes])
    const oid = createHash('sha1').update(data).digest('hex')
    const dir = join(git, 'objects', oid.slice(0, 2))
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, oid.slice(2)), deflateSync(data))
    return oid
  }
  return async (files: Record<string, string | Buffer>, links: string[] = []) => {
    const entries: Buffer[] = []
    for (const name of Object.keys(files).sort()) {
      const mode = links.includes(name) ? '120000' : '100644'
      const oid = await object('blob', Buffer.from(files[name]!))
      entries.push(Buffer.from(mode + ' ' + name + '\0'), Buffer.from(oid, 'hex'))
    }
    const tree = await object('tree', Buffer.concat(entries))
    await writeFile(join(git, 'HEAD'), tree + '\n')
    execFileSync('git', ['read-tree', tree], { cwd: root, stdio: 'pipe' })
  }
}

test('porcelain preserves XY, whitespace, rename and copy endpoints and discards torn records', () => {
  const status = Buffer.from(' M src/x\0R  new\0old\0 C dest\0origin\0??  spaced\nname\0A  torn')
  expect([...parseGitPorcelainZ(status)]).toEqual([
    ['src/x', ' M'], ['new', 'R '], ['old', 'R '], ['dest', ' C'], ['origin', ' C'], [' spaced\nname', '??'],
  ])
})

test('selecting HOME excludes custom and default product state, including the active transcript and future backup tree', async () => {
  const id = crypto.randomUUID()
  const project = join(configDir, 'projects', 'active')
  const transcript = join(project, id + '.jsonl')
  const internal = getEchoFlowInternalDir()
  const defaultRoot = getDefaultEchoFlowConfigDir()
  const sibling = configDir + '-source'
  for (const path of [project, internal, defaultRoot, sibling]) await mkdir(path, { recursive: true })
  await writeFile(transcript, '{"type":"user"}\n')
  const turn = await startRuntimeFileHistory(id, sandbox, crypto.randomUUID())
  await turn.beforeTool({ locations: [{ path: transcript }, { uri: pathToFileURL(join(internal, 'runtime.json')).href }] })
  await appendFile(transcript, '{"type":"assistant"}\n')
  await writeFile(join(internal, 'runtime.json'), 'internal')
  await writeFile(join(defaultRoot, 'default.json'), 'default')
  await mkdir(join(configDir, 'file-history', 'other'), { recursive: true })
  await writeFile(join(configDir, 'file-history', 'other', 'copy'), 'other turn')
  await writeFile(join(sibling, 'source.ts'), 'source\n')
  expect(await pairs(id, await turn.finish())).toEqual({ 'isolated data [1]-source/source.ts': [null, 'source\n'] })
})

test('a storage root, descendant or alias as the workspace cannot snapshot itself', async () => {
  const alias = join(sandbox, 'state-alias')
  await mkdir(configDir, { recursive: true })
  await symlink(configDir, alias, 'dir')
  for (const root of [configDir, getEchoFlowInternalDir(), join(configDir, 'file-history'),
    join(configDir, 'projects', 'nested'), getDefaultEchoFlowConfigDir(), alias]) {
    await mkdir(root, { recursive: true })
    const id = crypto.randomUUID()
    const turn = await startRuntimeFileHistory(id, root, crypto.randomUUID())
    await turn.beforeTool({ path: 'updated.jsonl' })
    await appendFile(join(root, 'updated.jsonl'), 'changed\n')
    expect(await turn.finish()).toBeUndefined()
  }
})

test('a Git ancestor prunes the physical storage tree behind a launch alias, even for explicit tool paths', async () => {
  const { root, id, begin } = await workspace()
  await gitFixture(root)
  const alias = join(sandbox, 'git-alias')
  await symlink(root, alias, 'dir')
  const state = join(root, 'config [isolated]')
  await mkdir(state)
  const file = join(state, 'active.jsonl')
  await writeFile(file, 'start\n')
  process.env.CLAUDE_CONFIG_DIR = join(alias, 'config [isolated]')
  try {
    const turn = await begin()
    await turn.beforeTool({ rawInput: { TargetFile: file } })
    await appendFile(file, 'continued\n')
    await writeFile(join(state, 'new'), 'internal')
    await writeFile(join(root, 'project'), 'ordinary\n')
    expect(await pairs(id, await turn.finish())).toEqual({ project: [null, 'ordinary\n'] })
  } finally {
    process.env.CLAUDE_CONFIG_DIR = configDir
  }
})

test('three Git turns retain pre-dirty edits, shell changes, changes across HEADs and no-op boundaries', async () => {
  const { root, id, begin } = await workspace()
  const setTree = await gitFixture(root)
  const tracked = { a: 'original\n', b: 'old\n', delete: 'gone\n', clean: 'same\n' }
  await setTree(tracked)
  for (const [name, data] of Object.entries(tracked)) await writeFile(join(root, name), data)
  await writeFile(join(root, 'b'), 'pre-dirty\n')
  const first = await begin()
  await writeFile(join(root, 'a'), 'edited\n')
  await writeFile(join(root, 'b'), 'edited again\n')
  await unlink(join(root, 'delete'))
  await writeFile(join(root, 'generated'), 'from command\n')
  const one = await first.finish()

  const second = await begin()
  await writeFile(join(root, 'clean'), 'new HEAD\n')
  await writeFile(join(root, 'created'), 'checked in\n')
  await setTree({ a: 'edited\n', b: 'edited again\n', generated: 'from command\n', clean: 'new HEAD\n', created: 'checked in\n' })
  const two = await second.finish()
  const third = await begin()
  expect(await third.finish()).toBeUndefined()
  expect(await pairs(id, one)).toEqual({
    a: ['original\n', 'edited\n'], b: ['pre-dirty\n', 'edited again\n'],
    delete: ['gone\n', null], generated: [null, 'from command\n'],
  })
  expect(await pairs(id, two)).toEqual({ clean: ['same\n', 'new HEAD\n'], created: [null, 'checked in\n'] })
})

test('Git retains physical LF, CRLF and literal -text boundaries and skips large and symbolic HEAD entries', async () => {
  const { root, id, begin } = await workspace()
  const setTree = await gitFixture(root)
  const lf = 'one\ntwo\nthree\n'
  const crlf = lf.replaceAll('\n', '\r\n')
  const huge = Buffer.alloc(4 * 1024 * 1024 + 1, 65)
  const attributes = 'literal -text\n'
  await setTree({ '.gitattributes': attributes, lf, crlf: lf, literal: crlf, alias: 'lf', huge }, ['alias'])
  await writeFile(join(root, '.gitattributes'), attributes)
  await writeFile(join(root, 'lf'), lf)
  await writeFile(join(root, 'crlf'), crlf)
  await writeFile(join(root, 'literal'), crlf)
  await symlink('lf', join(root, 'alias'))
  await writeFile(join(root, 'huge'), huge)
  const turn = await begin()
  await writeFile(join(root, 'lf'), lf.replace('two', 'new'))
  await writeFile(join(root, 'crlf'), crlf.replace('two', 'new'))
  await writeFile(join(root, 'literal'), lf)
  await unlink(join(root, 'alias'))
  await writeFile(join(root, 'alias'), 'regular\n')
  await unlink(join(root, 'huge'))
  expect(await pairs(id, await turn.finish())).toEqual({
    lf: [lf, lf.replace('two', 'new')], crlf: [crlf, crlf.replace('two', 'new')], literal: [crlf, lf],
  })
})

test('ignored files use the first pending bytes across aliases before and after the first tree', async () => {
  const { root, id, begin } = await workspace()
  const setTree = await gitFixture(root)
  const file = join(root, 'scratch file.log')
  await writeFile(join(root, '.gitignore'), '*.log\n')
  await writeFile(file, 'before\n')
  const first = await begin()
  await first.beforeTool({ rawInput: { TargetFile: pathToFileURL(file).href } })
  await writeFile(file, 'middle\n')
  await first.beforeTool({ filePath: file })
  await writeFile(file, 'after\n')
  await writeFile(join(root, 'other.log'), 'ignored\n')
  await setTree({ '.gitignore': '*.log\n' })
  expect(await pairs(id, await first.finish())).toEqual({ 'scratch file.log': ['before\n', 'after\n'] })
  const second = await begin()
  await second.beforeTool({ locations: [{ path: file }], edits: [{ AbsolutePath: join(root, 'new.log') }] })
  await unlink(file)
  await writeFile(join(root, 'new.log'), '')
  expect(await pairs(id, await second.finish())).toEqual({ 'scratch file.log': ['after\n', null], 'new.log': [null, ''] })
})

test('ACP diff blocks supply pending paths, while read calls do not create no-op backups', async () => {
  const { root, id, begin } = await workspace()
  await gitFixture(root)
  await writeFile(join(root, '.gitignore'), '*.log\n')
  await writeFile(join(root, 'input.log'), 'context\n')
  await writeFile(join(root, 'output.log'), 'original\n')
  const turn = await begin()
  await turn.beforeTool({ kind: 'read', rawInput: { Path: 'input.log' } })
  await turn.beforeTool({
    kind: 'edit', content: [{ type: 'diff', path: 'output.log', oldText: 'untrusted', newText: 'preview' }],
  })
  await writeFile(join(root, 'output.log'), 'written\n')
  expect(await pairs(id, await turn.finish())).toEqual({ 'output.log': ['original\n', 'written\n'] })
})

test('nested Git paths stay scoped despite more than 500 unrelated files', async () => {
  const { root, id } = await workspace()
  await gitFixture(root)
  const workDir = join(root, 'nested')
  await mkdir(workDir)
  await Promise.all(Array.from({ length: 510 }, (_, i) => writeFile(join(root, 'sibling-' + i), 'other')))
  await writeFile(join(workDir, 'local'), 'start')
  const turn = await startRuntimeFileHistory(id, workDir, crypto.randomUUID())
  await writeFile(join(workDir, 'local'), 'end')
  await writeFile(join(root, 'unrelated'), 'outside')
  expect(await pairs(id, await turn.finish())).toEqual({ local: ['start', 'end'] })
})

test('non-Git command output, empty files and deleted paths remain independent across rapid transitions', async () => {
  const { root, id, begin } = await workspace()
  await writeFile(join(root, 'original'), 'one\n')
  const first = await begin()
  await writeFile(join(root, 'original'), 'two\n')
  await mkdir(join(root, 'new'))
  await writeFile(join(root, 'new', 'empty'), '')
  const [one, again, second] = await Promise.all([first.finish(), first.finish(), begin()])
  expect(one).toBe(again)
  const thirdId = crypto.randomUUID()
  const [empty, third] = await Promise.all([second.finish(), begin(thirdId)])
  expect(empty).toBeUndefined()
  await writeFile(join(root, 'original'), 'three\n')
  await unlink(join(root, 'new', 'empty'))
  const three = await third.finish()
  expect(three?.messageId).toBe(thirdId)
  expect(await pairs(id, one)).toEqual({ original: ['one\n', 'two\n'], 'new/empty': [null, ''] })
  expect(await pairs(id, three)).toEqual({ original: ['two\n', 'three\n'], 'new/empty': ['', null] })
})

test('truncated subdirectories cannot turn previously unseen files into additions', async () => {
  const { root, id, begin } = await workspace()
  const bulk = join(root, 'bulk')
  await mkdir(bulk)
  const filler = Array.from({ length: 2000 }, (_, index) => join(bulk, 'dir-' + index))
  await Promise.all(filler.map(path => mkdir(path)))
  await mkdir(join(bulk, 'unscanned'))
  await writeFile(join(bulk, 'unscanned', 'old'), 'old\n')
  const turn = await begin()
  await writeFile(join(root, 'known'), 'new\n')
  await Promise.all(filler.map(path => rm(path, { recursive: true })))
  expect(await pairs(id, await turn.finish())).toEqual({ known: [null, 'new\n'] })
})

test('a symlink, hard link, binary, invalid text or excessive file never poisons the valid pair', async () => {
  const { root, id, begin } = await workspace()
  const outside = join(sandbox, 'outside-' + id)
  await mkdir(outside)
  await writeFile(join(outside, 'target'), 'private')
  await symlink(outside, join(root, 'dir'), 'dir')
  await link(join(outside, 'target'), join(root, 'hard'))
  await writeFile(join(root, 'mid'), 'safe')
  await writeFile(join(root, 'binary'), 'was text')
  const turn = await begin()
  const cyclic: Record<string, unknown> = { path: '../outside-' + id + '/target' }
  cyclic.input = cyclic
  await turn.beforeTool(cyclic)
  await turn.beforeTool({ input: { path: 'dir/target' }, edits: [{ file_path: 'hard' }, { target_file: 'mid' }] })
  await unlink(join(root, 'mid'))
  await symlink(join(outside, 'target'), join(root, 'mid'))
  await writeFile(join(outside, 'target'), 'still private')
  await writeFile(join(root, 'binary'), Buffer.from([0]))
  await writeFile(join(root, 'invalid'), Buffer.from([255]))
  await writeFile(join(root, 'large'), Buffer.alloc(4 * 1024 * 1024 + 1, 97))
  await writeFile(join(root, '__proto__'), 'text\n')
  expect(await pairs(id, await turn.finish())).toEqual({ ['__proto__']: [null, 'text\n'] })
})

test('explicit no-op pairs survive reverts, and failed persistence only removes this turn’s own copies', async () => {
  const { root, id, begin, history } = await workspace()
  await writeFile(join(root, 'a'), 'original')
  const turn = await begin()
  await turn.beforeTool({ file_path: 'a' })
  await writeFile(join(root, 'a'), 'transient')
  await turn.beforeTool({ path: 'a' })
  await writeFile(join(root, 'a'), 'original')
  await writeFile(join(root, 'b'), 'keep')
  const done = await turn.finish()
  expect(await pairs(id, done)).toEqual({ a: ['original', 'original'], b: [null, 'keep'] })
  const replaced = done!.trackedFileBackups.a!.backupFileName!
  await rename(join(history, replaced), join(history, 'moved'))
  await writeFile(join(history, replaced), 'other owner')
  await writeFile(join(history, 'prior'), 'prior')
  await Promise.all([turn.dispose(), turn.dispose()])
  expect((await readdir(history)).sort()).toEqual(['moved', 'prior', replaced].sort())
  expect(await turn.finish()).toBeUndefined()
})

test('cancellation and unsafe backup destinations produce no persistable partial snapshots', async () => {
  const { root, begin, history } = await workspace()
  const cancelled = await begin()
  await writeFile(join(root, 'a'), 'first')
  const finishing = cancelled.finish()
  await cancelled.dispose()
  expect(await finishing).toBeUndefined()
  const other = await workspace()
  await mkdir(join(configDir, 'file-history'), { recursive: true })
  await symlink(other.root, history, 'dir')
  const turn = await begin()
  await writeFile(join(root, 'a'), 'second')
  expect(await turn.finish()).toBeUndefined()
  expect(await readdir(other.root)).toEqual([])
})

test('replacing a workspace or exceeding the changed-file budget fails closed', async () => {
  const { root, begin } = await workspace()
  await writeFile(join(root, 'a'), 'one')
  const turn = await begin()
  await rename(root, root + '-previous')
  await mkdir(root)
  await writeFile(join(root, 'a'), 'replacement')
  expect(await turn.finish()).toBeUndefined()
  const over = await begin()
  await Promise.all(Array.from({ length: 501 }, (_, i) => writeFile(join(root, 'new-' + i), 'new')))
  expect(await over.finish()).toBeUndefined()
})

test('later pending input keeps the start of an earlier command edit in the same Git turn', async () => {
  const { root, id, begin } = await workspace()
  const setTree = await gitFixture(root)
  await setTree({ a: 'before\n' })
  await writeFile(join(root, 'a'), 'before\n')
  const turn = await begin()
  await writeFile(join(root, 'a'), 'from the shell\n')
  await turn.beforeTool({ file_path: 'a' })
  await writeFile(join(root, 'a'), 'from Edit\n')
  expect(await pairs(id, await turn.finish())).toEqual({ a: ['before\n', 'from Edit\n'] })
})

test('pending paths cannot retroactively authorize a replaced symlink or a non-file URI', async () => {
  const { root, begin } = await workspace()
  await symlink('gone', join(root, 'link'))
  const turn = await begin()
  await unlink(join(root, 'link'))
  await turn.beforeTool({ filePath: 'link', locations: [{ uri: 'https://invalid.example/name' }] })
  await writeFile(join(root, 'link'), 'replaced\n')
  expect(await turn.finish()).toBeUndefined()
})

test('the total byte budget cannot publish a prefix of a change set', async () => {
  const { root, begin, history } = await workspace()
  const turn = await begin()
  const data = Buffer.alloc(4 * 1024 * 1024, 97)
  for (let i = 0; i < 9; i++) await writeFile(join(root, String(i)), data)
  expect(await turn.finish()).toBeUndefined()
  expect(await readdir(history).catch(() => [])).toEqual([])
})

test('a failed second copy rolls back the first without disturbing another turn', async () => {
  const { RuntimeBackups } = await import('./runtimeFileHistoryFiles.js')
  const { root, begin, history } = await workspace()
  await writeFile(join(root, 'a'), 'original\n')
  const turn = await begin()
  await writeFile(join(root, 'a'), 'changed\n')
  await mkdir(history, { recursive: true })
  await writeFile(join(history, 'prior'), 'owned')
  const write = RuntimeBackups.prototype.write
  const spy = spyOn(RuntimeBackups.prototype, 'write').mockImplementation(async function (this: InstanceType<typeof RuntimeBackups>, ...args) {
    if (args[1] === 2) throw new Error('fixture disk full')
    return write.apply(this, args)
  })
  try {
    expect(await turn.finish()).toBeUndefined()
    expect(spy).toHaveBeenCalledTimes(2)
    expect(await readdir(history)).toEqual(['prior'])
  } finally {
    spy.mockRestore()
  }
})
