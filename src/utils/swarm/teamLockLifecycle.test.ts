import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import * as fs from 'fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import * as locks from '../lockfile.js'
import {
  beginTaskListLifecycle, completeTaskListLifecycle, createTask, getTask, getTaskPath, getTasksDir,
  readTaskListLifecycleState, readTaskListSnapshot, updateTaskAtomically, withTaskListLifecycleLock,
} from '../tasks.js'
import {
  claimMailboxMessages, getInboxHistoryPath, getInboxPath, readUnreadMessages, writeToMailbox,
} from '../teammateMailbox.js'
import {
  cleanupTeamDirectories, getTeamDir, getTeamFilePath, mutateTeamFileAsync, readTeamFile, writeTeamFileAsync,
} from './teamHelpers.js'
import { approveTeamPlan, ensureTeamDraft, readTeamPlan, submitTeamPlan } from './teamPlanStore.js'
import {
  createPermissionRequest, getPermissionDir, readPendingPermissions, readResolvedPermission, resolvePermission,
  sendPermissionResponseViaMailbox, sendSandboxPermissionResponseViaMailbox, writePermissionRequest,
} from './permissionSync.js'

const team = 'lease-fixture'
const identity = { teamName: team, createdAt: 1, leadSessionId: 'lead' }
const task = { subject: 'fixture', description: 'work', status: 'pending' as const, blocks: [], blockedBy: [] }
const savedConfig = process.env.CLAUDE_CONFIG_DIR
const savedHome = process.env.HOME
let root: string
const restore: Array<() => void> = []

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'team-lease-'))
  process.env.CLAUDE_CONFIG_DIR = root
  process.env.HOME = root
  await writeTeamFileAsync(team, { name: team, createdAt: 1, leadSessionId: 'lead', leadAgentId: 'leader', members: [] })
})

afterEach(async () => {
  for (const reset of restore.splice(0).reverse()) reset()
  if (savedConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = savedConfig
  if (savedHome === undefined) delete process.env.HOME
  else process.env.HOME = savedHome
  await fs.rm(root, { recursive: true, force: true })
})

function loseLock(target: string) {
  const acquire = locks.lock
  let compromised: ((error: Error) => void) | undefined
  const spy = spyOn(locks, 'lock').mockImplementation(async (file, options) => {
    const release = await acquire(file, options)
    if (file.endsWith(target)) compromised = options?.onCompromised
    return release
  })
  restore.push(() => spy.mockRestore())
  return () => compromised?.(Object.assign(new Error('fixture renewal lost'), { code: 'ECOMPROMISED' }))
}

function afterWrite(file: string, lose: () => void) {
  const write = fs.writeFile
  const spy = spyOn(fs, 'writeFile').mockImplementation(async (path, data, options) => {
    await write(path, data, options)
    if (basename(String(path)).startsWith(file + '.') && String(path).endsWith('.tmp')) lose()
  })
  restore.push(() => spy.mockRestore())
}

function afterCommit(file: string, lose: () => void) {
  const rename = fs.rename
  const spy = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    await rename(from, to)
    if (basename(String(to)) === file) lose()
  })
  restore.push(() => spy.mockRestore())
}

async function expectNoTemps() {
  const files = await fs.readdir(root, { recursive: true })
  expect(files.filter(file => file.endsWith('.tmp') || file.endsWith('.lock.lock'))).toEqual([])
}

test('same-list reentry shares assertions and a second list cannot mask loss of the outer lease', async () => {
  const lose = loseLock(team + '.lock')
  await expect(withTaskListLifecycleLock(team, async outer => {
    await withTaskListLifecycleLock(team, async inner => { expect(inner).toBe(outer) })
    await withTaskListLifecycleLock('second', async () => {
      lose()
      await createTask(team, task)
    })
  })).rejects.toThrow('fixture renewal lost')
  expect(await getTask(team, '1')).toBeNull()
  await expectNoTemps()
})

