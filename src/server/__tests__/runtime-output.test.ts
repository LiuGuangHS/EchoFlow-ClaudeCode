import { expect, test } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startAcpWorkspace } from './acpWorkspace.js'

test('a slow autonomous tool survives silence and cannot take a new input while approval is pending', async () => {
  const lab = await startAcpWorkspace()
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    await client.open()
    await client.turn('background-review')
    await client.wait(frame => frame.type === 'content_delta' && frame.text === 'Review done')
    expect(client.events.filter(frame => frame.type === 'tool_result')).toMatchObject([{ content: 'Reviewed', isError: false }])
    await client.wait(frame => frame.type === 'runtime_turn' && frame.runtime.origin === 'engine' && frame.runtime.kind === 'turn.completed')
    await client.turn('background-approval')
    const approval = await client.wait(frame => frame.type === 'permission_request')
    if (approval.type !== 'permission_request') throw new Error('Missing approval')
    client.events.length = 0
    client.send({ type: 'user_message', content: 'hold this' })
    await client.wait(frame => frame.type === 'error')
    expect(client.events.find(frame => frame.type === 'error')?.code).toBe('RUNTIME_BUSY')
    expect(client.events.some(frame => frame.type === 'status' && frame.state === 'idle')).toBeFalse()
    client.events.length = 0
    client.send({ type: 'permission_response', requestId: approval.requestId, allowed: true })
    await client.wait(frame => frame.type === 'tool_result' && frame.content === 'Reviewed')
    await client.wait(frame => frame.type === 'message_complete')
    await client.turn('hello')
    expect(lab.calls('session/prompt')).toHaveLength(3)
  } finally {
    await lab.close()
  }
}, 20_000)

