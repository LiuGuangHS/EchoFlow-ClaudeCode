import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import * as files from 'fs/promises'
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { getEchoFlowInternalDir } from '../../utils/echoFlowConfigRoot.js'
import { handleTeamsApi } from '../api/teams.js'
import { TeamService, projectTeamWorkbenchesFromTranscript } from './teamService.js'
import { TeamWatcher } from './teamWatcher.js'

let root: string
let original: string | undefined
let service: TeamService
const roster = { name: 'recovery', leadSessionId: 'owner', leadAgentId: 'lead', createdAt: 1, reviewRequired: true,
  members: [{ name: 'worker', agentId: 'worker@recovery', sessionId: 'child', cwd: '/fixture', joinedAt: 2 }] }
beforeEach(async () => {
  original = process.env.CLAUDE_CONFIG_DIR
  root = await mkdtemp(join(tmpdir(), 'team-recovery-'))
  process.env.CLAUDE_CONFIG_DIR = root
  await mkdir(join(root, 'teams', 'recovery'), { recursive: true })
  await mkdir(join(root, 'projects', 'fixture', 'owner', 'subagents'), { recursive: true })
  await writeFile(join(root, 'teams', 'recovery', 'config.json'), JSON.stringify(roster))
  service = new TeamService()
})
afterEach(async () => {
  if (original === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = original
  await rm(root, { recursive: true, force: true })
})

async function transcript(options: Record<string, string> = {}) {
  const url = new URL('http://127.0.0.1/api/teams/recovery/members/worker%40recovery/transcript')
  url.search = new URLSearchParams({ incremental: 'true', ...options }).toString()
  const res = await handleTeamsApi(new Request(url), url, url.pathname.slice(1).split('/'))
  expect(res.status).toBe(200)
  return await res.json() as any
}

test('oversized member history pages backward across an oversized record while independently following appended turns', async () => {
  const path = join(root, 'projects', 'fixture', 'child.jsonl')
  const row = (uuid: string, content: unknown) => JSON.stringify({
    type: 'assistant', uuid, timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'assistant', content },
  }) + '\n'
  await writeFile(path, row('first', 'earlier') + row('big', 'x'.repeat(9 * 1024 * 1024)) +
    Array.from({ length: 201 }, (_, i) => row(`m-${i}`, 'later')).join(''))
  const first = await transcript()
  expect(first.page.nextCursor).toBeTruthy()
  expect(first.messages.at(-1).id).toBe('m-200')
  const url = new URL('http://127.0.0.1/api/teams/recovery/members/worker%40recovery/transcript')
  const response = await handleTeamsApi(new Request(url), url, url.pathname.slice(1).split('/'))
  expect(response.status).toBe(200)
  const legacy = await response.json() as { page: { hasMore: boolean }; messages: { id: string }[] }
  expect(legacy.messages.at(-1)?.id).toBe('m-200')
  expect(legacy.page.hasMore).toBe(true)
  await appendFile(path, row('append', [{ type: 'tool_use', name: 'TaskUpdate', id: 't', input: { taskId: '7', status: 'completed' } }]))
  const older = await transcript({ olderCursor: first.page.nextCursor })
  expect(older.messages.map((msg: any) => msg.id)).toEqual(['first', 'm-0'])
  expect(older.page.omittedOversizedEntries).toBe(1)
  const newer = await transcript({ cursor: first.cursor, signature: first.signature })
  expect(newer.messages.map((msg: any) => msg.id)).toEqual(['append'])
  expect(newer.taskAnchors).toMatchObject([{ taskId: '7', status: 'completed', messageId: 'append' }])
  await writeFile(path, row('replacement', 'fresh'))
  const replacement = await transcript({ cursor: newer.cursor, signature: newer.signature })
  expect(replacement.reset).toBe(true)
  expect(replacement.messages.map((msg: any) => msg.id)).toEqual(['replacement'])
})

test('liveness reads leave history intact and exclude unrelated subagents from reviewed teams', async () => {
  const file = join(root, 'projects', 'fixture', 'owner', 'subagents', 'agent-1.jsonl')
  await writeFile(file, JSON.stringify({ agentName: 'worker', teamName: 'recovery' }) + '\n')
  await writeFile(file.replace('1.jsonl', '2.jsonl'), JSON.stringify({ agentName: 'extra', teamName: 'other' }) + '\n')
  await writeFile(file.replace('1.jsonl', '3.jsonl'), '{}\n')
  await writeFile(file.replace('1.jsonl', '3.meta.json'), JSON.stringify({ agentType: 'general-purpose' }))
  const live = await service.getWorkbench('recovery')
  expect(live.team.members[0]?.activity).toBe('active')
  const archive = join(getEchoFlowInternalDir(), 'agent-teams', createHash('sha256').update('owner').digest('hex') + '.json')
  const before = await readFile(archive, 'utf8')
  const inode = (await stat(archive)).ino
  await utimes(file, 1, 1)
  expect((await service.getWorkbench('recovery')).team.members[0]?.activity).toBe('idle')
  expect(await readFile(archive, 'utf8')).toBe(before)
  expect((await stat(archive)).ino).toBe(inode)
  expect((await service.getTeam('recovery')).members.map(member => member.name)).toEqual(['worker'])
  expect((await service.getWorkbenchForSession('owner'))?.snapshots.at(-1)?.team.members[0]?.activity).toBe('idle')
})