test('a released lease cannot authorize a detached writer', async () => {
  const saved = await withTaskListLifecycleLock(team, async lease => lease)
  expect(() => saved.assertHeld()).toThrow(/released/i)
  expect(await createTask(team, task)).toBe('1')
})

test('real renewal detects a lock directory replaced by a second process and leaves its successor alone', async () => {
  const file = join(root, 'guard')
  const successor = file + '.lock'
  await fs.writeFile(file, '')
  const lost = Promise.withResolvers<void>()
  await expect(locks.withLease(onCompromised => locks.lock(file, {
    stale: 2000, update: 1000,
    onCompromised(error: Error) {
      onCompromised(error)
      lost.resolve()
    },
  }), async lease => {
    // A distinct process owns the replacement. Force a distinct mtime even on
    // filesystems with second precision, as proper-lockfile checks it on renew.
    const child = Bun.spawnSync([process.execPath, '-e', `
      const fs = require('node:fs')
      const directory = process.argv[1]
      fs.rmdirSync(directory)
      fs.mkdirSync(directory)
      const time = new Date(Date.now() + 5000)
      fs.utimesSync(directory, time, time)
    `, successor], { cwd: root })
    expect(child.exitCode).toBe(0)
    const timeout = setTimeout(() => lost.reject(new Error('renewal never ran')), 4000)
    try { await lost.promise } finally { clearTimeout(timeout) }
    lease.assertHeld()
    await fs.writeFile(file, 'late')
  })).rejects.toHaveProperty('code', 'ECOMPROMISED')
  expect((await fs.stat(successor)).isDirectory()).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe('')
}, 7000)

test('losing a target lock at release still releases the list and lifecycle', async () => {
  await createTask(team, task)
  const acquire = locks.lock
  const spy = spyOn(locks, 'lock').mockImplementation(async (file, options) => {
    const release = await acquire(file, options)
    if (file !== getTaskPath(team, '1')) return release
    return async () => {
      await release()
      throw Object.assign(new Error('target release failed'), { code: 'ECOMPROMISED' })
    }
  })
  try {
    await expect(updateTaskAtomically(team, '1', () => ({ owner: 'worker' }))).rejects.toThrow('target release failed')
  } finally { spy.mockRestore() }
  await expectNoTemps()
  expect(await createTask(team, task)).toBe('2')
})

for (const kind of ['lifecycle', 'list', 'task']) {
  test('losing the ' + kind + ' lock between staging and rename keeps the task unchanged', async () => {
    const id = await createTask(team, task)
    const target = kind === 'lifecycle' ? team + '.lock'
      : kind === 'list' ? join(getTasksDir(team), '.lock') : getTaskPath(team, id)
    afterWrite('1.json', loseLock(target))
    await expect(updateTaskAtomically(team, id, () => ({ status: 'completed' }))).rejects.toThrow('fixture renewal lost')
    expect((await getTask(team, id))?.status).toBe('pending')
    await expectNoTemps()
  })
}

test('failed revision rename cleans its own staging file and permits another writer', async () => {
  const rename = spyOn(fs, 'rename').mockRejectedValueOnce(new Error('fixture rename failed'))
  try {
    await expect(createTask(team, task)).rejects.toThrow('fixture rename failed')
  } finally { rename.mockRestore() }
  await expectNoTemps()
  expect(await createTask(team, task)).toBe('1')
})

test('a lost roster lock fences the staged config', async () => {
  afterWrite('config.json', loseLock(getTeamFilePath(team)))
  await expect(mutateTeamFileAsync(team, current => { current.description = 'late' })).rejects.toThrow('fixture renewal lost')
  expect(readTeamFile(team)?.description).toBeUndefined()
  await expectNoTemps()
})