test('two in-flight AGY guides stay in one turn and keep a single ordered transcript across windows', async () => {
  const lab = await startAcpWorkspace()
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const first = await lab.client(sessionId)
    await first.open()
    const second = await lab.client(sessionId)
    const inputs = ['start-guided', 'guide-one', 'guide-final']
    for (const [i, content] of inputs.entries()) {
      const sender = i === 1 ? second : first
      sender.send({ type: 'user_message', content, ...(i && { guideId: 'guide-' + i }) })
      await sender.wait(frame => frame.type === 'content_delta' && frame.text === 'Answer ' + content)
    }
    await first.wait(frame => frame.type === 'message_complete')
    await second.wait(frame => frame.type === 'message_complete')
    const info = await lab.sessionService.getSessionLaunchInfo(sessionId)
    const rows = (await readFile(info!.filePath, 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(row => row.message)
    expect(rows.map(row => row.message.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant'])
    expect(rows.map(row => row.parentUuid)).toEqual([null, ...rows.slice(0, -1).map(row => row.uuid)])
    expect(rows.map(row => row.message.role === 'user' ? row.message.content : row.message.content[0].text))
      .toEqual(inputs.flatMap(value => [value, 'Answer ' + value]))
    for (const { events } of [first, second]) {
      expect(events.filter(frame => frame.type === 'message_complete')).toHaveLength(1)
      expect(events.filter(frame => frame.type === 'user_message_replay').map(frame => frame.messageUuid))
        .toEqual([rows[0].uuid, rows[2].uuid, rows[4].uuid])
      expect(events.filter(frame => frame.type === 'runtime_turn' && frame.runtime.kind === 'turn.completed'))
        .toMatchObject([{ runtime: { sessionUsage: { inputTokens: 13, outputTokens: 7 } } }])
    }
    expect(lab.calls('session/prompt').map(call => call.prompt?.[0]?.text)).toEqual(inputs)
    expect(lab.calls('session/cancel')).toHaveLength(0)
  } finally {
    await lab.close()
  }
}, 15_000)

test('a guide rejected during approval or after a turn never ends or starts a run', async () => {
  const lab = await startAcpWorkspace()
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    await client.open()
    client.send({ type: 'user_message', content: 'needs-approval' })
    const approval = await client.wait(frame => frame.type === 'permission_request')
    if (approval.type !== 'permission_request') throw new Error('Missing approval')
    client.events.length = 0
    const guide = { type: 'user_message', content: 'guide-final', guideId: 'refused' }
    client.send(guide)
    expect(await client.wait(frame => frame.type === 'error')).toMatchObject({ code: 'RUNTIME_BUSY', guideId: guide.guideId })
    expect(client.events.some(frame => frame.type === 'message_complete')).toBeFalse()
    client.events.length = 0
    client.send({ type: 'permission_response', requestId: approval.requestId, allowed: false })
    await client.wait(frame => frame.type === 'message_complete')
    client.events.length = 0
    client.send(guide)
    expect(await client.wait(frame => frame.type === 'error')).toMatchObject({ code: 'RUNTIME_BUSY', guideId: guide.guideId })
    expect(lab.calls('session/prompt')).toHaveLength(1)
  } finally {
    await lab.close()
  }
}, 15_000)

test('ACP edit approval, committed assistant ids and frozen review share a single product transcript', async () => {
  const lab = await startAcpWorkspace()
  try {
    const project = join(lab.home, 'project')
    await mkdir(project)
    const file = join(project, 'sample.txt')
    await writeFile(file, 'before\n')
    const { sessionId } = await lab.sessionService.createSession(project)
    const first = await lab.client(sessionId)
    await first.open()
    const info = await lab.sessionService.getSessionLaunchInfo(sessionId)
    const log = () => readFile(info!.filePath, 'utf8')
    first.send({ type: 'user_message', content: 'project-edit' })
    const approval = await first.wait(frame => frame.type === 'permission_request')
    if (approval.type !== 'permission_request') throw new Error('Expected edit approval')
    const input = { file_path: 'sample.txt', old_string: 'before', new_string: 'after' }
    expect(approval).toMatchObject({ toolName: 'Edit', input, allowAlwaysLabel: 'Always allow edits in this folder' })
    expect(approval.input).toEqual(input)
    const tool = await first.wait(frame => frame.type === 'tool_use_complete')
    expect(tool).toMatchObject({ toolName: 'Edit', toolUseId: approval.toolUseId, input })
    for (let i = 0; i < 150 && !(await log()).includes('tool_use'); i++) await Bun.sleep(10)
    expect(await log()).toContain('"old_string":"before"')
    expect(await readFile(file, 'utf8')).toBe('before\n')
    const second = await lab.client(sessionId)
    const restored = await second.wait(frame => frame.type === 'permission_request')
    expect(restored).toEqual(approval)
    second.send({ type: 'permission_response', requestId: approval.requestId, allowed: true, rule: 'always' })
    await first.wait(frame => frame.type === 'message_complete')
    expect(lab.calls('permission/outcome')).toEqual([{ outcome: 'selected', optionId: 'always-here' }])
    expect(await readFile(file, 'utf8')).toBe('after\n')
    const rows = (await log()).trim().split('\n').map(line => JSON.parse(line)).filter(row => row.message)
    expect(rows.map(row => row.message.role)).toEqual(['user', 'assistant', 'assistant', 'user', 'assistant'])
    expect(rows.map(row => row.parentUuid)).toEqual([null, ...rows.slice(0, -1).map(row => row.uuid)])
    const starts = first.events.filter(frame => frame.type === 'content_start' && frame.blockType === 'text')
    expect(starts.map(frame => frame.type === 'content_start' && frame.messageUuid)).toEqual([rows[1].uuid, rows[4].uuid])
    expect(await log()).not.toContain('fixture-private')
    expect(JSON.stringify(first.events)).not.toContain('fixture-private')
    const snapshots = await lab.sessionService.getSessionFileHistorySnapshots(sessionId)
    expect(snapshots).toHaveLength(2)
    expect(snapshots[0]?.trackedFileBackups).toEqual({})
    expect(snapshots[1]).toMatchObject({
      messageId: rows[0].uuid,
      trackedFileBackups: { 'sample.txt': { version: 1 } },
      completedFileBackups: { 'sample.txt': { version: 2 } },
    })
    await writeFile(file, 'unrelated changes\n')
    const endpoint = sessionId + '/turn-checkpoints/diff?targetUserMessageId=' + rows[0].uuid + '&frozen=true&path=sample.txt'
    const frozen = await lab.api(endpoint, undefined, 'GET')
    expect(frozen.status).toBe(200)
    const { diff } = await frozen.json() as { diff: string }
    expect(diff).toContain('-before')
    expect(diff).toContain('+after')
    expect(diff).not.toContain('unrelated changes')
    for (const dryRun of [true, false]) {
      const rejected = await lab.api(sessionId + '/rewind', { userMessageIndex: 0, dryRun })
      expect(rejected.status).toBe(409)
    }
    expect(await readFile(file, 'utf8')).toBe('unrelated changes\n')
    expect(lab.calls('session/prompt')).toHaveLength(1)
    const branch = await lab.api(sessionId + '/branch', { targetMessageId: rows[4].uuid })
    expect(branch.ok).toBeTrue()
  } finally {
    await lab.close()
  }
}, 25_000)

test('ACP autonomous tools and title use the same output path with no extra user message or model request', async () => {
  const lab = await startAcpWorkspace()
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const first = await lab.client(sessionId)
    await first.open()
    await first.turn('background-tools')
    await first.wait(frame => frame.type === 'runtime_turn' && frame.runtime.origin === 'engine' && frame.runtime.kind === 'turn.completed')
    await first.wait(frame => frame.type === 'session_title_updated' && frame.title === 'Background review')
    expect(first.events.filter(frame => frame.type === 'content_delta').map(frame => frame.text)).toEqual(['Async result', 'Finished'])
    expect(first.events.filter(frame => frame.type === 'tool_use_complete')).toMatchObject([{ toolName: 'Read', input: { file_path: 'sample.txt' } }])
    expect(first.events.filter(frame => frame.type === 'tool_result')).toMatchObject([{ content: 'file found', isError: false }])
    expect(first.events.filter(frame => frame.type === 'user_message_replay')).toHaveLength(1)
    await first.turn('hello')
    const info = await lab.sessionService.getSessionLaunchInfo(sessionId)
    const text = await readFile(info!.filePath, 'utf8')
    expect(text).not.toContain('fixture-private')
    const rows = text.trim().split('\n').map(line => JSON.parse(line)).filter(row => row.message)
    expect(rows.map(row => row.message.role)).toEqual(['user', 'assistant', 'assistant', 'user', 'assistant', 'user', 'assistant'])
    expect(rows.map(row => row.parentUuid)).toEqual([null, ...rows.slice(0, -1).map(row => row.uuid)])
    expect(lab.calls('session/prompt')).toHaveLength(2)
  } finally {
    await lab.close()
  }
}, 20_000)

test('ACP subagent, command and file tools retain their typed input and parent association', async () => {
  const lab = await startAcpWorkspace()
  try {
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const first = await lab.client(sessionId)
    await first.open()
    await first.turn('agent-tools')
    const tools = first.events.filter(frame => frame.type === 'tool_use_complete')
    expect(tools).toMatchObject([
      { toolName: 'Agent', input: { prompt: 'Check files', description: 'Explorer', subagent_type: 'research' } },
      { toolName: 'Bash', input: { command: 'echo ok' }, parentToolUseId: tools[0]?.toolUseId },
      { toolName: 'Write', input: { file_path: 'created.txt', content: 'contents' } },
    ])
    const info = await lab.sessionService.getSessionLaunchInfo(sessionId)
    const text = await readFile(info!.filePath, 'utf8')
    expect(text).not.toContain('fixture-private')
    expect(JSON.stringify(first.events)).not.toContain('fixture-private')
    const rows = text.trim().split('\n').map(line => JSON.parse(line)).filter(row => row.message)
    expect(rows.slice(3, 5)).toMatchObject([
      { parent_tool_use_id: tools[0]!.toolUseId }, { parent_tool_use_id: tools[0]!.toolUseId },
    ])
  } finally {
    await lab.close()
  }
}, 20_000)
