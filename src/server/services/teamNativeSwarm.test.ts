import { afterEach, beforeEach, expect, test } from 'bun:test'
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { sessionService } from './sessionService.js'
import { emitRuntimeTurnEvent, emitSessionTurnEvent } from './sessionTurnEvents.js'
import { TeamService } from './teamService.js'
import { TeamWatcher } from './teamWatcher.js'
import type { ServerMessage } from '../ws/events.js'
import { handleTeamsApi } from '../api/teams.js'
import { createRuntimeHost } from '../runtime/controlPlane.js'
import { createAntigravityDriver } from '../runtime/dshDriver.js'
import { withAgentTeamRequest } from '../../../desktop/src/lib/agentTeamRequest.js'

let root: string
let sessionId: string
let watcher: TeamWatcher
let saved: NodeJS.ProcessEnv
let swarm: string
let log: string
const registered: Array<{ message: ServerMessage; owner?: string }> = []

test('only the explicit team request at the start of a local main turn asks the engine for Native Swarm', async () => {
  const { prepareNativeSwarmPrompt } = await import('./teamNativeSwarm.js')
  const text = 'Review both implementations.\n\nKeep the quoted <agent-team-request> tag.'
  const modelInput = withAgentTeamRequest(text)
  const prompt = prepareNativeSwarmPrompt(modelInput, true)
  expect(prompt).toContain('Native Swarm')
  expect(prompt.endsWith('\n\n' + text)).toBe(true)
  expect(prepareNativeSwarmPrompt(prompt, true)).toBe(prompt)
  for (const original of [text, 'Quoted\n' + modelInput, '<agent-team-request>custom</agent-team-request>']) {
    expect(prepareNativeSwarmPrompt(original, true)).toBe(original)
    expect(prepareNativeSwarmPrompt(original, false)).toBe(original)
  }
  expect(() => prepareNativeSwarmPrompt(modelInput, false)).toThrow('local')
})

beforeEach(async () => {
  saved = { ...process.env }
  root = await mkdtemp(join(tmpdir(), 'native-swarm-'))
  process.env.HOME = root
  process.env.CLAUDE_CONFIG_DIR = root
  delete process.env.GEMINI_HOME
  const created = await sessionService.createSession(root)
  sessionId = created.sessionId
  await sessionService.appendSessionMetadata(sessionId, { workDir: root, executionBinding: {
    schemaVersion: 1, engineId: 'antigravity', driverId: 'antigravity-acp', installationId: 'fixture',
    cwd: root, nativeSessionId: 'agy-1',
  } })
  const brain = join(root, '.gemini', 'antigravity-cli', 'brain')
  swarm = join(brain, 'agy-1', '.system_generated', 'swarm')
  log = join(brain, 'child-fixture', '.system_generated', 'logs')
  await mkdir(swarm, { recursive: true })
  await mkdir(log, { recursive: true })
  await writeFile(join(swarm, 'swarm.json'), JSON.stringify({ version: 1, swarm_id: 'agy-1', created_at: '2026-06-01T12:00:00Z' }))
  await writeFile(join(swarm, 'members.json'), JSON.stringify({ title: 'Read results', members: {
    coordinator: { role: 'coordinator', phase: 'RUNNING', wake_mode: 'mentions', conversation_id: 'agy-1' },
    review: { role: 'worker', phase: 'RUNNING', wake_mode: 'working', conversation_id: 'child-fixture', applied_model: 'chosen' },
    build: { role: 'worker', phase: 'WAITING_ON_A_PEER', conversation_id: 'waiting' },
  } }))
  const post = JSON.stringify({ seq: 1, agent: 'coordinator', text: '@review @build Read results', request_id: 'handoff-01', time: '2026-06-01T12:00:01Z' })
  await writeFile(join(swarm, 'board.jsonl'), [post, post, ''].join('\n'))
  await writeFile(join(swarm, 'plan.json'), JSON.stringify({ tasks: { review: 'Review', build: { title: 'Build', depends_on: ['review'] } } }))
  await writeFile(join(log, 'transcript.jsonl'), JSON.stringify({
    source: 'MODEL', step_index: 1, type: 'PLANNER_RESPONSE', content: 'initial', created_at: '2026-06-01T12:00:00Z',
  }) + '\n')
  registered.length = 0
  watcher = new TeamWatcher((message, owner) => registered.push({ message, owner }))
  watcher.start(60_000)
  await watcher.checkNow()
})
afterEach(async () => {
  emitSessionTurnEvent({ type: 'deleted', sessionId })
  await watcher?.stopAndWait()
  for (const key of ['HOME', 'CLAUDE_CONFIG_DIR', 'GEMINI_HOME']) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  await rm(root, { recursive: true, force: true })
})

