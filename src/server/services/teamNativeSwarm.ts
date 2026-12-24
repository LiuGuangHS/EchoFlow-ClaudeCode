import { createHash } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { z } from 'zod/v4'
import { ApiError } from '../middleware/errorHandler.js'
import type { RuntimeTurnMessage } from '../ws/events.js'
import { readBoundedHistoryPage } from './boundedSessionHistory.js'
import type { SessionExecutionBinding } from './sessionExecutionBinding.js'
import type { TeamDetail, TeamMember, TeamWorkbenchMessage, TeamWorkbenchSnapshot } from './teamService.js'
import type { TaskInfo } from './taskService.js'

// The composer adds this exact block ahead of user content. Do the substitution
// before adding file contents, inherited history or reference excerpts.
const teamRequest = '<agent-team-request>\nUse an Agent Team for this request: create a team, split the goal below into tasks with clear owners, ' +
  'and coordinate the teammates until the goal is done.\n</agent-team-request>'
const swarmRequest = '<agent-team-request>\nUse Antigravity Native Swarm for this request. ' +
  'Coordinate the work in this session, assign clear owners and review their results. ' +
  'Use only the native capabilities available in this session. If Swarm is unavailable, say so and stop.\n</agent-team-request>'

export function prepareNativeSwarmPrompt(text: string, localMainSession: boolean): string {
  if (text !== teamRequest && !text.startsWith(teamRequest + '\n\n')) return text
  if (!localMainSession) throw ApiError.conflict('Native Swarm requires a local main session')
  return swarmRequest + text.slice(teamRequest.length)
}

const nativeId = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/)
const header = z.object({ version: z.literal(1), swarm_id: nativeId, created_at: z.string() })
const memberSchema = z.object({
  conversation_id: nativeId, role: z.string(), phase: z.string().optional(),
  killed: z.boolean().optional(), desired_state: z.string().optional(), wake_mode: z.string().optional(),
  applied_model: z.string().optional(), model: z.string().optional(),
})
const roster = z.object({ title: z.string().optional(), members: z.record(z.string().min(1), memberSchema) })
const boardPost = z.object({
  seq: z.number().int(), agent: z.string(), text: z.string(), time: z.string(),
  request_id: z.string().optional(), kind: z.string().optional(),
})
const task = z.object({
  id: z.union([z.string(), z.number()]).optional(), subject: z.string().optional(), title: z.string().optional(),
  description: z.string().optional(), owner: z.string().optional(), assignee: z.string().optional(), agent: z.string().optional(),
  blocks: z.array(z.string()).optional(), blockedBy: z.array(z.string()).optional(), blocked_by: z.array(z.string()).optional(),
  depends_on: z.array(z.string()).optional(), dependsOn: z.array(z.string()).optional(), status: z.string().optional(),
})
const plan = z.object({ tasks: z.union([z.array(task), z.record(z.string(), z.union([z.string(), task]))]).optional() })

export type NativeSwarmRuntime = {
  runId?: string
  seq: number
  state: 'observed' | 'running' | 'stopped' | 'unknown'
  approvals: Map<string, string>
  activeTurns: Set<string>
  closedTurns: Set<string>
  retiredRuns: Set<string>
}

export function newSwarmRuntime(): NativeSwarmRuntime {
  return { seq: 0, state: 'observed', approvals: new Map(), activeTurns: new Set(), closedTurns: new Set(), retiredRuns: new Set() }
}

