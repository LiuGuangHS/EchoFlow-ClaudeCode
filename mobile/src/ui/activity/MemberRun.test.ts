import { test } from 'bun:test'
import { phoneScreen } from '../test/phoneScreen'

test('member questions use the leader socket and expire on archive, host replacement, or unmount', () => {
  phoneScreen(`
    const react = require('react')
    mock.module('react', () => ({ ...react, useSyncExternalStore(subscribe, get) {
      effect(() => subscribe(() => {}), [subscribe])
      return get()
    } }))
    mock.module('react-native', () => ({ FlatList: 'FlatList', View: 'View', AppState }))
    mock.module('./src/ui/kit', () => ({
      useColors: () => ({}), Spinner: 'Spinner', Footnote: 'Footnote', InlineError: 'InlineError', Loading: 'Loading',
      NavBar: 'NavBar', ScreenView: 'ScreenView', Mono: 'Mono', Card: 'Card', Group: 'Group', EmptyState: 'EmptyState',
    }))
    stub('./src/ui/Message', 'Message')
    stub('./src/ui/chat/StepGroup', 'StepGroup', 'TurnFold')
    stub('./src/ui/chat/StatusCaption', 'StatusCaption')
    stub('./src/ui/activity/SubagentRun', 'ReadOnlyBar', 'TaskPrompt')
    stub('./src/ui/decision/QuestionDecision', 'QuestionDecision')
    stub('./src/ui/decision/PlanDecision', 'PlanDecision')
    stub('./src/ui/decision/PlanDocument', 'PlanDocument')
    stub('./src/ui/decision/ToolDecision', 'ToolDecision')
    mock.module('./src/ui/activity/TeamMembers', () => ({ memberTone() {}, TaskLines: 'TaskLines' }))
    let client = { host: { id: 'desk' }, async get() { return { id: 'lead', workDir: '/repo' } } }
    mock.module('./src/state/AppContext', () => ({ useConnection: () => ({ client }) }))
    const member = { id: 'worker', sessionId: 'child', name: 'editor', tasks: [], state: '工作中' }
    const value = { client, sessionId: 'lead', agentId: 'worker', member, messages: [], incarnationId: 'first', ended: false }
    mock.module('./src/core/useFocusedResource', () => ({ useFocusedResource: () => ({ value }) }))
    const { MemberRun } = require('./src/ui/activity/MemberRun')
    const { Approval } = require('./src/ui/Approval')
    const { registerSessionSender } = require('./src/core/sessionSender')
    const calls = []
    const lead = registerSessionSender('desk', 'lead', item => { calls.push(item); return true })
    const request = { type: 'permission_request', toolName: 'AskUserQuestion', requestId: 'ask', input: { questions: [] } }
    const decisions = { host: client.host, incarnationId: 'first', members: [
      { sessionId: 'child', state: 'waiting_approval', requestIds: ['ask'] },
    ], requests: [request], ready: true }
    const page = screen(MemberRun)
    const props = { hostId: 'desk', sessionId: 'lead', agentId: 'worker' }
    const decision = () => find(page.render(props), Approval)
    assert.equal(decision(), undefined)
    lead.publish(decisions)
    const approval = screen(Approval)
    const firstCard = decision().props
    const card = approval.render(firstCard)
    assert.equal(card.type, 'QuestionDecision')
    assert.ok(card.props.signalActivity())
    assert.ok(card.props.submit({ choice: 'blue' }))
    assert.deepEqual(calls, [
      { type: 'ask_user_question_activity', requestId: 'ask' },
      { type: 'permission_response', requestId: 'ask', allowed: true, updatedInput: { questions: [], answers: { choice: 'blue' } } },
    ])
    assert.equal(approval.render(firstCard).props.sent, true)
    value.ended = true
    assert.equal(decision(), undefined)
    assert.equal(card.props.submit({ choice: 'red' }), false)
    value.ended = false
    const previous = decision().props
    assert.equal(find(page.render({ ...props, agentId: 'another' }), Approval), undefined)
    assert.equal(previous.send(calls[1]), false)
    client = { host: { id: 'desk' }, get: client.get }
    assert.equal(decision(), undefined)
    value.client = client
    assert.equal(decision(), undefined)
    lead.publish({ ...decisions, host: client.host })
    const current = decision().props
    page.dispose()
    assert.equal(current.send(calls[1]), false)
    assert.equal(calls.length, 2)
    lead()
    approval.dispose()
  `)
})