test('a real ACP fixture cancellation drains the outstanding permission and only the acknowledged turn stops the swarm', async () => {
  const host = createRuntimeHost({ onTurnEvent: emitRuntimeTurnEvent })
  host.registerDriver(createAntigravityDriver({
    resolveCommand: installation => [process.execPath, installation.executablePath, 'acp', '--stdio'],
  }))
  const calls = join(root, 'calls')
  const url = `/api/teams/session/${sessionId}/workbench`
  try {
    await host.connect({
      installation: {
        engineId: 'antigravity', driverId: 'antigravity-acp', installationId: 'fixture',
        distribution: 'custom', location: { kind: 'local' }, version: null,
        executablePath: join(import.meta.dir, '../runtime/__fixtures__/fixtureAcpAgent.ts'),
      },
      cwd: root, env: { FIXTURE_CALLS_MARKER: calls, FIXTURE_AGENT_CAPABILITIES: JSON.stringify({
        sessionCapabilities: { resume: {}, close: {} },
      }) },
    })
    await host.resumeSession({ sessionId, installationId: 'fixture', cwd: root, nativeSessionId: 'agy-1' })
    const kinds: string[] = []
    for await (const event of host.send(sessionId, { text: 'stop-tools' })) {
      kinds.push(event.kind)
      if (event.kind !== 'approval.requested') continue
      await watcher.checkNow()
      const pending = (await get(url)).data.snapshots.at(-1)
      const [approval] = host.pendingApprovals(sessionId)
      expect(pending.native.pendingApprovalIds).toEqual([`runtime:${approval!.turnId}:${event.request.requestId}`])
      expect(pending.team.activeMemberCount).toBe(1)
      const stopping = host.interrupt(sessionId)
      await expect(host.respondApproval(sessionId, event.request.requestId, 'allow')).rejects.toThrow()
      expect((await stopping).status).toBe('cancelled')
    }
    expect(kinds.indexOf('approval.requested')).toBeGreaterThan(-1)
    expect(kinds.indexOf('approval.resolved')).toBeGreaterThan(kinds.indexOf('approval.requested'))
    expect(kinds.indexOf('turn.completed')).toBeGreaterThan(kinds.indexOf('approval.resolved'))
    expect(host.pendingApprovals(sessionId)).toEqual([])
    expect((await host.interrupt(sessionId)).status).toBe('not-running')
    await watcher.checkNow()
    const terminal = (await get(url)).data.snapshots.at(-1)
    expect(terminal.native).toMatchObject({ state: 'stopped', pendingApprovalIds: [] })
    expect(terminal.team.activeMemberCount).toBe(0)
    expect((await get('/api/teams')).data.teams).toContainEqual(expect.objectContaining({ name: terminal.team.name, activeMemberCount: 0 }))
    await host.closeSession(sessionId, true)
    expect(host.hasSession(sessionId)).toBe(false)
    expect((await readFile(calls, 'utf8')).split('\n').filter(row => row.includes('session/prompt'))).toHaveLength(1)
  } finally { await host.close() }
}, 20_000)

test('an orphaned native approval survives re-opening, while host retirement by itself cannot confirm engine cancellation', async () => {
  const event = { sessionId, runId: 'old', source: 'engine' as const, at: Date.now(), eventId: 'event', seq: 1 }
  emitRuntimeTurnEvent({ ...event, kind: 'approval.requested', request: {
    requestId: 'req', kind: 'tool', title: 'Read', details: {}, options: [], native: {},
  } }, 'turn', 'user')
  await watcher.checkNow()
  const reopened = await new TeamService().getWorkbenchForSession(sessionId)
  expect(reopened?.snapshots.at(-1)?.native).toEqual({ state: 'unknown', pendingApprovalIds: ['runtime:turn:req'] })
  emitRuntimeTurnEvent({ ...event, seq: 2, source: 'echoflow', kind: 'turn.completed', reason: 'cancelled', native: null }, 'turn', 'user')
  await watcher.checkNow()
  const latest = (await get(`/api/teams/session/${sessionId}/workbench`)).data.snapshots.at(-1)
  expect(latest.native).toMatchObject({ state: 'unknown', pendingApprovalIds: [] })
  expect(latest.team.members[1].activity).toBe('unknown')
})

