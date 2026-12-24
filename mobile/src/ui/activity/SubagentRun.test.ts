import { test } from 'bun:test'
import { phoneScreen } from '../test/phoneScreen'

test('a confirmed stop is sent once, expires with the live attempt and never applies to Workflow history', () => {
  phoneScreen(`
    mock.module('react-native', () => ({ FlatList: 'FlatList', Pressable: 'Pressable', View: 'View', AppState }))
    mock.module('react-native-svg', () => ({ default: 'Svg', Path: 'Path', Rect: 'Rect' }))
    mock.module('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }))
    mock.module('./src/ui/kit', () => ({
      useColors: () => ({}), Spinner: 'Spinner', Footnote: 'Footnote', InlineError: 'InlineError', Loading: 'Loading',
      NavBar: 'NavBar', ScreenView: 'ScreenView', Mono: 'Mono',
    }))
    stub('./src/ui/Message', 'Message')
    stub('./src/ui/chat/StepGroup', 'StepGroup', 'TurnFold')
    stub('./src/ui/chat/StatusCaption', 'StatusCaption')
    stub('./src/ui/activity/ConfirmSheet', 'ConfirmSheet')
    mock.module('./src/ui/activity/useNow', () => ({ useNow: () => 0 }))
    const client = { host: { id: 'here' }, async get() { return { id: 'parent', workDir: '/repo' } } }
    mock.module('./src/state/AppContext', () => ({ useConnection: () => ({ client }) }))
    let task = { taskId: 'task', toolUseId: 'tool', status: 'running', startedAt: '2026-01-02' }
    mock.module('./src/core/useFocusedResource', () => ({ useFocusedResource: () => ({
      value: { client, sessionId: 'parent', taskId: 'task', toolUseId: 'tool', task, output: { status: task.status, messages: [] } }, async refresh() {},
    }) }))
    const { SubagentRun } = require('./src/ui/activity/SubagentRun')
    const { registerSessionSender } = require('./src/core/sessionSender')
    const sent = []
    const unregister = registerSessionSender('here', 'parent', item => { sent.push(item); return true })
    const page = screen(SubagentRun)
    const props = { hostId: 'here', sessionId: 'parent', taskId: 'task', toolUseId: 'tool' }
    const ask = () => {
      find(page.render(props), 'NavBar').props.right.props.onPress()
      return find(page.render(props), 'ConfirmSheet').props.onConfirm
    }
    const first = ask()
    first()
    first()
    assert.deepEqual(sent, [{ type: 'stop_background_task', taskId: 'task' }])
    task = { ...task, status: 'stopped' }
    page.render(props)
    task = { ...task, startedAt: '2026-02-01', status: 'running' }
    const second = ask()
    task = { ...task, taskId: 'next' }
    assert.equal(find(page.render(props), 'ConfirmSheet').props.visible, false)
    second()
    first()
    assert.equal(sent.length, 1)
    assert.equal(find(page.render({ ...props, agentId: 'archive' }), 'NavBar').props.right, undefined)
    task = { ...task, taskId: 'task' }
    const interrupted = ask()
    const disconnect = registerSessionSender('here', 'parent', item => { sent.push(item); return true })
    interrupted()
    assert.equal(sent.length, 1, 'a pending stop cannot jump to a replacement session socket')
    assert.equal(find(page.render({ ...props, sessionId: 'other' }), 'NavBar').props.right, undefined)
    disconnect()
    page.dispose()
    unregister()
  `)
})