test('reconstructing team tools ignores ordinary agents and unapproved staged members', () => {
  const messages = [
    { name: 'TeamCreate', input: { team_name: 'alpha' } },
    { name: 'Agent', input: { name: 'ordinary' } },
    { name: 'Agent', input: { team_name: 'alpha', name: 'draft' } },
    { name: 'Agent', input: { team_name: 'alpha', name: 'real' } },
  ].map((tool, i) => ({
    id: String(i), timestamp: new Date(i).toISOString(), type: 'tool_use' as const,
    content: [{ ...tool, type: 'tool_use', id: String(i) }],
  }))
  const [snapshot] = projectTeamWorkbenchesFromTranscript('owner', [...messages, {
    id: 'result', timestamp: new Date(5).toISOString(), type: 'tool_result',
    content: [{ type: 'tool_result', tool_use_id: '2', content: '{}' }], toolUseResult: { status: 'teammate_staged' },
  }])
  expect(snapshot?.team.members.map(member => member.name)).toEqual(['team-lead', 'real'])
})

test('a reviewed team cannot inherit the log or live activity of an ordinary agent with the same name', async () => {
  const directory = join(root, 'projects', 'fixture', 'owner', 'subagents')
  const row = { type: 'assistant', message: { role: 'assistant', content: 'other work' }, agentName: 'worker' }
  await writeFile(join(directory, 'agent-one.jsonl'), JSON.stringify({ ...row, uuid: 'other', teamName: 'another' }) + '\n')
  await writeFile(join(directory, 'agent-two.jsonl'), JSON.stringify({ ...row, uuid: 'ordinary' }) + '\n')
  await writeFile(join(directory, 'agent-two.meta.json'), JSON.stringify({ agentType: 'worker' }))
  const team = await service.getTeam('recovery')
  expect(team.members[0]?.activity).toBe('unknown')
  expect((await transcript()).messages).toEqual([])
  await writeFile(join(directory, 'agent-three.jsonl'), JSON.stringify({ ...row, uuid: 'valid', agentId: 'worker@recovery' }) + '\n')
  expect((await transcript()).ownerAgentIds).toEqual(['three'])
})

test('an idle transition invalidates the live workbench once without storing another history frame', async () => {
  const file = join(root, 'projects', 'fixture', 'owner', 'subagents', 'agent-1.jsonl')
  await writeFile(file, JSON.stringify({ agentName: 'worker', teamName: 'recovery' }) + '\n')
  const events: string[] = []
  const watcher = new TeamWatcher(event => events.push(event.type), service)
  await watcher.checkNow()
  const first = await service.getWorkbenchForSession('owner')
  await watcher.checkNow()
  events.length = 0
  await utimes(file, 1, 1)
  await watcher.checkNow()
  await watcher.checkNow()
  expect(events.filter(type => type === 'team_workbench_updated')).toHaveLength(1)
  const refreshed = await service.getWorkbenchForSession('owner')
  expect(refreshed?.snapshots).toHaveLength(1)
  expect(refreshed?.snapshots[0]?.generatedAt).toBe(first?.snapshots[0]?.generatedAt)
  expect(refreshed?.snapshots[0]?.team.members[0]?.activity).toBe('idle')
})

