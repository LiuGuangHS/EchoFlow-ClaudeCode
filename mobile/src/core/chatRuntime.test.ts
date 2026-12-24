import { expect, test } from 'bun:test'
import { chatReducer, createChatState, parseServerEvent } from './chat'
import { acceptsRuntimeResponse, notificationPermissionResponse, runtimeChoices } from './chatActions'

const runtime = {
  sessionId: 'session', runId: 'run', turnId: '00000000-0000-4000-8000-000000000001',
  eventId: 'fixture', seq: 1, at: 100, source: 'engine', origin: 'user',
}
const turn = (patch: object) => ({ type: 'runtime_turn', runtime: { ...runtime, ...patch } })
const task = (subtype: string, data: object) => ({
  type: 'system_notification', subtype, data: { task_id: 'first', ...data },
})
const completed = { type: 'message_complete', usageScope: 'unavailable', usage: { input_tokens: 0, output_tokens: 0 } }

function receive(...frames: unknown[]) {
  let state = createChatState('session')
  for (const frame of frames) {
    const event = parseServerEvent(JSON.stringify(frame))
    if (event) state = chatReducer(state, event)
  }
  return state
}

test('browser snapshots belong to this session, retain no screenshots and clear on withdrawal', () => {
  const tab = {
    hostId: 'local', sessionId: 'session', turnId: 'turn', messageId: 'm', runId: 'run', tabId: 't',
    sequence: 1, revision: 1, timestamp: 12, state: 'active', action: 'open', driver: 'builtin',
  } as const
  const frame = (activities: unknown[]) => ({ type: 'browser_activity', sessionId: 'session', activities })
  const first = frame([{ ...tab, image: 'YWJj', text: 'private' }, { ...tab, sessionId: 'other' }])
  expect(receive(first, { ...frame([]), sessionId: 'other' }).browserTabs).toEqual([tab])
  expect(receive(first, frame([])).browserTabs).toEqual([])
  expect(receive().browserTabs).toBeUndefined()
})

test('AGY separates live context, currency and session totals from unavailable turn usage', () => {
  const state = receive(
    turn({ kind: 'usage', contextUsed: 80, contextSize: 100, cost: { amount: 0.43, currency: 'EUR' } }),
    turn({ kind: 'turn.completed', seq: 2, reason: 'end_turn', sessionUsage: { inputTokens: 255, outputTokens: 60 } }),
    completed,
    turn({ kind: 'usage', contextUsed: 99, contextSize: 100 }),
    turn({ kind: 'usage', seq: 3, sessionId: 'elsewhere', contextUsed: 1, contextSize: 2 }),
  )
  expect(state.usage).toBeUndefined()
  expect(state.usageRevision).toBe(1)
  expect(state).toMatchObject({ runtimeUsage: {
    contextUsed: 80, contextSize: 100, cost: { amount: 0.43, currency: 'EUR' },
    sessionUsage: { inputTokens: 255, outputTokens: 60 },
  } })
})

test('a reconnect snapshot wins over older frames and a new runtime never inherits old totals', () => {
  const snapshot = { type: 'antigravity_session', state: 'active', snapshot: {
    runId: 'run', seq: 24, contextUsed: 0, contextSize: 65536, sessionUsage: { inputTokens: 4, outputTokens: 6 },
  } }
  expect(receive(snapshot, turn({ kind: 'usage', seq: 20, contextUsed: 120, contextSize: 500 })))
    .toMatchObject({ runtimeUsage: { contextUsed: 0, contextSize: 65536 } })
  const next = receive(snapshot, turn({ kind: 'usage', runId: 'new', seq: 2, contextUsed: 1, contextSize: 20 }),
    turn({ kind: 'usage', seq: 25, contextUsed: 19, contextSize: 20 }))
  expect(next).toMatchObject({ runtimeUsage: { runId: 'new', contextUsed: 1 } })
  expect(next).not.toHaveProperty('runtimeUsage.sessionUsage')
  expect(receive(turn({ kind: 'usage', contextUsed: -1, contextSize: 0, cost: { amount: 2, currency: 'bad' } })))
    .not.toHaveProperty('runtimeUsage.cost')
})

test('assistant transcript identities follow content_start for text and tool blocks and never leak to the next response', () => {
  const state = receive(
    { type: 'content_start', blockType: 'text', messageUuid: 'first' }, { type: 'content_delta', text: 'hello' },
    { type: 'content_start', blockType: 'tool_use', messageUuid: 'second', toolUseId: 'a', toolName: 'Read' },
    { type: 'tool_use_complete', toolUseId: 'a', toolName: 'Read', input: {} },
    { type: 'content_start', blockType: 'text' }, { type: 'content_delta', text: 'hello' },
  )
  expect(state.items.map(item => item.sourceMessageId)).toEqual(['first', 'second', undefined])
})

