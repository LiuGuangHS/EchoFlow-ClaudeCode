import { afterEach, beforeEach, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { isLocalAccessAuthorized, LOCAL_ACCESS_TOKEN_ENV } from '../localAccessAuth.js'
import { sessionService } from '../services/sessionService.js'
import { handleSessionsApi } from './sessions.js'
import { handlePromptHistory } from './promptHistory.js'

let directory: string
let project: string
let other: string
let history: string
let sessionId: string
let previous: Record<string, string | undefined>

beforeEach(async () => {
  directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ef-prompt-history-')))
  previous = Object.fromEntries(['HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_SKIP_PROMPT_HISTORY', LOCAL_ACCESS_TOKEN_ENV].map(key => [key, process.env[key]]))
  process.env.HOME = path.join(directory, 'home')
  process.env.CLAUDE_CONFIG_DIR = path.join(directory, 'config')
  delete process.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY
  project = path.join(directory, '中文 work')
  other = path.join(directory, '中文 work-2')
  history = path.join(process.env.CLAUDE_CONFIG_DIR, 'history.jsonl')
  for (const folder of [process.env.HOME, process.env.CLAUDE_CONFIG_DIR, project, other]) await fs.mkdir(folder)
  sessionId = (await sessionService.createSession(project)).sessionId
})

afterEach(async () => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await fs.rm(directory, { recursive: true, force: true })
})

function route(method: string, query = '', value?: unknown, remoteBrowser = false) {
  const url = new URL('http://localhost/api/sessions/prompt-history' + query)
  const request = new Request(url, { method, body: value === undefined ? undefined : JSON.stringify(value) })
  return handlePromptHistory(request, url, { remoteBrowser })
}

