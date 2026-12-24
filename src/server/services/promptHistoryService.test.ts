import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { HISTORY_PAGE_BYTES, HISTORY_RECORD_BYTES } from './boundedSessionHistory.js'
import { appendPromptHistory, listPromptHistory, MAX_PROMPT_BYTES } from './promptHistoryService.js'

let root: string
let file: string
let project: string
let previous: Record<string, string | undefined>
const sessionId = 'current'
const signal = new AbortController().signal

beforeEach(async () => {
  previous = Object.fromEntries(['HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_SKIP_PROMPT_HISTORY'].map(key => [key, process.env[key]]))
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'ef-history-scan-'))
  process.env.HOME = root
  process.env.CLAUDE_CONFIG_DIR = root
  delete process.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY
  project = path.join(root, 'project')
  file = path.join(root, 'history.jsonl')
})

afterEach(async () => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await fs.rm(root, { recursive: true, force: true })
})

function record(display: string, fields: Record<string, unknown> = {}) {
  return JSON.stringify({ display, project, sessionId, timestamp: 10, ...fields })
}

test('reads only the selected worktree and its supplied root, newest-first within the session', async () => {
  const work = path.join(project, 'tree')
  await fs.writeFile(file, [
    record('main', { sessionId: 'main' }),
    record('first', { project: work }),
    record('next', { project: work }),
    record('sibling', { project: work + '-other' }),
    record('side', { project: work, sessionId: 'side-child' }),
    record('other', { project: work, sessionId: 'other' }),
  ].join('\n'))
  const scope = { project: work + path.sep, projectRoot: project, sessionId }
  expect((await listPromptHistory(scope, 10, signal)).map(row => row.display)).toEqual(['next', 'first', 'other', 'main'])
  expect((await listPromptHistory({ ...scope, sessionOnly: true }, 1, signal)).map(row => row.display)).toEqual(['next'])
  expect((await listPromptHistory({ project }, 1, signal))[0]?.display).toBe('main')
})

test('skips oversized or corrupt lines without losing a split UTF-8 code point or starving other prompts', async () => {
  const full = '🧭'.repeat(MAX_PROMPT_BYTES / 4)
  const pastedContents = { 1: { type: 'text', content: full } }
  const bad = Buffer.from(record('bad-byte'))
  bad[bad.indexOf('bad-byte')] = 0xff
  await fs.writeFile(file, Buffer.concat([
    Buffer.from([record('early'), 'x'.repeat(HISTORY_RECORD_BYTES + 1), record(full),
      record('[Pasted text #1][Pasted text #1]', { pastedContents }),
      record('\x01'.repeat(MAX_PROMPT_BYTES)), '',
    ].join('\n')),
    bad,
    Buffer.from('\n' + record('latest')),
  ]))
  const entries = await listPromptHistory({ project, sessionId }, 100, signal)
  expect(entries.map(row => row.display === full ? 'full' : row.display)).toEqual(['latest', 'full', 'early'])
  await fs.writeFile(file, Array.from({ length: 12 }, () => record(full)).join('\n'))
  const page = await listPromptHistory({ project }, 100, signal)
  expect(page).toHaveLength(3)
  expect(Buffer.byteLength(JSON.stringify({ entries: page }))).toBeLessThanOrEqual(HISTORY_PAGE_BYTES)
})

test('a cancelled read or queued write releases resources and leaves the next append usable', async () => {
  const scope = { project, sessionId }
  const cancelled = AbortSignal.abort()
  await expect(listPromptHistory(scope, 1, cancelled)).rejects.toMatchObject({ name: 'AbortError' })
  await expect(appendPromptHistory(scope, 'cancelled', cancelled)).rejects.toMatchObject({ name: 'AbortError' })
  await appendPromptHistory(scope, 'ok', signal)
  expect((await listPromptHistory(scope, 2, signal)).map(row => row.display)).toEqual(['ok'])
})

test('reconciles failed appends, keeps accepted bytes once and rolls back only its own partial suffix', async () => {
  const original = record('original')
  await fs.writeFile(file, original)
  const scope = { project, sessionId }
  const open = fs.open
  let partial = true
  const intercepted = spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    const handle = await open(...args)
    if (args[0] === file) {
      const save = handle.appendFile.bind(handle)
      handle.appendFile = async payload => {
        if (!Buffer.isBuffer(payload)) throw new Error('Expected byte payload')
        await save(partial ? payload.subarray(0, 12) : payload)
        throw new Error('write status uncertain')
      }
    }
    return handle
  })
  try {
    await expect(appendPromptHistory(scope, 'short', signal)).rejects.toThrow('write status uncertain')
    expect(await fs.readFile(file, 'utf8')).toBe(original)
    partial = false
    await appendPromptHistory(scope, 'accepted', signal)
  } finally {
    intercepted.mockRestore()
  }
  expect((await listPromptHistory(scope, 10, signal)).map(row => row.display)).toEqual(['accepted', 'original'])
})