test('a terminal receipt fences approval, mail and roster writes while directories still exist', async () => {
  const token = await beginTaskListLifecycle(team, identity)
  const runtime = { providerId: 'fixture', modelId: 'model' }
  const draft = await ensureTeamDraft(team, 'lead', runtime, {
    members: [{ id: 'w', name: 'Worker', agentType: 'general-purpose', prompt: 'work', runtime }],
    tasks: [{ id: 't', subject: 'work', ownerId: 'w', dependencies: [] }],
  })
  const plan = await submitTeamPlan(team, { ...draft, expectedRevision: draft.revision })
  await completeTaskListLifecycle(team, await readTaskListSnapshot(team), token)
  await expect(approveTeamPlan(team, { ...plan, expectedRevision: plan.revision }, 'r', plan)).rejects.toThrow(/deleted/)
  await expect(mutateTeamFileAsync(team, current => { current.description = 'late' })).rejects.toThrow(/deleted/)
  expect(await sendPermissionResponseViaMailbox('worker', { decision: 'approved', resolvedBy: 'leader' }, 'r', team)).toBe(false)
  expect((await readTeamPlan(team))?.state).toBe('review_pending')
  expect(readTeamFile(team)?.description).toBeUndefined()
})

test('extensions survive an ownership change, terminal capture and reopening under the same name', async () => {
  const token = await beginTaskListLifecycle(team, identity)
  const id = await createTask(team, task)
  const futureData = { source: 'later-version' }
  await fs.writeFile(getTaskPath(team, id), JSON.stringify({ ...task, id, futureData }))
  await updateTaskAtomically(team, id, () => ({ owner: 'worker' }))
  await cleanupTeamDirectories(team, token)
  await beginTaskListLifecycle(team, { ...identity, createdAt: 2 })
  expect((await readTaskListLifecycleState(team)).terminals[0]?.tasks[0]).toMatchObject({ owner: 'worker', futureData })
})

for (const committed of [false, true]) {
  test('plan approval rechecks the receipt on reacquisition, committed=' + committed, async () => {
    const runtime = { providerId: 'fixture', modelId: 'model' }
    const draft = await ensureTeamDraft(team, 'lead', runtime, {
      members: [{ id: 'w', name: 'Worker', agentType: 'general-purpose', prompt: 'work', runtime }],
      tasks: [{ id: 't', subject: 'work', ownerId: 'w', dependencies: [] }],
    })
    const plan = await submitTeamPlan(team, { ...draft, expectedRevision: draft.revision })
    const approve = () => approveTeamPlan(team, { ...plan, expectedRevision: plan.revision }, 'request', plan)
    const lose = loseLock(team + '.lock')
    if (committed) afterCommit('plan.json', lose)
    else afterWrite('plan.json', lose)
    await expect(approve()).rejects.toThrow('fixture renewal lost')
    for (const reset of restore.splice(0).reverse()) reset()
    expect((await readTeamPlan(team))?.state).toBe(committed ? 'launching' : 'review_pending')
    expect((await approve()).committed).toBe(!committed)
    expect((await approve()).committed).toBe(false)
    await expectNoTemps()
  })
}

for (const committed of [false, true]) {
  test('cleanup fences removal and reuses the terminal receipt, committed=' + committed, async () => {
    const token = await beginTaskListLifecycle(team, identity)
    await createTask(team, task)
    const lose = loseLock(team + '.lock')
    if (committed) afterCommit(team + '.state.json', lose)
    else afterWrite(team + '.state.json', lose)
    await expect(cleanupTeamDirectories(team, token)).rejects.toThrow('fixture renewal lost')
    for (const reset of restore.splice(0).reverse()) reset()
    const state = await readTaskListLifecycleState(team)
    expect(state.deleted).toBe(committed)
    expect(await getTask(team, '1')).toMatchObject(task)
    expect(readTeamFile(team)).toBeTruthy()
    const terminal = await cleanupTeamDirectories(team, token)
    if (committed) expect(terminal).toEqual(state.terminals[0]!)
    expect((await readTaskListLifecycleState(team)).terminals).toEqual([terminal])
    await expect(fs.stat(getTeamDir(team))).rejects.toHaveProperty('code', 'ENOENT')
    await expectNoTemps()
  })
}

