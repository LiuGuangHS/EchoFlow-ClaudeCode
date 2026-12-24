import { expect, test } from 'bun:test'
import { loadWorkflowHistory, mergeWorkflowHistory, parseWorkflowHistory, workflowEvent, workflowNotifications, type ChatWorkflow } from './chatWorkflows'
import { chatReducer, createChatState } from './chat'
import { ApiClient } from './client'

const first = {
  taskId: 't1', runId: 'wf_1', workflowName: 'Review', status: 'completed', startedAt: 120,
  agents: [{ agentId: 'a', agentIndex: 1, state: 'done', label: 'Sidecar', phaseIndex: 2, phaseTitle: 'Map' }],
}

test('durable workflow steps link to the exact sidecar transcript, rejecting ambiguous indexes or invalid ids', () => {
  const progress = [{ type: 'workflow_agent', index: 1, label: 'Verify', state: 'done' }]
  const [history] = parseWorkflowHistory({ runs: [{ ...first, progress }] })
  expect(history!.progress[0]).toMatchObject({ label: 'Verify', agentId: 'a' })
  const [live] = mergeWorkflowHistory([{ ...history!, progress: [{ type: 'workflow_agent', index: 1, label: 'Verify', state: 'done' }] }], [history!])
  expect(live!.progress[0]).toMatchObject({ agentId: 'a' })
  for (const agents of [[{ ...first.agents[0], agentId: '../bad' }], [...first.agents, { ...first.agents[0], agentId: 'b' }]]) {
    const [run] = parseWorkflowHistory({ runs: [{ ...first, progress, agents }] })
    expect(run!.progress[0]).not.toHaveProperty('agentId')
  }
})

test('paired remote hosts use the read-only session projection without opening global workflow history', async () => {
  const paths: string[] = []
  const client = new ApiClient({
    id: 'fixture', name: 'Fixture', auth: 'remote', url: 'https://fixture.example',
  }, 'native_' + 'f'.repeat(43), {
    async fetch(url) {
      paths.push(new URL(url).pathname)
      return { status: 200, ok: true, redirected: false, url, text: async () => JSON.stringify({ runs: [first] }) }
    },
  })
  expect(await loadWorkflowHistory(client, 's1', new AbortController().signal)).toHaveLength(1)
  expect(paths).toEqual(['/api/sessions/s1/workflows'])
})

test('session history reopens persisted workflows and uses sidecars only when a durable agent snapshot is missing', async () => {
  const signal = new AbortController().signal
  const client = {
    host: { id: 'fixture', name: 'Fixture', auth: 'lan' as const, url: 'http://127.0.0.1:12345' },
    async get<T>(path: string, options?: { signal?: AbortSignal }) {
      expect(path).toBe('/api/workflows/session-runs/a%2Fb')
      expect(options?.signal).toBe(signal)
      return { runs: [
        { ...first, progress: [
          { type: 'workflow_phase', index: 1, title: 'Verify' },
          { type: 'workflow_agent', index: 1, label: 'Check', state: 'done', phaseIndex: 1, promptPreview: 'private' },
        ] },
        { ...first, status: 'running' },
        { ...first, ownerAgentId: 'child' },
        { taskId: 'broken' },
      ] } as T
    },
  }
  const runs = await loadWorkflowHistory(client, 'a/b', signal)
  expect(runs).toHaveLength(2)
  expect(runs[0].status).toBe('completed')
  expect(runs[0].progress).toMatchObject([{ title: 'Verify' }, { label: 'Check', state: 'done' }])
  expect(JSON.stringify(runs)).not.toContain('private')
  expect(runs[1].progress).toMatchObject([{ label: 'Sidecar', phaseTitle: 'Map', index: 1 }])
  expect(() => parseWorkflowHistory({})).toThrow()
})