/** RuntimeHost owns approval and cancellation. This projection never answers or starts a turn. */
export function observeSwarmTurn(runtime: NativeSwarmRuntime, event: RuntimeTurnMessage['runtime']) {
  if (runtime.retiredRuns.has(event.runId)) return
  if (runtime.runId !== event.runId) {
    if (runtime.runId) runtime.retiredRuns.add(runtime.runId)
    if (runtime.retiredRuns.size > 128) runtime.retiredRuns.delete(runtime.retiredRuns.values().next().value!)
    runtime.runId = event.runId
    runtime.seq = -1
    runtime.state = 'observed'
    runtime.approvals.clear()
    runtime.activeTurns.clear()
    runtime.closedTurns.clear()
  }
  if (event.seq <= runtime.seq || runtime.closedTurns.has(event.turnId)) return
  runtime.seq = event.seq
  const id = `runtime:${event.turnId}:${event.requestId}`
  if (event.kind === 'approval.requested' && event.requestId) runtime.approvals.set(id, event.turnId)
  if (event.kind === 'approval.resolved') runtime.approvals.delete(id)
  if (event.kind === 'turn.started' || (event.kind === 'session.state' && event.state === 'running') ||
      event.kind === 'approval.requested' || event.kind === 'tool.started') {
    runtime.activeTurns.add(event.turnId)
    runtime.state = 'running'
  }
  if (event.kind === 'turn.completed') {
    runtime.activeTurns.delete(event.turnId)
    runtime.closedTurns.add(event.turnId)
    if (runtime.closedTurns.size > 128) runtime.closedTurns.delete(runtime.closedTurns.values().next().value!)
    for (const [key, owner] of runtime.approvals) if (owner === event.turnId) runtime.approvals.delete(key)
    // RuntimeHost can retire a disconnected iterator without hearing from ACP.
    if (!runtime.activeTurns.size && !runtime.approvals.size) {
      if (event.source !== 'engine' || event.reason === 'error') runtime.state = 'unknown'
      else runtime.state = event.reason === 'cancelled' ? 'stopped' : 'observed'
    }
  }
  if (event.kind === 'engine.exited' || (event.kind === 'session.state' && event.state === 'closed')) {
    runtime.approvals.clear()
    runtime.activeTurns.clear()
    if (runtime.state !== 'stopped') runtime.state = 'unknown'
  }
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const isNativeSwarmName = (name: string) => /^native-swarm-[a-f0-9]{64}$/.test(name)

async function ownedFile(root: string, ...parts: string[]) {
  const file = resolve(root, ...parts)
  try {
    if (!file.startsWith(root + sep) || await realpath(file) !== file) throw ApiError.conflict('Invalid Native Swarm file identity')
    return file
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function readMetadata(file: string | null) {
  if (!file) return undefined
  const handle = await open(file, 'r')
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size > 2 * 1024 * 1024) throw new ApiError(413, 'Swarm metadata exceeds its budget', 'TEAM_SNAPSHOT_TOO_LARGE')
    const buffer = Buffer.alloc(before.size)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const after = await handle.stat()
    if (bytesRead !== before.size || after.size !== before.size || before.mtimeMs !== after.mtimeMs) throw ApiError.conflict('Swarm files changed')
    try { return JSON.parse(buffer.toString()) as unknown }
    catch { throw ApiError.conflict('Native Swarm metadata is incomplete') }
  } finally { await handle.close() }
}

function phaseOf(member: z.infer<typeof memberSchema>, state: NativeSwarmRuntime['state']): Pick<TeamMember, 'activity' | 'status'> {
  const phase = member.phase?.toUpperCase()
  if (phase === 'FAILED' || phase === 'ERROR') return { status: 'failed', activity: 'exited' }
  if (member.killed || member.desired_state === 'KILLED' || phase === 'KILLED' || phase === 'DONE' || phase === 'COMPLETED') {
    return { status: 'completed', activity: 'exited' }
  }
  if (state === 'stopped' || phase === 'STOPPED' || member.desired_state === 'STOPPED') return { status: 'idle', activity: 'stopped' }
  if (state === 'unknown') return { status: 'idle', activity: 'unknown' }
  if (phase === 'RUNNING' && ['mentions', 'all', 'anything'].includes(member.wake_mode ?? '')) return { status: 'idle', activity: 'idle' }
  if (['RUNNING', 'WORKING', 'STARTING', 'IN_REVIEW', 'REVIEW', 'REVIEWING'].includes(phase ?? '')) return { status: 'running', activity: 'active' }
  return { status: 'idle', activity: phase ? 'idle' : 'unknown' }
}

async function posts(file: string | null, names: Set<string>) {
  const messages = new Map<string, TeamWorkbenchMessage>()
  if (!file) return []
  const { entries } = await readBoundedHistoryPage(file)
  for (const { entry } of entries) {
    const parsed = boardPost.safeParse(entry)
    if (!parsed.success) continue
    const { seq, agent, text, time, request_id, kind } = parsed.data
    const mentions = new Set([...text.matchAll(/(?:^|\s)@([\p{L}\p{N}_-]+)/gu)].map(match => match[1]!))
    const recipients = [...names].filter(name => name !== agent && (mentions.has('all') || mentions.has(name)))
    const id = request_id || `post-${seq}`
    const direct = recipients.length === 1 && !mentions.has('all')
    messages.set(id, { id, from: agent, text, timestamp: time, recipients,
      to: direct ? recipients[0]! : '*', kind: agent === 'system' ? 'system' : direct ? 'direct' : 'broadcast',
      ...(kind ? { protocolType: kind } : {}),
    })
  }
  return [...messages.values()]
}

function projectTasks(raw: unknown, team: TeamDetail, messages: TeamWorkbenchMessage[]) {
  const tasks = new Map<string, TaskInfo>()
  const parsed = plan.safeParse(raw ?? {})
  if (!parsed.success) throw ApiError.conflict('Invalid Native Swarm plan')
  const rows = parsed.data.tasks ?? {}
  const done = new Set(messages.filter(message => message.from !== 'system' &&
    /^(?:@[\p{L}\p{N}_-]+\s+)*\[done\]/iu.test(message.text.trim())).map(message => message.from))
  for (const [key, value] of Object.entries(rows)) {
    const item: z.infer<typeof task> = typeof value === 'string' ? { subject: value } : value
    const id = String(item.id ?? key)
    const owner = item.owner ?? item.assignee ?? item.agent ?? (Array.isArray(rows) ? undefined : key)
    const phase = item.status?.toLowerCase()
    const complete = phase === 'completed' || phase === 'done' || (!phase && !!owner && done.has(owner))
    tasks.set(id, {
      id, owner, subject: item.subject ?? item.title ?? item.description ?? id, description: item.description ?? '',
      status: complete ? 'completed' : phase === 'in_progress' ? 'in_progress' : 'pending',
      blocks: item.blocks ?? [], blockedBy: item.blockedBy ?? item.blocked_by ?? item.dependsOn ?? item.depends_on ?? [],
      taskListId: team.name,
    })
  }
  if (!tasks.size) {
    for (const message of messages) {
      if (message.protocolType !== 'brief' || message.from === 'system') continue
      for (const owner of message.recipients) {
        if (!tasks.has(owner)) tasks.set(owner, {
          id: owner, owner, subject: message.text, description: '', status: done.has(owner) ? 'completed' : 'pending',
          blocks: [], blockedBy: [], taskListId: team.name,
        })
      }
    }
  }
  for (const row of tasks.values()) {
    for (const dependency of row.blockedBy) {
      const other = tasks.get(dependency)
      if (other && !other.blocks.includes(row.id)) other.blocks.push(row.id)
    }
    for (const successor of row.blocks) {
      const other = tasks.get(successor)
      if (other && !other.blockedBy.includes(row.id)) other.blockedBy.push(row.id)
    }
  }
  return [...tasks.values()]
}

/** Resolve the data directory exclusively from the stored execution binding. */
export async function readNativeSwarm(sessionId: string, binding: SessionExecutionBinding, runtime: NativeSwarmRuntime) {
  if (binding.driverId !== 'antigravity-acp' || binding.engineId !== 'antigravity' ||
      !binding.nativeSessionId || !nativeId.safeParse(binding.nativeSessionId).success) return null
  const identity = binding.nativeSessionId
  const base = process.env.GEMINI_HOME || join(process.env.HOME || homedir(), '.gemini')
  for (const product of ['antigravity-cli', 'antigravity']) {
    const root = await realpath(join(base, product, 'brain')).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!root) continue
    const dir = join(identity, '.system_generated', 'swarm')
    const meta = await ownedFile(root, dir, 'swarm.json')
    if (!meta) continue
    const parsed = header.safeParse(await readMetadata(meta))
    if (!parsed.success) throw ApiError.conflict('Invalid Native Swarm header')
    const record = parsed.data
    const createdAt = Date.parse(record.created_at)
    if (record.swarm_id !== identity || !Number.isFinite(createdAt)) throw ApiError.conflict('Native Swarm identity changed')
    const parsedRoster = roster.safeParse(await readMetadata(await ownedFile(root, dir, 'members.json')))
    if (!parsedRoster.success) throw ApiError.conflict('Invalid Native Swarm members')
    const data = parsedRoster.data
    const name = `native-swarm-${hash([sessionId, binding.installationId, identity])}`
    const lead = Object.entries(data.members).find(([, item]) => item.role === 'coordinator' && item.conversation_id === identity)
    if (!lead) throw ApiError.conflict('Swarm coordinator does not own this session')
    const identities = Object.values(data.members).map(member => member.conversation_id)
    if (new Set(identities).size !== identities.length) throw ApiError.conflict('Duplicate Native Swarm conversation')
    const messages = await posts(await ownedFile(root, dir, 'board.jsonl'), new Set(Object.keys(data.members)))
    const rawPlan = await readMetadata(await ownedFile(root, dir, 'plan.json'))
    const members: TeamMember[] = Object.entries(data.members).map(([memberName, item]) => ({
      name: memberName, agentId: `${memberName}@${name}`, backendType: 'antigravity-acp', agentType: item.role,
      model: item.applied_model || item.model, joinedAt: createdAt, cwd: binding.cwd, ...phaseOf(item, runtime.state),
    }))
    const team: TeamDetail = {
      name, description: data.title, leadSessionId: sessionId, leadAgentId: `${lead[0]}@${name}`,
      memberCount: members.length, members, createdAt, incarnationId: hash([name, sessionId, createdAt]),
      activeMemberCount: members.filter(member => member.activity === 'active').length,
    }
    const tasks = projectTasks(rawPlan, team, messages)
    const native = { state: runtime.state, pendingApprovalIds: [...runtime.approvals.keys()] }
    const snapshot: TeamWorkbenchSnapshot = {
      team, messages, tasks, native, generatedAt: new Date().toISOString(), version: hash([team, messages, tasks, native]),
    }
    return {
      snapshot,
      async transcript(agentId: string) {
        const member = members.find(member => member.agentId === agentId)
        if (!member) throw ApiError.notFound('Swarm member not found')
        return ownedFile(root, data.members[member.name]!.conversation_id, '.system_generated', 'logs', 'transcript.jsonl')
      },
    }
  }
  return null
}

export function nativeTranscriptEntry(entry: Record<string, unknown>, byteStart: number) {
  if (entry.source !== 'MODEL' && entry.source !== 'USER') return null
  const uuid = `native-${entry.step_index ?? byteStart}`
  const tools = Array.isArray(entry.tool_calls) ? entry.tool_calls.flatMap((call, index) =>
    typeof call?.name === 'string' ? [{ type: 'tool_use', id: `${uuid}-${index}`, name: call.name, input: call.args ?? {} }] : []) : []
  const text = typeof entry.content === 'string' ? entry.content : ''
  if (!tools.length && !text) return null
  return {
    uuid, timestamp: entry.created_at, type: entry.source === 'MODEL' ? 'assistant' : 'user', model: entry.model,
    content: tools.length ? [...(text ? [{ type: 'text', text }] : []), ...tools] : text,
  }
}
