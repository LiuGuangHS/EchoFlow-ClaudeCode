import { test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { phoneScreen } from '../test/phoneScreen'

test('the Git sheet distinguishes pending and active worktrees and removes old paths on owner change', () => {
  phoneScreen(`
    const { GitSheet } = require('./src/ui/chat/ChatDetails')
    const requests = []
    const client = { get: (path, {signal}) => new Promise(resolve => requests.push({ path, signal, resolve })) }
    const page = screen(GitSheet)
    const input = { client, sessionId: 'git-1', git: { state: 'ok', branch: 'main' }, onClose() {}, reload() {} }
    const data = { workDir: '/base', worktree: { enabled: true, path: null, plannedPath: '/tree', sourceWorkDir: '/base', branch: 'feature' } }
    page.render(input)
    assert.equal(requests[0].path, '/api/sessions/git-1/git-info')
    requests[0].resolve(data)
    await tick()
    const planned = JSON.stringify(page.render(input))
    assert.match(planned, /待创建/)
    assert.match(planned, /feature/)
    assert.match(planned, /\\/base/)
    const next = { ...input, client: { ...client } }
    assert.doesNotMatch(JSON.stringify(page.render(next)), /feature/)
    assert.ok(requests[0].signal.aborted)
    requests[1].resolve({ ...data, workDir: '/tree', worktree: { ...data.worktree, path: '/tree' } })
    await tick()
    assert.match(JSON.stringify(page.render(next)), /当前工作树/)
    page.dispose()
  `)
})

test('context detail uses matching successful trajectory requests when an older host only exposes a TTFT sum', () => {
  phoneScreen(`
    mock.module('./src/ui/palette', () => ({ type: {} }))
    const { useContextInspection, ContextSheet } = require('./src/ui/chat/ContextSheet')
    const requests = []
    const client = { async get(path) {
      requests.push(path)
      if (path.endsWith('/trajectory')) return {
        rows: [
          { kind: 'assistant', requestId: 'a', ttftMs: 0, toolOnly: true },
          { kind: 'assistant', requestId: 'b' }, { kind: 'assistant', requestId: 'b' },
          { kind: 'assistant', requestId: 'failed', isError: true, ttftMs: 700 },
          { kind: 'assistant', ttftMs: 4000 },
        ],
        requestMetrics: [{ requestId: 'b', ttftMs: 150 }, { requestId: 'other', ttftMs: 800 }],
      }
      return { usage: { totalOutputTokens: 10, totalTtftDuration: 4100 } }
    } }
    const page = screen(useContextInspection)
    const input = { client, sessionId: 'same', active: true, requestMetrics: true }
    page.render(input)
    await tick()
    page.render(input)
    await tick()
    const result = page.render(input)
    assert.deepEqual(result.stats.latency, { average: 75, count: 2, last: 150, recent: true })
    assert.equal(requests.filter(path => path.includes('trajectory')).length, 1)
    const sheet = ContextSheet({ ...result, visible: true, summary: { source: null } })
    assert.match(JSON.stringify(sheet), /75 ms/)
    assert.match(JSON.stringify(sheet), /150 ms/)
    assert.equal(page.render({ ...input, sessionId: 'other' }).stats, null)
    page.dispose()
  `)
})

test('the chat hooks ignore late results across hosts, recover after refresh and dispose in-flight reads', () => {
  const script = `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const React = require('react')
    let cursor, slots = [], effects, cleanup = []
    const unchanged = (previous, deps) => previous && deps.every((value, index) => Object.is(previous[index], value))
    mock.module('react', () => ({
      ...React, default: React,
      useState(initial) {
        const index = cursor++
        if (!(index in slots)) slots[index] = initial
        return [slots[index], next => slots[index] = typeof next === 'function' ? next(slots[index]) : next]
      },
      useEffect: (run, deps) => effects.push({ run, deps }),
      useMemo(fn, deps) {
        const index = cursor++
        if (!unchanged(slots[index]?.deps, deps)) slots[index] = { deps, value: fn() }
        return slots[index].value
      },
      useCallback: fn => fn,
    }))
    mock.module('react-native', () => ({ View: 'View', Pressable: 'Pressable' }))
    mock.module('./src/ui/Text', () => ({ Text: 'Text' }))
    mock.module('./src/ui/DetentSheet', () => ({ DetentSheet: 'DetentSheet' }))
    mock.module('./src/ui/palette', () => ({ type: {} }))
    mock.module('./src/ui/kit', () => ({
      useColors: () => ({}), Sheet: 'Sheet', Card: 'Card', TextButton: 'TextButton', Mono: 'Mono',
      Spinner: 'Spinner', Icon: 'Icon', Callout: 'Callout',
    }))
    const { useChatGit, WorkflowSheet, GitSheet } = require('./src/ui/chat/ChatDetails')
    const { useContextInspection, ContextSheet } = require('./src/ui/chat/ContextSheet')
    const { contextSummary } = require('./src/ui/chat/contextUsage')
    const requests = []
    function host(id) {
      return { host: { id, auth: 'lan' }, get: (path, { signal }) => new Promise(resolve => requests.push({ id, path, signal, resolve })) }
    }
    function render(client) {
      cursor = 0
      effects = []
      const target = { client, sessionId: 'same', syncEpoch: 1 }
      const git = useChatGit({ ...target, details: true })
      const context = useContextInspection({ ...target, active: true, runtimeUsage: { runId: 'run', seq: 1 } })
      const workflow = WorkflowSheet({ ...target, backgroundKey: '', onClose() {} })
      cleanup = effects.map(({ run, deps }, index) => {
        const previous = cleanup[index]
        if (unchanged(previous?.deps, deps)) return previous
        previous?.dispose?.()
        return { deps, dispose: run() }
      })
      return { git, context, workflow }
    }
    const a = host('a'), b = host('b')
    const head = { state: 'ok', branch: 'main', headSha: 'a'.repeat(40), revision: '1'.repeat(64), repository: 'org/project' }
    const get = (id, fragment) => requests.findLast(item => item.id === id && item.path.includes(fragment))
    const row = (id, name) => ({ runs: [{ runId: 'wf_1', workflowName: name, taskId: 't', status: 'completed' }] })
    const data = n => ({ runtimeUsage: {
      contextUsed: n, contextSize: 100, cost: { amount: 0.03, currency: 'EUR' },
      sessionUsage: { inputTokens: 25, outputTokens: 32 },
    } })
    const tick = () => Bun.sleep(0)
    render(a)
    assert.equal(requests.length, 3, 'native context and counters come from one inspection')
    get('a', 'workspace/git').resolve(head)
    await tick()
    const late = get('a', '?pr=')
    assert.ok(late)
    const switching = render(b)
    assert.ok(requests.filter(request => request.id === 'a').every(request => request.signal.aborted))
    assert.equal(switching.context.snapshot, null)
    assert.equal(switching.git.branch, null)
    get('b', 'workspace/git').resolve({ ...head, branch: 'release', repository: null })
    get('b', 'inspection').resolve(data(20))
    get('b', 'session-runs').resolve(row('b', 'Current'))
    await tick()
    late.resolve({ ...head, pr: { state: 'offline' } })
    get('a', 'inspection').resolve(data(99))
    get('a', 'session-runs').resolve(row('a', 'Stale'))
    await tick()
    const active = render(b)
    assert.equal(active.context.snapshot.used, 20)
    assert.equal(active.context.stats.cost, '0.03 EUR')
    assert.equal(active.git.branch, 'release')
    assert.match(JSON.stringify(GitSheet({ ...active.git, onClose() {} })), /release/)
    assert.match(JSON.stringify(active.workflow), /Current/)
    assert.doesNotMatch(JSON.stringify(active.workflow), /Stale/)
    const sheet = ContextSheet({ ...active.context, summary: contextSummary(active.context), visible: true, onClose() {} })
    assert.match(JSON.stringify(sheet), /0.03 EUR/)
    active.git.reload()
    active.context.reload()
    active.workflow.props.right.props.onPress()
    render(b)
    const pending = requests.slice(-3)
    assert.ok(pending.every(request => !request.signal.aborted))
    for (const effect of cleanup) effect.dispose?.()
    assert.ok(pending.every(request => request.signal.aborted))
  `
  execFileSync(process.execPath, ['--no-env-file', '-e', script], {
    cwd: new URL('../../../', import.meta.url), stdio: ['ignore', 'pipe', 'inherit'],
  })
})