test('projected runtime tools use one-shot responses and only the exact unambiguous persistent offer', () => {
  const requestId = 'runtime:' + runtime.turnId + ':test'
  const always = { id: 'a', label: 'Allow in this folder', effect: 'allow-always' }
  const once = { id: 'b', label: 'Once', effect: 'allow-once' }
  const deny = { id: 'c', label: 'Deny', effect: 'deny' }
  const offer = (options: unknown[]) => turn({ kind: 'approval.requested', requestId: 'test', toolUseId: 'one',
    approval: { title: 'Read', kind: 'tool', options } })
  const card = { type: 'permission_request', requestId, toolUseId: 'one', input: { file_path: 'doc' }, allowAlwaysLabel: always.label }
  const reply = { type: 'permission_response', requestId, allowed: true, rule: 'always' } as const
  for (const toolName of ['Edit', 'Write', 'Bash', 'Read', 'Agent', 'RuntimeTool']) {
    const state = receive(offer([once, always, deny]), { ...card, toolName })
    const request = state.permissions[0]!
    expect(runtimeChoices(state, request)?.alwaysLabel).toBe(always.label)
    expect(acceptsRuntimeResponse(state, request, reply)).toBe(true)
    expect(acceptsRuntimeResponse(state, request, { ...reply, allowed: false })).toBe(false)
    expect(acceptsRuntimeResponse(state, request, { ...reply, updatedInput: {} })).toBe(false)
    expect(notificationPermissionResponse(state, 'always', requestId)).toBeNull()
    expect(notificationPermissionResponse(state, 'allow', requestId)).toEqual({ type: 'permission_response', requestId, allowed: true })
    expect(notificationPermissionResponse(state, 'deny', requestId)).toEqual({ type: 'permission_response', requestId, allowed: false })
    for (const allowAlwaysLabel of [null, '', '  ', 123, undefined, 'another']) {
      const changed = receive(offer([once, always]), { ...card, toolName, allowAlwaysLabel })
      expect(acceptsRuntimeResponse(changed, changed.permissions[0]!, reply)).toBe(false)
    }
  }
  const ambiguous = receive(offer([once, once, always, always]), { ...card, toolName: 'Read' })
  expect(acceptsRuntimeResponse(ambiguous, ambiguous.permissions[0]!, reply)).toBe(false)
  expect(notificationPermissionResponse(ambiguous, 'allow', requestId)).toBeNull()
  const wrongTool = receive(offer([once, always]), { ...card, toolName: 'Bash', toolUseId: 'other' })
  expect(notificationPermissionResponse(wrongTool, 'allow', requestId)).toBeNull()
})

test('the last completed turn keeps actual timing and clears it on an untimed completion', () => {
  const timing = { duration_ms: 6000, duration_api_ms: 3000, ttft_ms: 800, decode_ms: 2200 }
  const first = { type: 'message_complete', usage: { input_tokens: 20, output_tokens: 44 }, timing }
  expect(receive(first)).toMatchObject({ timing })
  expect(receive(first, completed).timing).toBeUndefined()
})

test('plans, titles and native commands take the current run only and handle an explicit empty catalog', () => {
  const plan = [{ content: 'Inspect', status: 'pending' }]
  const commands = [{ name: 'search', description: 'Find', argumentHint: 'path' }]
  const init = { type: 'antigravity_session', state: 'active', snapshot: { runId: 'run', seq: 2, planId: 'p', plan, commands } }
  const remove = turn({ kind: 'plan', seq: 3, planId: 'old', removed: true, plan: [] })
  const state = receive(init, remove, turn({ kind: 'commands.changed', origin: 'engine', commands: [], seq: 4 }),
    turn({ kind: 'session.title', title: 'Current', seq: 5 }),
    turn({ kind: 'session.title', title: 'Old', seq: 3 }),
    turn({ kind: 'session.title', sessionId: 'other', title: 'Another', seq: 6 }))
  expect(state).toMatchObject({ runtimeCommands: [], runtimePlan: plan, runtimePlanId: 'p', title: 'Current' })
  expect(state.turnActive).toBe(false)
  const removed = receive(init, turn({ kind: 'plan', seq: 3, planId: 'p', plan: [], removed: true }))
  expect(removed.runtimePlan).toBeUndefined()
  expect(removed.runtimeCommands).toEqual(commands)
})

test('AGY model attribution and approvals cannot follow a replaced runtime', () => {
  const active = { type: 'antigravity_session', state: 'active', modelId: 'agy', snapshot: { runId: 'run', seq: 1 } }
  const old = { type: 'runtime_config_applied', providerId: 'old', modelId: 'old-model' }
  const message = receive(old, active, { type: 'content_start', blockType: 'text' }, { type: 'content_delta', text: 'hi' })
  expect(message.items.at(-1)?.model).toBe('agy')
  const requestId = 'runtime:' + runtime.turnId + ':one'
  const offer = turn({ kind: 'approval.requested', requestId: 'one', seq: 2,
    approval: { title: 'Read', kind: 'tool', options: [{ id: 'yes', effect: 'allow-once', label: 'Allow' }] } })
  const request = { type: 'permission_request', requestId, toolName: 'RuntimeTool', input: {} }
  const changed = receive(active, offer, request, { ...active, snapshot: { runId: 'new', seq: 0 } })
  expect(notificationPermissionResponse(changed, 'allow', requestId)).toBeNull()
})

