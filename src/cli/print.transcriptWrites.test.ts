import { afterAll, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'

const home = mkdtempSync(join(tmpdir(), 'print-transcript-writes-'))
const previousEnv = { ...process.env }
const macros = globalThis as { MACRO?: unknown }
const previousMacro = macros.MACRO
macros.MACRO = { VERSION: 'fixture', BUILD_TIME: 'fixture' }
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(process.env, createSandboxedTestEnvironment(home, {
  CLAUDE_CODE_SIMPLE: '1', CLAUDE_CODE_EAGER_FLUSH: '1', DISABLE_TELEMETRY: '1',
}, previousEnv))

const storage = await import('../utils/sessionStorage.js')
const query = await import('../query.js')
const log = await import('../utils/log.js')
const { QueryEngine } = await import('../QueryEngine.js')
const { partitionBatchSegments } = await import('./print.js')
const { createAssistantMessage } = await import('../utils/messages.js')
const { createFileStateCacheWithSizeLimit } = await import('../utils/fileStateCache.js')
const { getDefaultAppState } = await import('../state/AppStateStore.js')
const { getCwd } = await import('../utils/cwd.js')
const { setCwd } = await import('../utils/Shell.js')
const previousCwd = getCwd()

afterAll(() => {
  setCwd(previousCwd)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, previousEnv)
  if (previousMacro === undefined) delete macros.MACRO
  else macros.MACRO = previousMacro
  rmSync(home, { recursive: true, force: true })
})

function createEngine() {
  let state = getDefaultAppState()
  return new QueryEngine({
    cwd: home, tools: [], commands: [], mcpClients: [], agents: [],
    readFileCache: createFileStateCacheWithSizeLimit(4), customSystemPrompt: 'fixture',
    userSpecifiedModel: 'claude-sonnet-4-5', thinkingConfig: { type: 'disabled' },
    canUseTool: async () => ({ behavior: 'allow', updatedInput: {} }),
    getAppState: () => state, setAppState: update => { state = update(state) },
  })
}

test('origin equality ignores key order but preserves channel and notice boundaries', () => {
  const ids = Array.from({ length: 4 }, () => crypto.randomUUID())
  const segments = partitionBatchSegments([
    { mode: 'prompt', uuid: ids[0], origin: { kind: 'channel', server: 'one' }, value: 'left' },
    { mode: 'prompt', uuid: ids[1], origin: { server: 'one', kind: 'channel' }, value: 'right' },
    { mode: 'prompt', uuid: ids[2], origin: { kind: 'channel', server: 'two' }, value: 'other' },
    { mode: 'prompt', uuid: ids[3], origin: { kind: 'channel', server: 'two' }, value: 'notice', isSynthetic: true },
  ])
  expect(segments.map(segment => [segment.uuid, segment.prompt, segment.origin?.server, segment.isSynthetic])).toEqual([
    [ids[1], 'left\nright', 'one', undefined],
    [ids[2], 'other', 'two', undefined],
    [ids[3], 'notice', 'two', true],
  ])
})

test('streaming continues while an assistant write is pending, flush and result wait for it', async () => {
  const events: string[] = []
  const gate = Promise.withResolvers<void>()
  const finishedStreaming = Promise.withResolvers<void>()
  const model = spyOn(query, 'query').mockImplementation(async function* () {
    yield createAssistantMessage({ content: 'first' })
    yield createAssistantMessage({ content: 'second' })
    finishedStreaming.resolve()
    return { reason: 'completed' } as never
  })
  let assistantBlocks = 0
  const record = spyOn(storage, 'recordTranscript').mockImplementation(async messages => {
    if (messages.at(-1)?.type === 'assistant' && ++assistantBlocks === 1) {
      await gate.promise
      events.push('write')
    }
    return null
  })
  const flush = spyOn(storage, 'flushSessionStorage').mockImplementation(async () => {
    if (assistantBlocks) events.push('flush')
  })
  const turn = (async () => {
    for await (const event of createEngine().submitMessage('background message', { isMeta: true })) {
      if (event.type === 'result') events.push(event.subtype)
    }
  })()
  try {
    await Promise.race([finishedStreaming.promise, turn])
    await Bun.sleep(0)
    expect(assistantBlocks).toBe(2)
    expect(events).toEqual([])
    gate.resolve()
    await turn
    expect(events).toEqual(['write', 'flush', 'success'])
  } finally {
    gate.resolve()
    await turn.finally(() => {
      flush.mockRestore()
      record.mockRestore()
      model.mockRestore()
    })
  }
})

test('a failed background transcript write is logged and releases the result', async () => {
  const failure = new Error('fixture write failed')
  const model = spyOn(query, 'query').mockImplementation(async function* () {
    yield createAssistantMessage({ content: 'response' })
    return { reason: 'completed' } as never
  })
  const record = spyOn(storage, 'recordTranscript').mockImplementation(async messages => {
    if (messages.at(-1)?.type === 'assistant') throw failure
    return null
  })
  const flush = spyOn(storage, 'flushSessionStorage').mockResolvedValue(undefined)
  const logged = spyOn(log, 'logError').mockImplementation(() => {})
  try {
    const results: string[] = []
    for await (const event of createEngine().submitMessage('notice', { isSynthetic: true })) {
      if (event.type === 'result') results.push(event.subtype)
    }
    expect(results).toEqual(['success'])
    expect(logged).toHaveBeenCalledWith(failure)
  } finally {
    logged.mockRestore()
    flush.mockRestore()
    record.mockRestore()
    model.mockRestore()
  }
})
