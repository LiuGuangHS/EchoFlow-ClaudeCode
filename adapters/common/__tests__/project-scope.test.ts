import { afterEach, beforeEach, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AdapterHttpClient } from '../http-client.js'
import { SessionSelectionController } from '../session-selection.js'
import { SessionStore } from '../session-store.js'

const originalFetch = globalThis.fetch
let root: string
let allowed: string
let outside: string
let client: AdapterHttpClient
let projects: Array<{ projectName: string; realPath: string }>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'project-scope-'))
  allowed = join(root, 'visible')
  outside = join(root, 'private-folder')
  mkdirSync(allowed)
  mkdirSync(outside)
  symlinkSync(outside, join(allowed, 'alias'), 'junction')
  projects = [{ projectName: 'public', realPath: allowed }, { projectName: 'private-name', realPath: outside }]
  client = new AdapterHttpClient('ws://scope.invalid', { allowedProjectRoots: [allowed] })
  globalThis.fetch = (async input => {
    if (String(input).endsWith('/recent-projects')) return Response.json({ projects })
    throw Error('Unexpected request')
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  rmSync(root, { recursive: true, force: true })
})

function history() {
  const notices: string[] = []
  const controller = new SessionSelectionController({
    httpClient: client,
    sessionStore: new SessionStore(join(root, 'sessions.json')),
    bridge: { resetSession() {}, connectSession: () => true, onServerMessage() {}, waitForOpen: async () => true },
    sendNotice: async (_, message) => { notices.push(message) },
    clearTransientState() {}, clearProjectSelection() {}, onServerMessage() {},
  })
  return async (input: string) => {
    expect(await controller.handleInput('room', input)).toBe(true)
    return notices.at(-1)!
  }
}

it.each(['/sessions', '/sessions projects', '/resume'])('%s explains mixed scope without exposing filtered projects', async command => {
  const send = history()
  const text = await send(command)
  expect(text).toContain('1. public')
  expect(text).toContain('当前 IM 访问范围')
  expect(text).toContain('EchoFlow')
  expect(text).not.toContain('private')
  expect(await send('2')).toContain('编号无效')
})

it('distinguishes absent history, inaccessible history, explicit outside paths and missing names', async () => {
  const send = history()
  projects.shift()
  expect(await send('/sessions')).toContain('全部')
  for (const path of [outside, join(allowed, 'alias')]) {
    const text = await send('/sessions ' + path)
    expect(text).toContain('当前 IM 访问范围')
    expect(text).not.toContain(path)
  }
  projects = []
  expect(await send('/sessions')).toContain('没有可访问的历史项目')
  expect(await send('/sessions missing')).toContain('未找到项目')
})

it('keeps scope metadata out of project payloads and rejects numeric fallthrough', async () => {
  projects[0]!.projectName = 'public-12'
  expect(await client.matchProject('2')).toEqual({})
  expect(await client.matchProject('')).toEqual({})
  expect(await client.matchProject(join(allowed, 'alias'))).toEqual({})
})