test('AGY capabilities are scoped to the run and malformed settings never enable controls', () => {
  const snapshot = { runId: 'run', seq: 2, configuration: { revision: 'v1', permissionModes: ['plan', 'unknown'],
    effort: { current: 'low', options: [{ value: 'med', name: 'Medium' }, null, { value: 'bad' }] } } }
  const active = { type: 'antigravity_session', state: 'active', canConfigure: true, image: true, snapshot }
  expect(receive(active).antigravity).toMatchObject({ canConfigure: true, image: true, configuration: {
    permissionModes: ['plan'], effort: { current: 'low', options: [{ value: 'med', name: 'Medium' }] },
  } })
  expect(receive({ ...active, canConfigure: 'true' }).antigravity?.canConfigure).toBe(false)
  expect(receive(active, turn({ kind: 'usage', runId: 'new' })).antigravity?.canConfigure).toBe(false)
  expect(receive(active, { type: 'runtime_config_applied', providerId: null, modelId: 'claude' }).antigravity).toBeUndefined()
})

test('a worker completing a workflow cannot remove the same task id still running under another owner', () => {
  const state = receive(
    task('task_started', { workflow_run_id: 'wf', owner_agent_id: 'child-a' }),
    task('task_started', { workflow_run_id: 'wf', owner_agent_id: 'child-b' }),
    task('task_notification', { workflow_run_id: 'wf', owner_agent_id: 'child-a', status: 'completed' }),
  )
  expect(state.backgroundTaskIds).toEqual(['first'])
})

test('a leader completion leaves pending worker decisions until their owner settles them', () => {
  const tool = { type: 'permission_request', requestId: 'worker', toolName: 'Read', input: {} }
  const computer = {
    type: 'computer_use_permission_request', requestId: 'worker',
    request: { requestId: 'worker', reason: 'check', apps: [], requestedFlags: {}, screenshotFiltering: 'native' },
  }
  const state = receive(tool, computer, completed, { type: 'permission_resolved', requestId: 'worker', permissionType: 'tool' })
  expect(state).toMatchObject({ turnActive: false, status: 'permission_pending', permissions: [], computerUsePermissions: [computer] })
  expect(chatReducer(state, { type: 'permission_requests_snapshot', turnActive: false, computerUseRequestIds: [] }))
    .toMatchObject({ status: 'idle', computerUsePermissions: [] })
})

test('runtime notification actions respect the exact turn and offered one-shot effects', () => {
  const requestId = 'runtime:' + runtime.turnId + ':native'
  const tool = { type: 'permission_request', requestId, toolName: 'RuntimeTool', input: { title: 'Apply' } }
  const options = [
    { id: 'persist', label: 'Always', effect: 'allow-always' },
    { id: 'block', label: 'Block', effect: 'deny' },
  ]
  const offered = turn({ kind: 'approval.requested', requestId: 'native', approval: { kind: 'tool', title: 'Apply', options } })
  const state = receive(offered, tool)
  expect(notificationPermissionResponse(state, 'allow', requestId)).toBeNull()
  expect(notificationPermissionResponse(state, 'deny', requestId)).toEqual({ type: 'permission_response', requestId, allowed: false })
  expect(notificationPermissionResponse(receive(offered, { ...tool, requestId: requestId + '2' }), 'deny', requestId + '2')).toBeNull()
  const other = receive(offered, tool, { type: 'permission_resolved', permissionType: 'tool', requestId, allowed: false })
  expect(notificationPermissionResponse(other, 'deny', requestId)).toBeNull()
})

test('workflow progress is keyed by attempt, never resurrected by late progress or the old terminal', () => {
  const start = task('task_started', { workflow_name: 'Audit', workflow_run_id: 'wf_1' })
  const agent = { type: 'workflow_agent', index: 1, label: 'Review', state: 'start', phaseIndex: 1 }
  const progress = task('task_progress', { workflow_progress: [agent, { ...agent, state: 'done' }] })
  const terminal = task('task_notification', { status: 'failed', summary: 'Timed out' })
  const state = receive(start, progress, terminal, progress)
  expect(state.items).toHaveLength(0)
  expect(state).toMatchObject({ workflowRuns: [{
    runId: 'wf_1', taskId: 'first', name: 'Audit', status: 'failed', error: 'Timed out',
    progress: [{ index: 1, state: 'done' }],
  }] })
  const resumed = receive(start, progress, task('task_started', {
    workflow_name: 'Audit', workflow_run_id: 'wf_1', task_id: 'second',
  }), task('task_notification', { workflow_run_id: 'wf_1', status: 'failed' }))
  expect(resumed).toMatchObject({ workflowRuns: [{ taskId: 'second', status: 'running', progress: [] }] })
  expect(resumed.backgroundTaskIds).toEqual(['second'])
})