async function get(path: string) {
  const url = new URL(path, 'http://127.0.0.1')
  const res = await handleTeamsApi(new Request(url), url, url.pathname.slice(1).split('/'))
  return { status: res.status, data: await res.json() as any }
}

test('bound Native Swarm joins the workbench and member transcript, then the runtime terminal event settles only its own approvals', async () => {
  const original = await readFile(join(swarm, 'members.json'), 'utf8')
  const url = `/api/teams/session/${sessionId}/workbench`
  const initial = await get(url)
  expect(initial.status).toBe(200)
  const frame = initial.data.snapshots.at(-1)
  expect(frame.team.members).toMatchObject([
    { name: 'coordinator', activity: 'idle' }, { name: 'review', activity: 'active', model: 'chosen' }, { name: 'build', activity: 'idle' },
  ])
  expect(frame.messages).toMatchObject([{ id: 'handoff-01', recipients: ['review', 'build'] }])
  expect(frame.tasks).toMatchObject([{ id: 'review', blocks: ['build'] }, { id: 'build', blockedBy: ['review'] }])
  const team = `/api/teams/${frame.team.name}`
  const member = `${team}/members/${encodeURIComponent(frame.team.members[1].agentId)}`
  const history = `${member}/transcript?incremental=true&leadSessionId=${sessionId}&incarnationId=${frame.team.incarnationId}`
  const first = (await get(history)).data
  expect(first.messages).toMatchObject([{ type: 'assistant', content: 'initial' }])
  await appendFile(join(log, 'transcript.jsonl'), JSON.stringify({ source: 'MODEL', step_index: 2, type: 'GENERIC', content: 'later' }) + '\n')
  const next = (await get(`${history}&cursor=${first.cursor}&signature=${first.signature}`)).data
  expect(next.messages).toMatchObject([{ content: 'later' }])
  expect((await get(history.replace(sessionId, 'not-the-lead'))).status).toBe(404)
  const event = { sessionId, runId: 'native-run', source: 'engine' as const, at: Date.now(), eventId: 'event', seq: 1 }
  emitRuntimeTurnEvent({ ...event, kind: 'approval.requested', request: {
    requestId: 'permission-1', kind: 'tool', title: 'Read', details: { private: 'hidden' }, options: [], native: {},
  } }, 'turn', 'user')
  await watcher.checkNow()
  const pending = (await get(`${team}/workbench`)).data
  expect(pending.native.pendingApprovalIds).toEqual(['runtime:turn:permission-1'])
  expect(JSON.stringify(pending)).not.toContain('hidden')
  emitSessionTurnEvent({ type: 'stopped', sessionId })
  expect((await get(`${team}/workbench`)).data.native.pendingApprovalIds).toHaveLength(1)
  emitRuntimeTurnEvent({ ...event, seq: 2, kind: 'turn.completed', reason: 'cancelled', native: null }, 'turn', 'user')
  await watcher.checkNow()
  const terminal = (await get(`${team}/workbench`)).data
  expect(terminal.native).toMatchObject({ state: 'stopped', pendingApprovalIds: [] })
  expect(terminal.team.activeMemberCount).toBe(0)
  expect(terminal.team.members.every((m: any) => m.activity === 'stopped')).toBe(true)
  const reopened = await new TeamService().getWorkbenchForSession(sessionId)
  expect(reopened?.snapshots.at(-1)?.team.activeMemberCount).toBe(0)
  expect(registered.some(({ message }) => message.type === 'team_created')).toBe(true)
  expect(registered.some(({ message }) => message.type === 'team_workbench_updated')).toBe(true)
  expect(registered.every(record => record.owner === sessionId)).toBe(true)
  expect(await readFile(join(swarm, 'members.json'), 'utf8')).toBe(original)
})
