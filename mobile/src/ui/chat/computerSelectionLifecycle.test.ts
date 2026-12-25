import { execFileSync } from 'node:child_process'
import { test } from 'bun:test'

function runChat(scenario: string, platform = 'ios') {
  const script = `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const React = require(${JSON.stringify(import.meta.resolve('react'))})
    const drafts = new Map(), sends = []
    const host = { id: 'fixture', name: 'Fixture', auth: 'lan' }
    let client = null, items = [], channel
    const route = { id: 'computer-lifecycle', host: 'fixture' }
    const listeners = new Map(), resumes = []
    let network
    let effects = [], mountedEffects = [], connections = 0
    globalThis.requestAnimationFrame = () => 0
    globalThis.cancelAnimationFrame = () => {}
    let cursor = 0, slots = [], running = false, accepted = false
    const native = { send(message) { sends.push(message); return accepted }, scrollToOffset() {} }
    mock.module(${JSON.stringify(import.meta.resolve('react'))}, () => ({
      ...React, default: React,
      useState(initial) {
        const id = cursor++
        if (!(id in slots)) slots[id] = typeof initial === 'function' ? initial() : initial === 'connecting' ? 'ready' : initial
        const value = slots[id]
        return [value && Array.isArray(value.items) ? { ...value, items, turnActive: running } : value, next => { slots[id] = typeof next === 'function' ? next(slots[id]) : next }]
      },
      useRef(initial) { const id = cursor++; if (!(id in slots)) slots[id] = { current: initial === null ? native : initial }; return slots[id] },
      useMemo: fn => fn(), useCallback: fn => fn, useEffect: (run, deps) => effects.push({ run, deps }), useEffectEvent: fn => fn,
    }))
    mock.module('react-native', () => ({ Image: 'Image', TextInput: 'TextInput', View: 'View', FlatList: 'FlatList', Pressable: 'Pressable', ScrollView: 'ScrollView', Platform: { OS: ${JSON.stringify(platform)} }, AppState: {
      currentState: 'active',
      addEventListener(name, handler) { listeners.set(name, handler); return { remove() { listeners.delete(name) } } },
    } }))
    mock.module('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 44, bottom: 34 }) }))
    let focuses = []
    mock.module('expo-router', () => ({ router: {}, useFocusEffect: fn => focuses.push(fn), useLocalSearchParams: () => route }))
    mock.module('expo-clipboard', () => ({}))
    mock.module('expo-crypto', () => ({ getRandomValues: array => array }))
    mock.module('expo-network', () => ({ addNetworkStateListener: () => ({ remove() {} }) }))
    mock.module(${JSON.stringify(import.meta.resolve('../../state/api'))}, () => ({ hostLinkFor: () => undefined, nativeSocketFactory: () => ({}), watchDeviceNetwork: handler => { network = handler; return () => { network = null } } }))
    mock.module(${JSON.stringify(import.meta.resolve('../../state/AppContext'))}, () => ({ useApp: () => ({ drafts }), useConnection: () => ({ client, host, credential: 'fixture' }) }))
    mock.module(${JSON.stringify(import.meta.resolve('../../core/sessionTransport'))}, () => ({
      SessionTransport: class {
        constructor(options) {
          this.options = options
          this.state = chat.createChatState(options.sessionId)
          channel = this
        }
        receive(frame) {
          const event = chat.parseServerEvent(frame)
          if (event) this.options.onState(this.state = chat.chatReducer(this.state, event))
        }
        start() { connections++; this.options.onConnection('ready') }
        resume(time) { resumes.push(time) }
        send(message) { return native.send(message) }
        dispose() {}
      },
    }))
    mock.module(${JSON.stringify(import.meta.resolve('../../state/DashboardContext'))}, () => ({ useDashboard: () => ({ snapshot: null, holdActivityScope: () => () => {} }) }))
    mock.module(${JSON.stringify(import.meta.resolve('../../core/useComputerUse'))}, () => ({ useComputerUse: () => ({ enabled: true }) }))
    mock.module(${JSON.stringify(import.meta.resolve('../../core/sessionActivity'))}, () => ({ teamMembersAllStopped: () => false, useSessionActivity: () => ({ runningCount: 0 }) }))
    mock.module(${JSON.stringify(import.meta.resolve('../kit'))}, () => ({
      ...Object.fromEntries(['ActionMenu', 'Button', 'Callout', 'Card', 'CodeBlock', 'DiffView', 'FloatingButton', 'InlineError', 'Input', 'Mono', 'NavBar', 'ScreenView', 'Spinner', 'Toast', 'Sheet', 'TextButton', 'Icon'].map(name => [name, name])),
      goBack() {}, useColors: () => ({}),
    }))
    mock.module(${JSON.stringify(import.meta.resolve('../Text'))}, () => ({ Text: 'Text' }))
    mock.module(${JSON.stringify(import.meta.resolve('../theme'))}, () => ({ errorText: String }))
    const views = [
      [${JSON.stringify(import.meta.resolve('../KeyboardViewport'))}, ['KeyboardViewport']],
      [${JSON.stringify(import.meta.resolve('../Approval'))}, ['Approval']],
      [${JSON.stringify(import.meta.resolve('../team/TeamPlanCard'))}, ['TeamPlanCard']],
      [${JSON.stringify(import.meta.resolve('../team/TeamPlanSheet'))}, ['TeamPlanSheet']],
      [${JSON.stringify(import.meta.resolve('../ChatComposer'))}, ['ChatComposer']],
      [${JSON.stringify(import.meta.resolve('../Message'))}, ['Message']],
      [${JSON.stringify(import.meta.resolve('../compose/RunSheet'))}, ['RunSheet', 'AntigravitySheet']],
      [${JSON.stringify(import.meta.resolve('../activity/ActivityCapsule'))}, ['ActivityCapsule']],
      [${JSON.stringify(import.meta.resolve('../activity/ActivitySheet'))}, ['ActivitySheet']],
      [${JSON.stringify(import.meta.resolve('./StatusCaption'))}, ['StatusCaption']],
      [${JSON.stringify(import.meta.resolve('../SessionChangesCard'))}, ['SessionChangesCard']],
      [${JSON.stringify(import.meta.resolve('./StepGroup'))}, ['StepGroup', 'TurnFold']],
      [${JSON.stringify(import.meta.resolve('./QueuedMessages'))}, ['QueuedMessages']],
      [${JSON.stringify(import.meta.resolve('./OlderHistoryStatus'))}, ['OlderHistoryStatus']],
      [${JSON.stringify(import.meta.resolve('./MessageMenu'))}, ['MessageMenu']],
      [${JSON.stringify(import.meta.resolve('./sheets'))}, ['ConfirmSheet', 'EditResendSheet', 'RenameSheet', 'SelectTextSheet']],
    ]
    for (const [path, names] of views) mock.module(path, () => Object.fromEntries(names.map(name => [name, name])))
    mock.module(${JSON.stringify(import.meta.resolve('../activity/useNow'))}, () => ({ useNow: () => 1 }))
    mock.module(${JSON.stringify(import.meta.resolve('../team/useTeamPlan'))}, () => ({ useTeamPlan: () => ({ plan: null, pending: null, error: '' }) }))
    mock.module(${JSON.stringify(import.meta.resolve('./ContextSheet'))}, () => ({ ContextMenuHeader: 'ContextMenuHeader', ContextSheet: 'ContextSheet', useContextInspection: () => ({}) }))
    const { default: Chat } = require(${JSON.stringify(import.meta.resolve('../../app/chat/[id]'))})
    const chat = require(${JSON.stringify(import.meta.resolve('../../core/chat'))})
    const { computerUseReference } = require(${JSON.stringify(import.meta.resolve('../../core/computerUse'))})
    function find(node, type) {
      if (!node || typeof node !== 'object') return
      if (node.type === type) return node
      for (const child of [node.props?.children].flat(Infinity)) { const match = find(child, type); if (match) return match }
    }
    function render() { cursor = 0; effects = []; focuses = []; const page = Chat(); return page.type(page.props) }
    function view(name) { return find(render(), name).props }
    function composer() { return view('ChatComposer') }
    async function flushEffects() {
      render()
      mountedEffects = effects.map(({ run, deps }, index) => {
        const previous = mountedEffects[index]
        if (deps && previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return previous
        previous?.cleanup?.()
        return { deps, cleanup: run() }
      })
      await Bun.sleep(0)
    }
    ${scenario}
    for (const effect of mountedEffects) effect.cleanup?.()
  `
  try {
    execFileSync(process.execPath, ['--no-env-file', '-e', script], {
      cwd: new URL('../../../', import.meta.url),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    throw new Error(String((error as { stderr?: Buffer }).stderr || error))
  }
}

test('the real chat page preserves failed selections, consumes sent or queued selections and restores withdrawn ones', () => {
  runChat(`
    let box = composer()
    box.onDraft('用电脑检查')
    box.onReferences([computerUseReference])
    box.onTeam(true)
    box = composer()
    box.onSend()
    box = composer()
    assert.equal(box.draft, '用电脑检查')
    assert.equal(box.references[0].id, 'computer-use', 'a failed socket send must keep the current message selection')
    accepted = true
    box.onSend()
    box = composer()
    assert.equal(box.draft, '')
    assert.deepEqual(box.references, [])
    assert.equal(box.team, false)
    assert.ok(sends.at(-1).content.includes(computerUseReference.modelText))
    assert.ok(sends.at(-1).content.includes('<agent-team-request>'))
    running = true
    box.onDraft('下一轮继续检查')
    box.onReferences([computerUseReference])
    box = composer()
    const sentBeforeQueue = sends.length
    box.onSend()
    box = composer()
    assert.deepEqual(box.references, [])
    assert.equal(box.draft, '')
    assert.equal(sends.length, sentBeforeQueue, 'busy turns keep the message local until it can be sent')
    const queued = find(box.above, 'QueuedMessages').props
    assert.equal(queued.items[0].references[0].id, 'computer-use')
    assert.ok(queued.items[0].message.content.includes(computerUseReference.modelText))
    queued.onWithdraw(queued.items[0].id)
    box = composer()
    assert.equal(box.draft, '下一轮继续检查')
    assert.equal(box.references[0].id, 'computer-use')
    assert.equal(box.computer.enabled, true)
    assert.equal(sends.length, sentBeforeQueue)
  `)
})

const runtimeScenario = `
  client = { host, async get() { return { id: route.id } } }
  accepted = true
  await flushEffects()
  const runtime = {
    sessionId: route.id, runId: 'run', turnId: '00000000-0000-4000-8000-000000000001',
    eventId: 'fixture', seq: 1, at: 100, source: 'engine', origin: 'user',
  }
  function event(fields) { channel.receive({ type: 'runtime_turn', runtime: { ...runtime, ...fields } }) }
`

test('chat resumes once on real unlock, ignores background network and transient foreground interruptions', () => {
  runChat(runtimeScenario + `
    const change = listeners.get('change')
    change('inactive')
    change('active')
    change('background')
    network()
    change('inactive')
    network()
    listeners.get('memoryWarning')()
    assert.deepEqual(resumes, [])
    change('active')
    change('active')
    assert.equal(resumes.length, 1)
    assert.equal(typeof resumes[0], 'number')
    network()
    assert.equal(resumes.length, 2)
    assert.equal(connections, 1)
  `)
})

test('AGY chat discovers missing commands once, discards late results and uses the runtime settings owner', () => {
  runChat(runtimeScenario + `
    const requests = []
    client.get = (path, options) => path.endsWith('/slash-commands')
      ? new Promise(resolve => requests.push({ path, signal: options.signal, resolve }))
      : Promise.resolve({})
    const snapshot = { runId: 'run', seq: 1, configuration: { revision: 'r1', permissionModes: ['plan'],
      model: { current: 'm', options: [{ name: 'Agent', value: 'm' }, { name: 'Next', value: 'next' }] } } }
    channel.receive({ type: 'antigravity_session', state: 'active', snapshot, canConfigure: true })
    await flushEffects()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].path, '/api/sessions/' + route.id + '/slash-commands')
    requests[0].resolve({ commands: [{ name: 'ok', description: 'Task' }] })
    await Bun.sleep(0)
    assert.equal(composer().runtimeCommands[0].name, 'ok')
    composer().onOpenRun()
    const sheet = view('AntigravitySheet')
    assert.equal(sheet.visible, true)
    assert.equal(sheet.view.configuration.model.current, 'm')
    assert.equal(find(render(), 'RunSheet'), undefined)
    sheet.onChange({ type: 'set_antigravity_config', key: 'model', value: 'next', revision: 'r1' })
    assert.equal(sends.length, 1)
    channel.receive({ type: 'antigravity_session', state: 'active', snapshot: { ...snapshot, runId: 'replacement' } })
    await flushEffects()
    assert.equal(requests.length, 2)
    assert.deepEqual(composer().runtimeCommands, [])
    sheet.onChange({ type: 'set_permission_mode', mode: 'plan' })
    assert.equal(sends.length, 1)
    event({ runId: 'replacement', kind: 'commands.changed', seq: 2, commands: [] })
    await flushEffects()
    requests[1].resolve({ commands: [{ name: 'late', description: 'Late' }] })
    await Bun.sleep(0)
    assert.ok(requests[1].signal.aborted)
    assert.deepEqual(composer().runtimeCommands, [])
    channel.receive({ type: 'antigravity_session', state: 'resume' })
    assert.equal(composer().disabled, true)
  `)
})

test('switching to AGY withdraws queued Claude selections and keeps unsupported drafts for correction', () => {
  runChat(runtimeScenario + `
    running = true
    composer().onDraft('keep')
    composer().onReferences([computerUseReference])
    composer().onSend()
    await flushEffects()
    running = false
    channel.receive({ type: 'antigravity_session', state: 'active', snapshot: { runId: 'run', seq: 1, commands: [] } })
    await flushEffects()
    assert.equal(composer().draft, 'keep')
    assert.equal(composer().onSend(), false)
    assert.equal(sends.length, 0)
    composer().onReferences([])
    composer().onAttachments([{ type: 'image', id: 'attachment', data: 'YWJj' }])
    assert.equal(composer().onSend(), false)
    assert.equal(composer().draft, 'keep')
    assert.equal(sends.length, 0)
  `)
})

test('a chat losing focus after unpairing cannot park the removed device draft and attachments again', () => {
  runChat(runtimeScenario + `
    const { clearHostComposers, parkedComposer } = require(${JSON.stringify(import.meta.resolve('./queue'))})
    const key = host.id + ':' + route.id
    composer().onDraft('private')
    composer().onAttachments([{ type: 'file', name: 'private', id: 'file' }])
    running = true
    const leave = focuses.map(focus => focus())
    composer().onSend()
    await flushEffects()
    clearHostComposers(host.id)
    drafts.delete(key)
    leave.forEach(release => release?.())
    find(composer().above, 'QueuedMessages').props.onWithdraw('queued-1')
    assert.equal(drafts.has(key), false)
    assert.equal(parkedComposer(key), undefined)
  `)
})

test('session references stay separate from prompts through enqueue and withdrawal and cannot cross computers', () => {
  runChat(runtimeScenario + `
    const reference = { kind: 'session', hostId: host.id, id: 'other', displayName: 'Private title', name: 'other', modelText: 'unsafe', description: '' }
    accepted = true
    composer().onDraft('Continue')
    composer().onReferences([{ ...reference, hostId: 'wrong' }])
    assert.equal(composer().onSend(), false)
    assert.equal(sends.length, 0)
    composer().onReferences([reference])
    running = true
    composer().onSend()
    const queued = find(composer().above, 'QueuedMessages').props
    assert.deepEqual(queued.items[0].message, { type: 'user_message', content: 'Continue', sessionReferences: [{ sessionId: 'other' }] })
    queued.onWithdraw(queued.items[0].id)
    running = false
    assert.equal(composer().onSend(), true)
    assert.deepEqual(sends.at(-1), queued.items[0].message)
  `)
})

test('chat connects native snapshot, command removal, title, actual context and both detail sheets', () => {
  runChat(runtimeScenario + `
    const { WorkflowSheet, GitSheet } = require(${JSON.stringify(import.meta.resolve('./ChatDetails'))})
    const commands = [{ name: 'verify', description: 'Review' }]
    const plan = [{ content: 'Read', status: 'in_progress' }]
    channel.receive({ type: 'antigravity_session', state: 'active', modelId: 'agy', snapshot: {
      runId: 'run', seq: 1, commands, plan, planId: 'p', contextUsed: 15, contextSize: 30,
    } })
    assert.deepEqual(composer().runtimeCommands, commands)
    event({ kind: 'commands.changed', seq: 2, commands: [] })
    event({ kind: 'session.title', seq: 3, title: 'AGY task' })
    assert.deepEqual(composer().runtimeCommands, [])
    assert.equal(view('NavBar').title, 'AGY task')
    const menu = view('ActionMenu')
    menu.items.find(item => item.key === 'workflows').onPress()
    assert.deepEqual(view(WorkflowSheet).plan, plan)
    view(WorkflowSheet).onClose()
    find(menu.header, 'Pressable').props.onPress()
    assert.equal(typeof view(GitSheet).reload, 'function')
    view(GitSheet).onClose()
    const { BrowserSheet } = require(${JSON.stringify(import.meta.resolve('./BrowserSheet'))})
    const tab = {
      hostId: 'local', runId: 'b', tabId: 't', turnId: 'turn', messageId: 'm', sessionId: route.id,
      driver: 'builtin', sequence: 1, state: 'active', revision: 1, action: 'open', timestamp: 10,
    }
    channel.receive({ type: 'browser_activity', sessionId: route.id, activities: [tab] })
    const browser = view('ActionMenu').items.find(item => item.key === 'browser')
    assert.equal(browser.count, 1)
    browser.onPress()
    assert.deepEqual(view(BrowserSheet).tabs, [tab])
    view(BrowserSheet).onClose()
    items = [
      { type: 'user', id: 'other:0', sourceMessageId: 'other', text: 'same text' },
      { type: 'user', id: 'm:0', sourceMessageId: 'm', text: 'same text' },
    ]
    const list = view('FlatList')
    const row = id => list.renderItem({ item: list.data.find(row => row.item?.sourceMessageId === id) }).props
    assert.equal(row('other').browserActions, undefined)
    row('m').browserActions[0].props.onPress()
    assert.deepEqual(JSON.parse(view(BrowserSheet).initialKey), ['local', route.id, 'b', 'turn', 'm', 't', 'builtin'])
    assert.equal(sends.length, 0)
  `, 'android')
})

test('runtime questions use the answer form, require matching options and retire when another client responds', () => {
  runChat(runtimeScenario + `
    const { decisionResponse } = require(${JSON.stringify(import.meta.resolve('../approvalData'))})
    const { notificationPermissionResponse } = require(${JSON.stringify(import.meta.resolve('../../core/chatActions'))})
    const requestId = 'runtime:' + runtime.turnId + ':answer'
    const input = { questions: [{ question: 'Where?', multiSelect: false, options: [{ label: 'Local' }] }] }
    const request = { type: 'permission_request', toolName: 'AskUserQuestion', requestId, input }
    const offer = { kind: 'approval.requested', requestId: 'answer', approval: {
      title: 'Choose', kind: 'user-input', options: [
        { id: 'accept', label: 'Submit', effect: 'allow-once' },
        { id: 'decline', label: 'Decline', effect: 'deny' },
      ],
    } }
    event(offer)
    channel.receive(request)
    const form = find(render(), 'Approval')?.props
    assert.ok(form?.ready, 'a runtime AskUserQuestion must open the existing form')
    assert.deepEqual(form.request.input, input)
    assert.equal(notificationPermissionResponse(channel.state, 'allow', requestId), null)
    assert.equal(notificationPermissionResponse(channel.state, 'deny', requestId), null)
    const reply = decisionResponse({ ...request, allowed: true, answers: { 'Where?': 'Local' } })
    assert.equal(form.send({ type: 'permission_response', requestId, allowed: true }), false)
    assert.equal(form.send({ ...reply, rule: 'always' }), false)
    assert.equal(form.send(reply), true)
    assert.deepEqual(sends, [{ type: 'permission_response', requestId, allowed: true,
      updatedInput: { ...input, answers: { 'Where?': 'Local' } } }])
    channel.receive({ type: 'permission_resolved', permissionType: 'tool', requestId })
    assert.equal(form.send(reply), false)
    assert.ok(composer())
    event({ ...offer, requestId: 'second', approval: { ...offer.approval, kind: 'tool' } })
    channel.receive({ ...request, requestId: 'runtime:' + runtime.turnId + ':second' })
    assert.ok(!find(render(), 'Approval')?.props.ready)
    assert.equal(sends.length, 1)
  `)
})

test('a projected edit displays the supplied diff, offers only the negotiated rule and ignores an old card after withdrawal', () => {
  runChat(runtimeScenario + `
    const { RuntimeToolDecision } = require(${JSON.stringify(import.meta.resolve('./RuntimeToolDecision'))})
    const requestId = 'runtime:' + runtime.turnId + ':edit'
    const label = 'Authorise these edits'
    const request = { type: 'permission_request', requestId, toolName: 'Edit', allowAlwaysLabel: label,
      input: { file_path: 'file.ts', old_string: 'old', new_string: 'new' } }
    event({ kind: 'approval.requested', requestId: 'edit', approval: { title: 'Edit file', kind: 'tool', options: [
      { id: 'once', label: 'OK', effect: 'allow-once' }, { id: 'always', label, effect: 'allow-always' },
      { id: 'no', label: 'No', effect: 'deny' },
    ] } })
    channel.receive(request)
    const draw = () => RuntimeToolDecision(view(RuntimeToolDecision))
    const row = draw()
    assert.match(JSON.stringify(row), /file.ts/)
    assert.deepEqual(find(row, 'DiffView').props.lines.map(line => line.text), ['old', 'new'])
    const always = row.props.children.flat(Infinity).find(child => child?.props?.title === label)
    assert.ok(always)
    channel.receive({ ...request, allowAlwaysLabel: null })
    always.props.onPress()
    assert.equal(sends.length, 0)
    assert.doesNotMatch(JSON.stringify(draw()), /Authorise these edits/)
    channel.receive(request)
    view(RuntimeToolDecision).respond('always')
    assert.deepEqual(sends, [{ type: 'permission_response', requestId, allowed: true, rule: 'always' }])
    channel.receive({ type: 'permission_resolved', requestId, permissionType: 'tool' })
    always.props.onPress()
    assert.equal(sends.length, 1)
  `)
})

test('the runtime card sends only one-shot decisions, unlocks on rejection, and retires old callbacks', () => {
  runChat(runtimeScenario + `
    const { RuntimeToolDecision } = require(${JSON.stringify(import.meta.resolve('./RuntimeToolDecision'))})
    const requestId = 'runtime:' + runtime.turnId + ':native'
    event({ kind: 'approval.requested', requestId: 'native', approval: {
      title: 'Apply patch', kind: 'tool', options: [
        { id: 'yes', label: 'Once', effect: 'allow-once' },
        { id: 'always', label: 'Always', effect: 'allow-always' },
        { id: 'no', label: 'No', effect: 'deny' },
      ],
    } })
    channel.receive({ type: 'permission_request', toolName: 'RuntimeTool', requestId, input: {}, description: 'Apply patch' })
    const card = () => view(RuntimeToolDecision)
    const decide = card().respond
    decide('allow')
    assert.deepEqual(sends, [{ type: 'permission_response', requestId, allowed: true }])
    assert.ok(card().waiting)
    const failure = { type: 'error', requestId, permissionType: 'tool', message: 'Sync', code: 'RUNTIME_APPROVAL_SYNC_REQUIRED' }
    channel.receive({ ...failure, approvalOutcome: 'rejected' })
    assert.ok(!card().waiting)
    card().respond('deny')
    assert.deepEqual(sends[1], { type: 'permission_response', requestId, allowed: false })
    channel.receive({ ...failure, approvalOutcome: 'uncertain' })
    assert.ok(card().waiting)
    channel.receive({ type: 'permission_resolved', permissionType: 'tool', requestId })
    decide('allow')
    assert.equal(sends.length, 2)
    assert.ok(composer())
  `, 'android')
})

const editScenario = `
  host.auth = 'remote'
  const writes = []
  const target = { targetUserMessageId: 'user-1' }
  const result = { target, conversation: { messagesRemoved: 2, removedMessageIds: ['user-1', 'reply'] }, mode: 'conversation' }
  let execute = async () => result
  client = {
    host,
    async get() { return { id: 'computer-lifecycle', title: 'Fixture' } },
    async post(path, body) {
      if (body.dryRun) return result
      writes.push({ path, body })
      return execute()
    },
  }
  items = [{ id: 'user-1:0', sourceMessageId: 'user-1', type: 'user', text: 'original', editableText: 'original' }]
  await flushEffects()
  const box = composer()
  box.onDraft('unrelated draft')
  box.onAttachments([{ id: 'file', type: 'file', name: 'notes', bytes: 1 }])
  box.onReferences([computerUseReference])
  const list = view('FlatList')
  list.renderItem({ item: list.data[0] }).props.onLongPress(items[0], {})
  view('MessageMenu').onAction('edit')
  await Bun.sleep(0)
  const editor = () => view('EditResendSheet')
  assert.equal(editor().visible, true)
  function checkDraft() {
    assert.equal(composer().draft, 'unrelated draft')
    assert.equal(composer().attachments[0].id, 'file')
    assert.equal(composer().references[0].id, 'computer-use')
  }
`

test.each(['remote', 'lan'])('an oversized encoded %s edit makes zero destructive rewind requests', auth => {
  runChat(editScenario + `
    host.auth = ${JSON.stringify(auth)}
    const edit = '"'.repeat(host.auth === 'remote' ? 524288 : 4194304)
    editor().onChange(edit)
    editor().onConfirm()
    await Bun.sleep(0)
    assert.equal(writes.length, 0)
    assert.match(editor().error, host.auth === 'remote' ? /1 MB/ : /8 MB/)
    assert.equal(editor().value, edit)
    checkDraft()
    assert.equal(sends.length, 0)
    editor().onChange('corrected')
    editor().onConfirm()
    await Bun.sleep(0)
    assert.equal(writes.length, 1)
  `, 'android')
})

test('changing the selected record or connection invalidates an edit before rewind', () => {
  runChat(editScenario + `
    const original = items[0]
    items = [{ ...original, editableText: 'changed since preview' }]
    editor().onConfirm()
    await Bun.sleep(0)
    assert.equal(writes.length, 0)
    items = [original]
    client = { ...client }
    editor().onConfirm()
    await Bun.sleep(0)
    assert.equal(writes.length, 0)
    checkDraft()
  `, 'android')
})

test('unknown or mismatched rewind receipts keep the edit and cannot trigger another write', () => {
  for (const response of [
    "throw new Error('timeout')",
    "return { ...result, target: { targetUserMessageId: 'other' } }",
    "return { ...result, conversation: { messagesRemoved: 1, removedMessageIds: ['other'] } }",
    'return undefined',
  ]) {
    runChat(editScenario + `
      execute = async () => { ${response} }
      editor().onChange('edit')
      const confirm = editor().onConfirm
      confirm()
      confirm()
      await Bun.sleep(0)
      assert.equal(writes.length, 1)
      assert.equal(editor().visible, true)
      assert.equal(editor().value, 'edit')
      assert.equal(editor().disabled, true)
      assert.ok(editor().error)
      confirm()
      items = []
      accepted = true
      await flushEffects()
      await flushEffects()
      assert.equal(connections, 2, 'the old history controller must be replaced even when the receipt is lost')
      editor().onConfirm()
      await Bun.sleep(0)
      assert.equal(writes.length, 1)
      assert.equal(sends.length, 0)
      checkDraft()
    `, 'android')
  }
})

test('only a matching rewind followed by refreshed history sends the edited message once', () => {
  runChat(editScenario + `
    accepted = true
    editor().onChange('  replacement  ')
    editor().onConfirm()
    await Bun.sleep(0)
    assert.deepEqual(writes, [{
      path: '/api/sessions/computer-lifecycle/rewind',
      body: { targetUserMessageId: 'user-1', expectedContent: 'original', mode: 'conversation' },
    }])
    assert.equal(sends.length, 0)
    items = []
    await flushEffects()
    await flushEffects()
    await flushEffects()
    assert.deepEqual(sends, [{ type: 'user_message', content: 'replacement' }])
    assert.equal(editor().visible, false)
    checkDraft()
  `, 'android')
})

test('resync with a stale target, switched client or failed socket leaves the edit available', () => {
  for (const scenario of ['stale', 'switched', 'offline', 'cancel']) {
    runChat(editScenario + `
      const scenario = ${JSON.stringify(scenario)}
      accepted = scenario !== 'offline'
      editor().onChange('replacement')
      editor().onConfirm()
      await Bun.sleep(0)
      if (scenario !== 'stale') items = []
      if (scenario === 'switched') client = { ...client }
      if (scenario === 'cancel') editor().onClose()
      await flushEffects()
      await flushEffects()
      await flushEffects()
      assert.equal(writes.length, 1)
      assert.equal(sends.length, scenario === 'offline' ? 1 : 0)
      if (scenario !== 'cancel') {
        assert.equal(editor().visible, true)
        assert.equal(editor().value, 'replacement')
        assert.ok(editor().error)
      }
      checkDraft()
    `, 'android')
  }
})
