import { test } from 'bun:test'
import { phoneScreen } from '../test/phoneScreen'

const setup = `
  let back, ended = 0, starts = 0
  const calls = [], sessions = []
  mock.module('react-native', () => ({
    View: 'View', ScrollView: 'ScrollView',
    BackHandler: { addEventListener(_, handler) { back = handler; return { remove() { back = null } } } },
  }))
  mock.module('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }))
  stub('./src/ui/Message', 'UserBubble')
  stub('./src/ui/decision/parts', 'DecisionHeader')
  mock.module('./src/ui/kit', () => ({
    useColors: () => ({}), Button: 'Button', Card: 'Card', InlineError: 'InlineError', DiffView: 'DiffView',
  }))
  mock.module('expo-crypto', () => ({ getRandomValues: array => array }))
  const socket = () => {}
  mock.module('./src/state/api', () => ({ nativeSocketFactory: socket }))
  mock.module('expo/fetch', () => ({ fetch: async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:4321/api/status')
    assert.equal(options.headers.Authorization, 'Bearer temporary')
    return Response.json({ status: 'ok', instanceId: 'round-' + starts })
  } }))
  mock.module('./src/core/localRuntimeTest', () => ({
    startLocalRuntimeTest(connection, deps) {
      sessions.push(deps)
      return {
        dispose() { calls.push('dispose ' + connection.instanceId) },
        decide(action) { calls.push(action); return true },
      }
    },
  }))
  const runtime = {
    async start() {
      starts++
      return { instanceId: 'round-' + starts, port: 4321, credential: 'temporary', workDir: '/project', providerId: 'mock' }
    },
    async stop(id) { calls.push('stop ' + id) },
  }
  const { LocalRuntimeTest } = require('./src/ui/home/LocalRuntimeTest')
  const page = screen(LocalRuntimeTest)
  const props = { runtime, onEnd() { ended++ } }
  const render = () => page.render(props)
  const press = title => find(render(), 'Button', title).props.onPress()
  const approval = {
    phase: 'approval',
    chat: { items: [{ type: 'user', id: '1', text: '请把待办清单写入 tasks.md' }] },
    request: { toolName: 'Write', input: { file_path: '/project/tasks.md', content: '# 待办清单' } },
  }
`

test('local view shows the actual change, both one-shot decisions and verified results, then stops before retry', () => {
  phoneScreen(setup + `
    const view = JSON.stringify(render())
    for (const label of ['手机本机测试', '离线模拟模型', '临时项目']) assert.ok(view.includes(label))
    await tick()
    const first = sessions[0]
    assert.equal(first.socketFactory, socket)
    assert.deepEqual(first.client.host, { id: 'local-round-1', auth: 'lan', name: '此手机', url: 'http://127.0.0.1:4321' })
    await first.client.verify()
    first.onState(approval)
    assert.equal(find(render(), 'UserBubble').props.text, approval.chat.items[0].text)
    assert.equal(find(render(), 'DiffView').props.lines[0].text, approval.request.input.content)
    const approve = find(render(), 'Button', '批准一次').props.onPress
    approve()
    assert.deepEqual(calls, ['allow'])
    first.onState({ phase: 'checking' })
    assert.doesNotMatch(JSON.stringify(render()), /内容一致|已写入/)
    first.onState({ phase: 'done', result: { exists: true, matches: true } })
    assert.match(JSON.stringify(render()), /内容一致/)
    let stopped
    runtime.stop = id => new Promise(resolve => { calls.push('stop ' + id); stopped = resolve })
    const retry = find(render(), 'Button', '重试').props.onPress
    retry()
    retry()
    await tick()
    assert.equal(starts, 1)
    assert.deepEqual(calls, ['allow', 'dispose round-1', 'stop round-1'])
    stopped()
    await tick()
    render()
    await tick()
    assert.equal(starts, 2)
    first.onState({ phase: 'failed', error: '旧实例' })
    assert.doesNotMatch(JSON.stringify(render()), /旧实例/)
    sessions[1].onState(approval)
    approve()
    retry()
    assert.equal(calls.at(-1), 'stop round-1', 'old buttons must not affect the next test')
    press('拒绝')
    assert.equal(calls.at(-1), 'deny')
    sessions[1].onState({ phase: 'done', result: { exists: false, matches: false } })
    assert.match(JSON.stringify(render()), /未创建 tasks.md/)
    press('结束测试')
    await tick()
    assert.equal(ended, 0)
    assert.equal(calls.at(-1), 'stop round-2')
    stopped()
    await tick()
    assert.equal(ended, 1)
    page.dispose()
    assert.equal(back, null)
  `)
})

test('a failed stop keeps the same instance for cleanup and blocks the next start', () => {
  phoneScreen(setup + `
    runtime.stop = async id => {
      calls.push('stop ' + id)
      if (calls.length === 2) throw Error('stop failed')
    }
    render()
    await tick()
    sessions[0].onState({ phase: 'failed', error: '本机会话执行失败' })
    press('重试')
    await tick()
    assert.match(find(render(), 'InlineError').props.text, /清理失败/)
    assert.equal(starts, 1)
    press('结束测试')
    await tick()
    assert.deepEqual(calls, ['dispose round-1', 'stop round-1', 'stop round-1'])
    assert.equal(ended, 1)
    page.dispose()
  `)
})

test('unmount during startup stops the late instance without opening a session', () => {
  phoneScreen(setup + `
    let started
    runtime.start = () => new Promise(resolve => { started = resolve })
    render()
    await tick()
    page.dispose()
    started({ instanceId: 'late' })
    await tick()
    assert.deepEqual(calls, ['stop late'])
    assert.equal(sessions.length, 0)
    assert.equal(ended, 0)
  `)
})

test('start failures can be retried and Android back waits for cleanup', () => {
  phoneScreen(setup + `
    const start = runtime.start
    runtime.start = async () => { throw Error('private details') }
    render()
    await tick()
    assert.doesNotMatch(JSON.stringify(render()), /private details/)
    runtime.start = start
    press('重试')
    await tick()
    render()
    await tick()
    assert.equal(back(), true)
    await tick()
    assert.equal(ended, 1)
    assert.deepEqual(calls, ['dispose round-1', 'stop round-1'])
    page.dispose()
  `)
})
