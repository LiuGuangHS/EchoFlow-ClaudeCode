import { test } from 'bun:test'
import { phoneScreen } from '../test/phoneScreen'

const setup = `
  const { ApiError } = require('./src/core/client')
  const { peekPendingTask } = require('./src/core/pendingTask')
  const reads = [], creates = [], drafts = new Map()
  const host = { name: 'Fixture', auth: 'remote', id: route.host ?? 'h' }
  route.host = host.id
  route.dir = '/project'
  const connection = () => ({
    host, get(path, options) {
      if (path.includes('repository-context')) return new Promise((resolve, reject) => {
        reads.push({ path, signal: options?.signal, resolve, reject })
      })
      return Promise.resolve({ projects: [], models: [], model: { id: 'model' }, activeId: host.id === '@phone' ? 'mine' : null, mode: 'default' })
    },
    createSession(input) {
      return new Promise((resolve, reject) => creates.push({ input, resolve, reject }))
    },
  })
  let client = connection()
  mock.module('./src/state/AppContext', () => ({
    useConnection: () => ({ host, client }), useApp: () => ({ registry: {}, drafts, phoneProject: host.id === '@phone' ? '/private/project' : undefined }),
  }))
  mock.module('./src/core/useComputerUse', () => ({ useComputerUse: () => ({}) }))
  stub('./src/ui/ChatComposer', 'ChatComposer')
  stub('./src/ui/compose/RunSheet', 'RunSheet')
  stub('./src/ui/newtask/WherePage', 'WherePage')
  stub('./src/ui/newtask/TargetCard', 'TargetCard')
  stub('./src/ui/KeyboardViewport', 'KeyboardViewport')
  const { default: NewSession } = require('./src/app/new')
  const page = screen(() => { const tree = NewSession(); return tree.type(tree.props) })
  const view = type => find(page.render(), type).props
  const box = () => view('ChatComposer')
  const where = () => view('WherePage')
  const repo = { state: 'ok', branches: [{ name: 'release' }], currentBranch: 'main' }
  box().onDraft('start')
  await tick()
`

test('new task confirms a checkout once per tap sequence and hands the exact draft to the created session', () => {
  phoneScreen(setup + `
    where().onBranch('release')
    where().onWorktree(true)
    box().onReferences([{ kind: 'session', id: 'source', hostId: 'h', displayName: 'other', modelText: 'secret' }])
    const send = box().onSend
    send()
    send()
    assert.equal(reads.length, 1)
    assert.equal(reads[0].path, '/api/sessions/repository-context?workDir=%2Fproject')
    reads[0].resolve(repo)
    await tick()
    assert.equal(creates.length, 1)
    assert.deepEqual(creates[0].input, { workDir: '/project', permissionMode: 'default', repository: { branch: 'release', worktree: true } })
    creates[0].resolve({ sessionId: 'fresh' })
    await tick()
    send()
    assert.equal(reads.length, 1)
    assert.deepEqual(navigation, [{ pathname: '/chat/[id]', params: { id: 'fresh', host: 'h' } }])
    assert.equal(peekPendingTask('h', 'fresh').content, 'start')
    assert.equal(peekPendingTask('h', 'fresh').references[0].id, 'source')
    assert.equal(drafts.has('h:new'), false)
    page.dispose()
  `)
})

test('a missing old-host repository API allows an ordinary directory only, never discards worktree intent', () => {
  phoneScreen(setup + `
    where().onWorktree(true)
    box().onSend()
    reads[0].reject(new ApiError('old', 404))
    await tick()
    assert.equal(creates.length, 0)
    assert.match(view('InlineError').text, /工作树/)
    where().onWorktree(false)
    box().onSend()
    reads[1].reject(new ApiError('old', 405))
    await tick()
    assert.equal(creates.length, 1)
    assert.equal(creates[0].input.repository, undefined)
    creates[0].reject(new ApiError('timeout', 0, 'TIMEOUT'))
    await tick()
    assert.match(view('InlineError').text, /确认|核对/)
    assert.equal(box().draft, 'start')
    assert.equal(creates.length, 1)
    page.dispose()
  `)
})

test('new task invalidates preflight and late create receipts when the paired transport changes', () => {
  phoneScreen(setup + `
    const previous = box()
    previous.onSend()
    client = connection()
    page.render()
    assert.ok(reads[0].signal.aborted)
    reads[0].resolve(repo)
    await tick()
    previous.onSend()
    assert.equal(creates.length, 0)
    assert.equal(reads.length, 1)
    box().onSend()
    reads[1].resolve(repo)
    await tick()
    assert.equal(creates.length, 1)
    client = connection()
    page.render()
    creates[0].resolve({ sessionId: 'late' })
    await tick()
    assert.equal(navigation.length, 0)
    assert.equal(peekPendingTask('h', 'late'), undefined)
    assert.equal(box().draft, 'start')
    assert.match(view('InlineError').text, /确认|核对/)
    page.dispose()
  `)
})

test('a local user draft opens normal chat with the configured model and a persistent named project', () => {
  phoneScreen("route.host = '@phone'\n" + setup + `
    view('FieldRow').onChangeText('旅行计划')
    box().onDraft('帮我规划三天的行程')
    assert.equal(box().disabled, false)
    box().onSend()
    assert.equal(reads.length, 0)
    assert.equal(creates.length, 1)
    assert.equal(creates[0].input.workDir, '/private/project/旅行计划')
    creates[0].resolve({ sessionId: 'mine' })
    await tick()
    assert.deepEqual(navigation, [{ pathname: '/chat/[id]', params: { id: 'mine', host: '@phone' } }])
    const task = peekPendingTask('@phone', 'mine')
    assert.equal(task.content, '帮我规划三天的行程')
    assert.equal(task.runtime.providerId, 'mine')
    assert.equal(task.runtime.modelId, 'model')
    page.dispose()
  `)
})