test('an oversized fragment can be paged across its neighbours and still follow the newest append', async () => {
  const directory = join(root, 'projects', 'fixture', 'owner', 'subagents')
  const row = (uuid: string, content: string) => JSON.stringify({ teamName: 'recovery', agentName: 'worker',
    uuid, type: 'assistant', timestamp: '2026-01-01T00:00:00Z', message: { role: 'assistant', content } }) + '\n'
  const first = join(directory, 'agent-a.jsonl')
  const last = join(directory, 'agent-b.jsonl')
  await writeFile(first, row('earlier', 'first') + row('too-big', 'x'.repeat(9 * 1024 * 1024)) + row('middle', 'middle'))
  await utimes(first, 12, 12)
  await writeFile(last, row('latest', 'latest'))
  const page = await transcript()
  expect(page.ownerAgentIds).toEqual(['a', 'b'])
  expect(page.messages.at(-1).content).toBe('latest')
  await appendFile(last, row('appended', 'appended'))
  let older = page
  const history = [...page.messages]
  let omitted = page.page.omittedOversizedEntries
  while (older.page.nextCursor) {
    older = await transcript({ olderCursor: older.page.nextCursor })
    history.unshift(...older.messages)
    omitted += older.page.omittedOversizedEntries
  }
  expect(omitted).toBe(1)
  expect(history.map(item => item.content)).toEqual(['first', 'middle', 'latest'])
  const delta = await transcript({ signature: page.signature, cursor: page.cursor })
  expect(delta.messages.map((item: any) => item.content)).toEqual(['appended'])
})

test('independent resumes with reused envelope IDs and differing nested tool results are both visible', async () => {
  const directory = join(root, 'projects', 'fixture', 'owner', 'subagents')
  const row = (result: string) => JSON.stringify({ teamName: 'recovery', agentName: 'worker', uuid: 'same',
    type: 'user', timestamp: '2026-01-01T00:00:00Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read', content: result }] },
  }) + '\n'
  const first = join(directory, 'agent-a.jsonl')
  await writeFile(first, row('first'))
  await utimes(first, 12, 12)
  await writeFile(join(directory, 'agent-b.jsonl'), row('second') + row('other'))
  expect((await transcript()).ownerAgentIds).toEqual(['a', 'b'])
})

test('a rename collision cleans only the newly staged archive and keeps the original readable', async () => {
  const base = await service.getWorkbench('recovery')
  const directory = join(getEchoFlowInternalDir(), 'agent-teams')
  const entries = await files.readdir(directory)
  const rename = files.rename
  const fail = spyOn(files, 'rename').mockImplementation(async (from, to) => {
    if (String(from).includes('.tmp.')) throw Object.assign(new Error('collision'), { code: 'EEXIST' })
    return rename(from, to)
  })
  try {
    await expect(service.archiveWorkbenchSnapshot({
      ...base, version: 'changed', taskListRevision: (base.taskListRevision ?? 0) + 1,
      generatedAt: new Date(Date.parse(base.generatedAt) + 10).toISOString(),
    })).rejects.toThrow('collision')
  } finally {
    fail.mockRestore()
  }
  expect(await files.readdir(directory)).toEqual(entries)
  expect((await service.getWorkbenchForSession('owner'))?.snapshots.at(-1)?.version).toBe(base.version)
})

test('archive byte budget evicts old frames before the count bound and keeps the latest complete frame', async () => {
  const base = await service.getWorkbench('recovery')
  for (let i = 1; i <= 10; i++) {
    await service.archiveWorkbenchSnapshot({ ...base, generatedAt: new Date(Date.now() + i).toISOString(),
      version: String(i), taskListRevision: i, messages: [
        { id: String(i), from: 'worker', to: 'lead', recipients: ['lead'], kind: 'direct', timestamp: base.generatedAt, text: 'x'.repeat(1024 * 1024) },
      ] })
  }
  const frames = (await service.getWorkbenchForSession('owner'))!.snapshots
  expect(Buffer.byteLength(JSON.stringify(frames))).toBeLessThanOrEqual(8 * 1024 * 1024)
  expect(frames.at(-1)?.messages[0]?.text.length).toBe(1024 * 1024)
  expect(frames.at(-1)?.version).toBe('10')
})

test('one oversized envelope leaves the newest snapshot readable and preserves the original inbox', async () => {
  const directory = join(root, 'teams', 'recovery', 'inboxes')
  await mkdir(directory)
  const path = join(directory, 'worker.json')
  const entries = [
    { id: 'long', from: 'user', timestamp: '2026-01-01T00:00:01Z', text: 'x'.repeat(9 * 1024 * 1024), read: false },
    { id: 'last', from: 'user', timestamp: '2026-01-01T00:00:02Z', text: 'continue', read: false },
  ]
  await writeFile(path, JSON.stringify(entries))
  const frame = await service.getWorkbench('recovery')
  expect(Buffer.byteLength(JSON.stringify([frame]))).toBeLessThanOrEqual(8 * 1024 * 1024)
  expect(frame).toMatchObject({ contentTruncated: true, messages: [
    { id: 'mailbox:long', bodyTruncated: true }, { id: 'mailbox:last', text: 'continue' },
  ] })
  expect((await service.getWorkbenchForSession('owner'))?.snapshots.at(-1)?.messages).toEqual(frame.messages)
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(entries)
})