test('a terminal history result beats stale progress without reviving a previous attempt', () => {
  const saved = parseWorkflowHistory({ runs: [first] })
  const current = workflowEvent([], 'task_started', { task_id: 't1', workflow_run_id: 'wf_1' })
  expect(mergeWorkflowHistory(current, saved)).toMatchObject([{ name: 'Review', status: 'completed' }])
  const next = workflowEvent(current, 'task_started', { task_id: 't2', workflow_run_id: 'wf_1' })
  expect(mergeWorkflowHistory(next, saved)).toMatchObject([{ taskId: 't2', progress: [], status: 'running' }])
  const ended = workflowEvent(next, 'task_notification', { taskId: 't2', status: 'stopped', summary: 'Cancelled' })
  expect(mergeWorkflowHistory(ended, saved)).toMatchObject([{ taskId: 't2', status: 'stopped', error: 'Cancelled' }])
})

test('after a disconnected resume a newer reconstructed attempt replaces the previous terminal', () => {
  const prior = parseWorkflowHistory({ runs: [first] })
  const restored = parseWorkflowHistory({ runs: [{ ...first, taskId: 't2', startedAt: 456, status: 'running' }] })
  expect(mergeWorkflowHistory(prior, restored)).toMatchObject([{ taskId: 't2', status: 'running' }])
  const active = chatReducer(createChatState('session'), {
    type: 'system_notification', subtype: 'task_started', data: { task_id: 't1', workflow_run_id: 'wf_1' },
  })
  const reconnected = chatReducer(active, { type: 'connected', sessionId: 'session' })
  expect(mergeWorkflowHistory(reconnected.workflowRuns!, restored)).toMatchObject([{ taskId: 't2', status: 'running' }])
})

test('an old phone history page preserves the last terminal per owner and excludes unrelated task files', () => {
  const notices = [
    { taskId: 't0', workflowRunId: 'wf_1', status: 'failed', outputFile: '/private' },
    { taskId: 't1', workflowRunId: 'wf_1', status: 'completed', result: 'pass', outputFile: '/private' },
    { taskId: 't1', workflowRunId: 'wf_1', status: 'failed', ownerAgentId: 'member', summary: 'closed' },
    { taskId: 'background', status: 'completed' },
  ]
  const cached = workflowNotifications(notices)
  expect(cached).toMatchObject([{ ownerAgentId: 'member', error: 'closed' }, { taskId: 't1', result: 'pass' }])
  expect(JSON.stringify(cached)).not.toContain('/private')
  const runs = mergeWorkflowHistory(parseWorkflowHistory({ runs: [first] }), cached)
  expect(runs).toHaveLength(2)
  expect(runs[0]).toMatchObject({ name: 'Review', result: 'pass' })
})

test('owner collisions and malformed task frames never settle another worker', () => {
  const start = { task_id: 'job', workflow_run_id: 'wf', workflow_name: 'Review' }
  let runs = workflowEvent([], 'task_started', { ...start, owner_agent_id: 'a' })
  runs = workflowEvent(runs, 'task_started', { ...start, owner_agent_id: 'b' })
  expect(runs).toHaveLength(2)
  expect(workflowEvent(runs, 'task_notification', { ...start, status: 'completed' })).toBe(runs)
  expect(workflowEvent(runs, 'task_notification', { ...start, owner_agent_id: 'b', status: 'failed' }))
    .toMatchObject([{ ownerAgentId: 'b', status: 'failed' }, { ownerAgentId: 'a', status: 'running' }])
  expect(workflowEvent(runs, 'task_progress', { task_id: 'not-a-workflow' })).toBe(runs)
})

test('workflow archive and progress stay bounded while thousands of updates overwrite one agent in place', () => {
  let runs: ChatWorkflow[] = []
  for (let n = 0; n < 85; n++) {
    runs = workflowEvent(runs, 'task_started', { task_id: 'task' + n, workflow_run_id: 'wf' + n })
  }
  expect(runs).toHaveLength(50)
  expect(runs[0].taskId).toBe('task84')
  const progress = Array.from({ length: 1000 }, (_, index) => ({
    type: 'workflow_agent', index, label: 'Worker', state: 'progress',
  }))
  const last = { ...progress[999], state: 'done' }
  runs = workflowEvent(runs, 'task_progress', {
    task_id: 'task84', workflow_progress: [...progress, last, ...Array(2000).fill(progress[999])],
  })
  expect(runs[0].progress).toHaveLength(500)
  expect(runs[0].progress.at(-1)).toMatchObject({ state: 'done' })
})