test('a failed mailbox approval is not reported as sent', async () => {
  const inbox = getInboxPath('worker', team)
  afterWrite('worker.json', loseLock(inbox))
  expect(await sendPermissionResponseViaMailbox('worker', { decision: 'approved', resolvedBy: 'leader' }, 'request', team)).toBe(false)
  expect(await readUnreadMessages('worker', team)).toEqual([])
  await expectNoTemps()
})

test('approval retries consult both live and archived envelopes and reject a changed decision', async () => {
  const send = (decision: 'approved' | 'rejected') => sendPermissionResponseViaMailbox(
    'worker', { decision, resolvedBy: 'leader' }, 'request', team,
  )
  expect(await send('approved')).toBe(true)
  expect(await send('approved')).toBe(true)
  const pending = await readUnreadMessages('worker', team)
  expect(pending).toHaveLength(1)
  expect(await claimMailboxMessages('worker', team, pending)).toHaveLength(1)
  expect(await send('approved')).toBe(true)
  expect(await send('rejected')).toBe(false)
  expect(await readUnreadMessages('worker', team)).toEqual([])
})

test('sandbox approvals with a fresh timestamp reconcile by request, host and decision', async () => {
  const send = (allow: boolean, host = 'fixture.invalid') =>
    sendSandboxPermissionResponseViaMailbox('worker', 'sandbox-1', host, allow, team)
  expect(await send(true)).toBe(true)
  await Bun.sleep(5)
  expect(await send(true)).toBe(true)
  const pending = await readUnreadMessages('worker', team)
  expect(pending).toHaveLength(1)
  expect(await claimMailboxMessages('worker', team, pending)).toHaveLength(1)
  expect(await send(true)).toBe(true)
  expect(await send(false)).toBe(false)
  expect(await send(true, 'different.invalid')).toBe(false)
  expect(await readUnreadMessages('worker', team)).toEqual([])
})

test('a durable mail acknowledgement wins over stale unread content on the next claim', async () => {
  const inbox = getInboxPath('worker', team)
  await writeToMailbox('worker', { from: 'user', text: 'only once', timestamp: new Date().toISOString() }, team)
  const batch = await readUnreadMessages('worker', team)
  afterWrite('worker.json', loseLock(inbox))
  expect(await claimMailboxMessages('worker', team, batch)).toBeUndefined()
  for (const reset of restore.splice(0).reverse()) reset()
  expect(await claimMailboxMessages('worker', team, batch)).toEqual([])
  expect(await readUnreadMessages('worker', team)).toEqual([])
  expect((await fs.readFile(getInboxHistoryPath(inbox), 'utf8')).trim().split('\n')).toHaveLength(1)
  await expectNoTemps()
})

test('legacy resolution recovered after rename cannot be changed or requeued', async () => {
  const request = createPermissionRequest({
    teamName: team, workerId: 'w', workerName: 'worker', toolName: 'Read', toolUseId: 'u', input: {}, description: 'review',
  })
  await writePermissionRequest(request)
  afterCommit(request.id + '.json', loseLock(join(getPermissionDir(team), 'pending', '.lock')))
  expect(await resolvePermission(request.id, { decision: 'approved', resolvedBy: 'leader' }, team)).toBe(false)
  for (const reset of restore.splice(0).reverse()) reset()
  expect(await readPendingPermissions(team)).toEqual([])
  expect(await resolvePermission(request.id, { decision: 'rejected', resolvedBy: 'leader' }, team)).toBe(false)
  await writePermissionRequest(request)
  expect(await readPendingPermissions(team)).toEqual([])
  expect((await readResolvedPermission(request.id, team))?.status).toBe('approved')
  await expectNoTemps()
})
