import { expect, test } from 'bun:test'
import { ApiClient, ApiError } from './client'
import { gitStatusRows, loadChatGit } from './chatGit'

const head = {
  state: 'ok' as const, branch: 'feature/a', repository: 'fixture/repo',
  revision: 'a'.repeat(64), headSha: 'b'.repeat(40),
}
const pr = {
  state: 'ok', number: 123, review: 'changes_requested', merge: 'conflicts',
  checks: { passed: 2, failed: 1, pending: 4, unknown: 1 },
}
const root = '/api/sessions/a%2Fb/workspace/git'

function desktop(...responses: (object | number)[]) {
  const paths: string[] = []
  const client = new ApiClient({ id: 'desk', name: 'Fixture', auth: 'lan', url: 'http://127.0.0.1:12345' }, 'fixture', {
    fetch: async (url, init) => {
      const received = new URL(url)
      paths.push(received.pathname + received.search)
      const value = responses.shift()
      expect(init.method).toBe('GET')
      expect(received.host).toBe('127.0.0.1:12345')
      const status = typeof value === 'number' ? value : 200
      return { status, ok: status === 200, url, redirected: false, text: async () => JSON.stringify(value) }
    },
  })
  return { paths, read: (details = true) => loadChatGit(client, 'a/b', details, new AbortController().signal) }
}

test('chat reads only the session head on sync and asks for PR/CI only on opening Git', async () => {
  const host = desktop({ ...head, pr }, head, { ...head, pr })
  expect(await host.read(false)).toEqual(head)
  expect(host.paths).toEqual([root])
  const details = await host.read()
  expect(host.paths).toEqual([root, root, root + '?pr=' + head.revision])
  expect(gitStatusRows(details)).toEqual([
    ['仓库', 'fixture/repo'], ['分支', 'feature/a'], ['提交', head.headSha],
    ['PR #123', '需要修改'], ['合并', '有冲突'], ['CI', '1 失败 · 4 进行中 · 2 通过 · 1 未知'],
  ])
})

test('checkout or different HEAD drops the stale pull request even if the server returns one', async () => {
  for (const patch of [{ revision: 'c'.repeat(64) }, { branch: 'new' }, { headSha: 'c'.repeat(40) }, { repository: 'other/repo' }]) {
    const status = await desktop(head, { ...head, ...patch, pr }).read()
    expect(status).toMatchObject({ ...patch, pr: { state: 'changed' } })
    expect(gitStatusRows(status).some(([label]) => label === 'CI')).toBe(false)
  }
})

test('unknown CI, malformed rows and unavailable GitHub remain distinct from passing or missing checks', async () => {
  for (const state of ['different_head', 'none', 'offline', 'unauthenticated', 'rate_limited', 'unavailable', 'error']) {
    const status = await desktop(head, { ...head, pr: { state } }).read()
    expect(status).toMatchObject({ pr: { state } })
    expect(gitStatusRows(status).at(-1)?.[0]).toBe('PR')
  }
  for (const bad of [{ checks: {} }, { review: '__proto__' }, { number: -1 }, { merge: 'bad' }]) {
    expect(await desktop(head, { ...head, pr: { ...pr, ...bad } }).read()).toMatchObject({ pr: { state: 'error' } })
  }
})

test('detached, unborn and invalid checkouts never issue a PR lookup', async () => {
  for (const data of [{ ...head, branch: null }, { ...head, headSha: null }, { ...head, repository: null },
    { ...head, revision: 'bad&pr=other' }, { state: 'not_git_repo' }, { state: 'missing_workdir' }]) {
    const host = desktop(data)
    await host.read()
    expect(host.paths).toEqual([root])
  }
})

test('only an unsupported endpoint falls back to legacy branch info, never lost authorization or cancellation', async () => {
  const old = desktop(404, { branch: 'old' })
  expect(await old.read()).toEqual({ state: 'legacy', branch: 'old' })
  expect(old.paths).toEqual([root, '/api/sessions/a%2Fb/git-info'])
  for (const status of [401, 403, 500]) {
    const denied = desktop(status)
    await expect(denied.read()).rejects.toBeInstanceOf(ApiError)
    expect(denied.paths).toEqual([root])
  }
  const abort = new AbortController()
  let calls = 0
  const client = {
    get: async <T>() => {
      calls++
      abort.abort()
      return head as T
    },
  }
  await loadChatGit(client, 's', true, abort.signal)
  expect(calls).toBe(1)
})