test('appends in CLI format, preserves malformed records and reads only project display text, current session first', async () => {
  const query = '?' + new URLSearchParams({ sessionId, project, limit: '2' })
  expect(await (await route('GET', query)).json()).toEqual({ entries: [] })
  const original = 'malformed without newline'
  await fs.writeFile(history, original)
  const saved = await route('POST', '', { project, sessionId, display: '  local draft 😃  ' })
  expect(saved.status).toBe(200)
  expect(await saved.json()).toEqual({ ok: true })
  const raw = await fs.readFile(history, 'utf8')
  expect(raw.startsWith(original + '\n')).toBe(true)
  expect(JSON.parse(raw.split('\n')[1]!)).toMatchObject({ sessionId, project, display: '  local draft 😃  ', pastedContents: {} })
  await fs.appendFile(history, [
    { project, display: 'Review [Pasted text #1]', timestamp: 10, pastedContents: { 1: { id: 1, type: 'text', content: 'line 1\nline 2' } } },
    { project: other, sessionId, display: 'unrelated', timestamp: 11 },
    { project, display: 'invalid timestamp', timestamp: '12' },
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  const read = await route('GET', query)
  expect(read.headers.get('cache-control')).toBe('no-store')
  expect(await read.json()).toEqual({ entries: [
    { sessionId, display: '  local draft 😃  ', timestamp: expect.any(Number) },
    { display: 'Review line 1\nline 2', timestamp: 10 },
  ] })
  const remote = await route('GET', query, undefined, true)
  expect((await remote.json() as { entries: unknown[] }).entries).toHaveLength(1)
  const byProject = await route('GET', '?project=' + encodeURIComponent(project))
  expect((await byProject.json() as { entries: unknown[] }).entries).toHaveLength(2)
})

test('rejects mismatched projects, invalid writes, unbound remote requests and bad limits', async () => {
  for (const query of ['?limit=abc', '?limit=0', '?limit=1&limit=2', '?path=/tmp', '?sessionId=../other', '?project=relative']) {
    expect((await route('GET', query)).status).toBe(400)
  }
  for (const body of [null, { sessionId, display: ' ' }, { display: 42, sessionId }, { sessionId, display: 'a', timestamp: 50 }]) {
    expect((await route('POST', '', body)).status).toBe(400)
  }
  expect((await route('POST', '', { sessionId, display: 'a', project: other })).status).toBe(403)
  expect((await route('GET', '?' + new URLSearchParams({ sessionId, projectRoot: other }))).status).toBe(403)
  expect((await route('GET', '?project=' + encodeURIComponent(other), undefined, true)).status).toBe(403)
  expect((await route('POST', '', { sessionId: crypto.randomUUID(), display: 'missing' })).status).toBe(404)
  expect((await route('POST', '', { sessionId, display: '🍋'.repeat(20000) })).status).toBe(413)
  expect((await route('POST', '', { sessionId, display: '\x01'.repeat(65536) })).status).toBe(413)
  expect((await route('POST', '', { sessionId, display: 'x'.repeat(1024 * 1024) })).status).toBe(413)
  expect((await route('GET', '?sessionId=side-other')).status).toBe(403)
  expect((await route('DELETE')).status).toBe(405)
  expect(await fs.readdir(path.dirname(history))).not.toContain('history.jsonl')
})

test('routes through the session collection and stops before writing on device revocation', async () => {
  const url = new URL('http://localhost/api/sessions/prompt-history')
  const post = () => new Request(url, { method: 'POST', body: JSON.stringify({ sessionId, display: 'remember' }) })
  const segments = ['api', 'sessions', 'prompt-history']
  const revoked = await handleSessionsApi(post(), url, segments, { remoteBrowser: true, deviceSignal: AbortSignal.abort() })
  expect(revoked.status).toBe(499)
  expect(await fs.readdir(path.dirname(history))).not.toContain('history.jsonl')
  expect((await handleSessionsApi(post(), url, segments)).status).toBe(200)
  url.searchParams.set('sessionId', sessionId)
  url.searchParams.set('sessionOnly', 'true')
  const result = await handleSessionsApi(new Request(url), url, segments)
  expect(await result.json()).toMatchObject({ entries: [{ display: 'remember', sessionId }] })
})

test('the authenticated loopback router appends and reads the same session without leaking another worktree', async () => {
  const { handleApiRequest } = await import('../router.js')
  const token = 'fixture-history-only'
  process.env[LOCAL_ACCESS_TOKEN_ENV] = token
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request) {
      if (!isLocalAccessAuthorized(request)) return new Response(null, { status: 401 })
      return handleApiRequest(request, new URL(request.url))
    },
  })
  try {
    const url = new URL('http://127.0.0.1:' + server.port + '/api/sessions/prompt-history')
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
    const body = JSON.stringify({ sessionId, display: 'loopback' })
    expect((await fetch(url, { method: 'POST', body })).status).toBe(401)
    expect((await fetch(url, { method: 'POST', headers, body })).status).toBe(200)
    const otherId = (await sessionService.createSession(other)).sessionId
    url.searchParams.set('sessionId', otherId)
    expect(await (await fetch(url, { headers })).json()).toEqual({ entries: [] })
    url.searchParams.set('sessionId', sessionId)
    expect((await fetch(url)).status).toBe(401)
    const result = await fetch(url, { headers })
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(await result.json()).toEqual({ entries: [{ sessionId, display: 'loopback', timestamp: expect.any(Number) }] })
    expect((await fetch(url.origin + url.pathname + '/other', { headers })).status).toBe(404)
  } finally {
    server.stop(true)
  }
})

test('serializes parallel appends and respects the history opt-out', async () => {
  process.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY = '1'
  expect((await route('POST', '', { display: 'skip', sessionId })).status).toBe(200)
  expect(await fs.readdir(path.dirname(history))).not.toContain('history.jsonl')
  delete process.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY
  const rows = Array.from({ length: 10 }, (_, i) => ({ sessionId, display: 'hello ' + i }))
  const saved = await Promise.all(rows.map(row => route('POST', '', row)))
  expect(saved.every(response => response.ok)).toBe(true)
  const lines = (await fs.readFile(history, 'utf8')).trim().split('\n')
  expect(lines.map(line => JSON.parse(line).display).sort()).toEqual(rows.map(row => row.display))
  expect(await fs.readdir(path.dirname(history))).not.toContain('history.jsonl.lock')
})

test.skipIf(process.platform === 'win32')('does not follow a symlink or hardlink for reads or appends', async () => {
  const original = path.join(directory, 'fixture.jsonl')
  await fs.writeFile(original, JSON.stringify({ project, display: 'private', timestamp: 1 }))
  const bytes = await fs.readFile(original)
  for (const link of [fs.symlink, fs.link]) {
    await link(original, history)
    expect((await route('GET', '?sessionId=' + sessionId)).status).toBe(403)
    expect((await route('POST', '', { sessionId, display: 'do not write' })).status).toBe(403)
    expect(await fs.readFile(original)).toEqual(bytes)
    await fs.unlink(history)
  }
})
