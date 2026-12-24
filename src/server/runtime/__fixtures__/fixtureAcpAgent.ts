/**
 * A minimal ACP agent speaking the real protocol over stdio.
 *
 * The driver's tests spawn this file through `process.execPath`, so the driver
 * is proven against a separate process, not an in-process fake. Scripted by the
 * prompt text: `hello`, `needs-approval`, `slow`, `slow-chatty`, `unresponsive`,
 * `stray-permission`, `schedule-fired`, `schedule-failed`, `close-stdin`, `die`,
 * `die-midturn`, `die-midturn-leaky`, `reject-prompt`, `config-update`, `flood`,
 * `/compact`, `/compact fail`, `/compact checkpoint`, `/compact silent`,
 * `/compact followup`, `/compact authoritative`, `compact-fail`, `timing-script`,
 * `projection-script`.
 *
 * The compact variants mirror what real `agy acp` does around a CHECKPOINT
 * summary: `checkpoint` emits the summary request's own pre-compact usage,
 * `silent` emits no usage update at all, `followup` runs `/compact keep going`
 * with a stale reading followed by a real post-compact one, and
 * `authoritative` sends a post-compact update alongside a stale request total.
 * `grow-context` and `first-turn` are the ordinary turns that establish the
 * window before a compact.
 */
import { spawn } from 'node:child_process'
import { appendFileSync, renameSync, writeFileSync } from 'node:fs'
import { Readable, Writable } from 'node:stream'
import { AGENT_METHODS, CLIENT_METHODS, PROTOCOL_VERSION, agent, ndJsonStream, type RequestPermissionResponse } from '@agentclientprotocol/sdk'

const marker = process.env.FIXTURE_PERMISSION_MARKER
const callsMarker = process.env.FIXTURE_CALLS_MARKER
const rejectConfigIds = new Set((process.env.FIXTURE_REJECT_CONFIG_IDS ?? '').split(',').filter(Boolean))
const ignoreClose = process.env.FIXTURE_IGNORE_CLOSE === '1'
const writeAfterClose = process.env.FIXTURE_WRITE_AFTER_CLOSE === '1'
const stallSessionNew = process.env.FIXTURE_STALL_SESSION_NEW === '1'
/** Answers session/new only after this many ms, so the client's budget expires first. */
const lateSessionNewMs = Number(process.env.FIXTURE_LATE_SESSION_NEW_MS ?? '0')
/** Answers session/set_config_option only after this many ms. */
const lateConfigMs = Number(process.env.FIXTURE_LATE_CONFIG_MS ?? '0')
const app = agent({ name: 'fixture-acp-agent' })

/** Requests cross the process boundary, so the test reads them from a file. */
function record(method: string, params: unknown) {
  if (callsMarker === undefined) return
  appendFileSync(callsMarker, `${JSON.stringify({ method, params })}\n`)
}

let sessionCounter = 0
let cancelCurrentTurn: (() => void) | null = null
const guideHandoffs = new Map<string, (reason: 'end_turn' | 'cancelled') => void>()
let refusedPrompt = false

const options = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
]

const agentCapabilities = JSON.parse(process.env.FIXTURE_AGENT_CAPABILITIES ?? '{}')
// Handshake knobs ride on argv so probe(), which passes no env, can vary them.
const antigravity = process.argv[2] === 'acp' && process.argv[3] === '--stdio'
const accountMeta = { antigravity: { account: { email: process.env.FIXTURE_ACCOUNT ?? 'fixture@example.test' } } }
const handshake = antigravity ? {} : JSON.parse(process.argv[2] ?? '{}')
const modelOption = {
  id: 'fixture-model', category: 'model', type: 'select' as const, name: 'Model', currentValue: 'small',
  options: [{ value: 'small', name: 'Small' }, { value: 'large', name: 'Large' }],
}
const fullCatalog = process.env.FIXTURE_CATALOG === '1'
const assistants = new Set<string>()
const failedPrompts = new Map<string, string>()
const overrides = new Map<string, Map<string, string>>()
function catalog(id: string) {
  if (!fullCatalog) return [modelOption]
  const current = overrides.get(id)
  const model = current?.get('fixture-model') ?? 'small'
  return [
    { ...modelOption, currentValue: model, options: [...modelOption.options, { value: 'orchestrator', name: 'Orchestrator' },
      ...(process.env.FIXTURE_ASSIST ? [{ value: 'gemini-4-hydrogen', name: 'Hydrogen' }] : [])] },
    ...(model === 'orchestrator' ? [] : [{
      id: 'effort', name: 'Effort', category: 'thought_level', currentValue: current?.get('effort') ?? 'low',
      type: 'select' as const, options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
    }]),
    { id: 'permissions', type: 'select' as const, name: 'Mode', category: 'mode', currentValue: current?.get('permissions') ?? 'default',
      options: ['default', 'accept-edits', 'plan', 'auto'].map(value => ({ value, name: value })) },
  ]
}

app.onRequest(AGENT_METHODS.initialize, () => ({
  protocolVersion: handshake.protocolVersion ?? PROTOCOL_VERSION,
  agentCapabilities,
  ...(handshake.agentInfo === undefined ? {} : { agentInfo: handshake.agentInfo }),
}))

app.onRequest(AGENT_METHODS.session_new, async (ctx) => {
  record('session/new', ctx.params)
  if (stallSessionNew) await new Promise<void>(() => {})
  if (lateSessionNewMs > 0) await new Promise<void>(resolve => setTimeout(resolve, lateSessionNewMs))
  sessionCounter += 1
  if (process.env.FIXTURE_ASSIST && ctx.params._meta?.antigravity) {
    const id = 'agy-' + sessionCounter
    assistants.add(id)
    const different = { antigravity: { account: { email: 'other@example.test' } } }
    return { sessionId: id, configOptions: catalog(id), _meta: process.env.FIXTURE_ASSIST === 'mismatch' ? different : accountMeta }
  }
  if (antigravity) return { sessionId: 'agy-' + sessionCounter, configOptions: catalog('agy-' + sessionCounter), _meta: accountMeta }
  return { sessionId: `fixture-native-${sessionCounter}` }
})

app.onRequest(AGENT_METHODS.session_resume, async ctx => {
  record('session/resume', ctx.params)
  const native = /^agy-([1-9]\d*)$/.exec(ctx.params.sessionId)
  // The first two sessions are available as persisted fixtures across process restarts.
  if (!native || Number(native[1]) > Math.max(2, sessionCounter)) throw new Error('Unknown native session')
  if (process.env.FIXTURE_EARLY_COMMANDS) {
    await ctx.client.notify(CLIENT_METHODS.session_update, {
      sessionId: ctx.params.sessionId,
      update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: 'Review changes' }] },
    })
  }
  return { configOptions: catalog(ctx.params.sessionId), _meta: accountMeta }
})

app.onRequest(AGENT_METHODS.session_set_config_option, async (ctx) => {
  record('session/set_config_option', ctx.params)
  if (antigravity && fullCatalog) {
    const { sessionId, configId, value } = ctx.params
    if (rejectConfigIds.has(configId)) throw new Error('Rejected fixture option')
    if (lateConfigMs) await Bun.sleep(lateConfigMs)
    if (typeof value !== 'string' || !catalog(sessionId).find(option => option.id === configId)?.options.some(item => item.value === value)) {
      throw new Error('Unknown fixture option')
    }
    const current = overrides.get(sessionId) ?? new Map<string, string>()
    overrides.set(sessionId, current)
    current.set(configId, value)
    if (value === 'orchestrator') current.delete('effort')
    return { configOptions: catalog(sessionId) }
  }
  if (antigravity) {
    if (ctx.params.configId !== modelOption.id || typeof ctx.params.value !== 'string') throw new Error('Bad model selection')
    return { configOptions: [{ ...modelOption, currentValue: ctx.params.value }] }
  }
  if (rejectConfigIds.has(ctx.params.configId)) throw new Error(`unsupported config: ${ctx.params.configId}`)
  if (lateConfigMs > 0) await new Promise<void>(resolve => setTimeout(resolve, lateConfigMs))
  return { configOptions: [] }
})

app.onRequest(AGENT_METHODS.session_close, async (ctx) => {
  record('session/close', ctx.params)
  if (ignoreClose) await new Promise<void>(() => {})
  return {}
})

app.onNotification(AGENT_METHODS.session_cancel, ({ params }) => {
  record('session/cancel', params)
  guideHandoffs.get(params.sessionId)?.('cancelled')
  guideHandoffs.delete(params.sessionId)
  const cancel = cancelCurrentTurn
  cancelCurrentTurn = null
  cancel?.()
})

app.onRequest(AGENT_METHODS.session_prompt, async (ctx) => {
  record('session/prompt', ctx.params)
  const { sessionId, prompt } = ctx.params
  const text = prompt.map((block) => (block.type === 'text' ? block.text : '')).join('')
  const send = (chunk: string) =>
    ctx.client.notify(CLIENT_METHODS.session_update, {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } },
    })

  if (assistants.has(sessionId)) {
    if (text.includes('wait-for-cancel') || (process.env.FIXTURE_ASSIST === 'slow' && text.includes('Next prompt'))) {
      await new Promise<void>(resolve => guideHandoffs.set(sessionId, () => resolve()))
      return { stopReason: 'cancelled' as const }
    }
    if (text.includes('request-a-tool')) {
      const permission = await ctx.client.request<RequestPermissionResponse>(CLIENT_METHODS.session_request_permission, {
        sessionId, toolCall: { toolCallId: 'helper-call', title: 'External tool' }, options,
      })
      record('assistant/outcome', permission.outcome)
      await send('unsafe answer')
      return { stopReason: 'end_turn' as const }
    }
    if (text.includes('start-a-tool')) {
      await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: {
        sessionUpdate: 'tool_call', toolCallId: 'helper-call', title: 'External tool', status: 'in_progress',
      } })
      await send('unsafe answer')
      return { stopReason: 'end_turn' as const }
    }
    const model = overrides.get(sessionId)?.get('fixture-model') ?? 'small'
    const effort = overrides.get(sessionId)?.get('effort') ?? 'low'
    if (process.env.FIXTURE_ASSIST === 'quota' && model === 'gemini-4-hydrogen') {
      await send('\n⚠ Individual quota reached. Resets in 1h.\n')
      return { stopReason: 'end_turn' as const }
    }
    await send(text.includes('Next prompt') ? 'run the tests' : 'Optimized prompt: Revised with ' + model + '/' + effort)
    return { stopReason: 'end_turn' as const }
  }

  if (handshake.contractScript === true) {
    if (text === 'hello') {
      await send('one')
      await send('two')
      return { stopReason: 'end_turn' as const }
    }
    if (text === 'think') {
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId,
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'planning' } },
      })
      await send('answer')
      return { stopReason: 'end_turn' as const }
    }
    if (text === 'usage') {
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId,
        update: { sessionUpdate: 'usage_update', used: 10, size: 100 },
      })
      return { stopReason: 'end_turn' as const }
    }
  }
  if (text.startsWith('hold-references')) {
    await send('checking references')
    await new Promise<void>(resolve => { cancelCurrentTurn = resolve })
    return { stopReason: 'cancelled' as const }
  }
  if (text.startsWith('request-local-tool')) {
    const title = text.split('\n', 1)[0]!.slice('request-local-tool '.length)
    const toolCall = { title, toolCallId: 'local', kind: 'other' as const, rawInput: { privateData: 'private-input' } }
    const result = await ctx.client.request<RequestPermissionResponse>(CLIENT_METHODS.session_request_permission, {
      sessionId, toolCall, options: [
        { optionId: 'once', kind: 'allow_once', name: 'Allow' },
        { optionId: 'no', kind: 'reject_once', name: 'Deny' },
      ],
    })
    if (result.outcome.outcome === 'selected' && result.outcome.optionId === 'once') {
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { ...toolCall, sessionUpdate: 'tool_call', status: 'completed' },
      })
      await send('allowed once')
    } else await send('refused')
    return { stopReason: 'end_turn' as const }
  }
  const scriptedText = handshake.contractScript === true
    ? ({ ask: 'needs-approval', schedule: 'schedule-fired' }[text] ?? text)
    : text
  switch (scriptedText) {
    case 'capacity':
    case 'not-found':
    case 'always-fail':
    case 'after-tool-failure':
    case 'wake-during-retry':
    case 'Continue.': {
      if (scriptedText === 'Continue.' && failedPrompts.get(sessionId) !== 'always-fail') {
        await send('Recovered')
        return { stopReason: 'end_turn' as const }
      }
      if (scriptedText !== 'Continue.') failedPrompts.set(sessionId, scriptedText)
      if (scriptedText === 'after-tool-failure') {
        await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: {
          sessionUpdate: 'tool_call', toolCallId: 'ran', title: 'Run', kind: 'execute', status: 'completed',
          rawInput: { CommandLine: 'send' },
        } })
      }
      if (scriptedText === 'wake-during-retry') setTimeout(() => void send('Engine resumed'), 60)
      await send(scriptedText === 'capacity' ? '\n⚠ UNAVAILABLE (code 503): No capacity.\n'
        : '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n')
      return { stopReason: 'end_turn' as const }
    }
    case 'quota':
      await send('\n⚠ Individual quota reached. Resets in 1h.\n')
      return { stopReason: 'end_turn' as const }
    case 'document-warning':
      await send('Example:\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n')
      return { stopReason: 'end_turn' as const }
    case 'detached-retry':
      setTimeout(() => void send('\n⚠ INTERNAL (code 500): Internal error\n'), 60)
      return { stopReason: 'end_turn' as const }
    case 'token-exclusive':
    case 'token-inclusive':
      await send('Analyzed')
      return { stopReason: 'end_turn' as const, usage: { inputTokens: 1000, outputTokens: scriptedText === 'token-exclusive' ? 120 : 300,
        thoughtTokens: 180, cachedReadTokens: 500, totalTokens: 1800 } }
    case 'start-guided':
    case 'guide-one':
    case 'guide-final': {
      guideHandoffs.get(sessionId)?.('end_turn')
      guideHandoffs.delete(sessionId)
      await send('Answer ' + scriptedText)
      if (scriptedText === 'guide-final') {
        return { stopReason: 'end_turn' as const, usage: { inputTokens: 13, outputTokens: 7, totalTokens: 20 } }
      }
      const stopReason = await new Promise<'end_turn' | 'cancelled'>(done => guideHandoffs.set(sessionId, done))
      return { stopReason }
    }
    case 'background-review':
    case 'background-approval': {
      setTimeout(async () => {
        const toolCallId = 'pending-review'
        await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: {
          sessionUpdate: 'tool_call', toolCallId, title: 'Read', kind: 'read', status: 'in_progress', rawInput: { Path: 'review.md' },
        } })
        if (scriptedText === 'background-approval') {
          const response = await ctx.client.request<RequestPermissionResponse>(CLIENT_METHODS.session_request_permission,
            { sessionId, toolCall: { toolCallId, title: 'Read' }, options })
          record('permission/outcome', response.outcome)
          if (response.outcome.outcome !== 'selected') return
        } else {
          await new Promise(resolve => setTimeout(resolve, 1350))
        }
        await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: {
          sessionUpdate: 'tool_call_update', toolCallId, status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: 'Reviewed' } }],
        } })
        await send('Review done')
      }, 60)
      return { stopReason: 'end_turn' as const }
    }
    case 'report-cwd':
      await send(process.cwd())
      return { stopReason: 'end_turn' as const }
    case 'hello':
      await send('hello from fixture')
      return { stopReason: 'end_turn' as const }

    // The first turn's prompt usage fixes the system-prompt part of the window.
    case 'first-turn': {
      await send('Initial reply')
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'usage_update', used: 26_000, size: 1_048_576 },
      })
      return { stopReason: 'end_turn', usage: { inputTokens: 26_000, outputTokens: 200 } }
    }

    // A later turn whose context has grown to half the window.
    case 'grow-context': {
      await send('Heavy analysis done')
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'usage_update', used: 508_514, size: 1_048_576 },
      })
      return {
        stopReason: 'end_turn',
        usage: { inputTokens: 2_406, cachedReadTokens: 505_181, outputTokens: 927, totalTokens: 508_514 },
      }
    }

    // Real agy 1.5.27 CHECKPOINT summarization: the usage_update and the prompt
    // usage both describe the summarization request, so `used` is the
    // pre-compact window plus the summary (49%!), with no text chunks.
    case '/compact checkpoint': {
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'usage_update', used: 512_967, size: 1_048_576 },
      })
      return {
        stopReason: 'end_turn',
        usage: { inputTokens: 3_132, cachedReadTokens: 506_292, outputTokens: 3_543, thoughtTokens: 65, totalTokens: 512_967 },
      }
    }

    // Fallback compaction: no usage_update and no prompt usage, only a summary reply.
    case '/compact silent': {
      await send('Summary written')
      return { stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } }
    }

    // `/compact keep going`: the stale CHECKPOINT reading, a real reply, then the
    // authoritative post-compact reading that must win.
    case '/compact followup': {
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'usage_update', used: 512_967, size: 1_048_576 },
      })
      await send('Continuing after compact.')
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'usage_update', used: 33_299, size: 1_048_576 },
      })
      return {
        stopReason: 'end_turn',
        usage: { inputTokens: 35_680, cachedReadTokens: 506_292, outputTokens: 4_294, totalTokens: 546_266 },
      }
    }

    // A newer agy that publishes the compacted window directly while the prompt
    // usage still carries the stale summarization total.
    case '/compact authoritative': {
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'usage_update', used: 30_500, size: 1_048_576 },
      })
      return {
        stopReason: 'end_turn',
        usage: { inputTokens: 3_132, cachedReadTokens: 506_292, outputTokens: 3_543, thoughtTokens: 65, totalTokens: 512_967 },
      }
    }

    // `/compact` goes through the native summarising prompt. A successful run
    // reports the compacted window; a failed one rejects the prompt instead.
    case '/compact':
    case '/compact fail': {
      if (text !== '/compact') {
        await send('starting summary')
        throw new Error('the summary could not be written')
      }
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'usage_update', used: 4200, size: 200_000 },
      })
      await send('summary written')
      return { stopReason: 'end_turn' as const }
    }

    // A tool and a permission wait between two model phases, so the request
    // timer has to exclude both. Delays are real so the measured spans are honest.
    case 'timing-script': {
      const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'planning' } },
      })
      await pause(40)
      await send('first ')
      await pause(30)
      await send('part')
      const slowTool = {
        sessionUpdate: 'tool_call' as const, toolCallId: 'slow-tool', title: 'Slow tool', status: 'in_progress' as const,
        rawInput: { CommandLine: 'sleep 1', toolSummary: 'Slow' },
      }
      await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: slowTool })
      const permission = await ctx.client.request<RequestPermissionResponse>(CLIENT_METHODS.session_request_permission, {
        sessionId, toolCall: { toolCallId: 'slow-tool', title: 'Slow tool' }, options,
      })
      record('permission/outcome', permission.outcome)
      await pause(60)
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'slow-tool', status: 'completed' },
      })
      await pause(20)
      await send(' done')
      return { stopReason: 'end_turn' as const }
    }

    // Projection targets: list_dir/grep_search become Glob/Grep, a sparse
    // update_steps diff folds into the earlier list, and a subagent call is
    // parented to its Agent invocation.
    case 'projection-script': {
      const notify = (update: Record<string, unknown>) =>
        ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update })
      await notify({ sessionUpdate: 'tool_call', toolCallId: 'ls-1', title: 'list_dir', status: 'completed',
        rawInput: { DirectoryPath: 'src/', Pattern: '*.ts' } })
      await notify({ sessionUpdate: 'tool_call', toolCallId: 'grep-1', title: 'grep_search', status: 'completed',
        rawInput: { Query: 'compact', SearchPath: 'src/server' } })
      await notify({ sessionUpdate: 'tool_call', toolCallId: 'steps-1', title: 'update_steps', status: 'in_progress',
        rawInput: { steps: [
          { title: 'Read files', status: 'completed' },
          { title: 'Edit code', status: 'in_progress' },
          { title: 'Run tests', status: 'pending' },
        ] } })
      // A sparse diff: only the step whose status changed.
      await notify({ sessionUpdate: 'tool_call_update', toolCallId: 'steps-1', status: 'in_progress',
        rawInput: { steps: [{ title: 'Edit code', status: 'done' }] } })
      await notify({ sessionUpdate: 'tool_call_update', toolCallId: 'steps-1', status: 'completed' })
      const invoke = { sessionUpdate: 'tool_call' as const, toolCallId: 'delegate-2', title: 'invoke_subagent', status: 'completed' as const,
        rawInput: { Role: 'Explorer', TypeName: 'research', Prompt: 'Check files' },
        content: [{ type: 'content' as const, content: { type: 'text' as const, text: JSON.stringify({ conversationId: 'child-2', role: 'Explorer' }) } }] }
      await notify(invoke)
      await notify({ sessionUpdate: 'tool_call', toolCallId: 'child-2:call_shell', title: 'Run', kind: 'execute',
        rawInput: { CommandLine: 'echo ok' }, status: 'in_progress' })
      await notify({ sessionUpdate: 'tool_call_update', toolCallId: 'child-2:call_shell', status: 'completed' })
      await send('projected')
      return { stopReason: 'end_turn' as const }
    }

    case '/review': {
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'session_info_update', title: 'Review changes' },
      })
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'plan', entries: [
          { content: 'Read files', priority: 'high', status: 'completed' },
          { content: 'Check changes', priority: 'medium', status: 'in_progress' },
        ] },
      })
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'available_commands_update', availableCommands: [] },
      })
      await send('review complete')
      return { stopReason: 'end_turn' as const }
    }
    case 'question': {
      const result = await ctx.client.request(CLIENT_METHODS.elicitation_create, {
        sessionId, mode: 'form', message: 'Choose a target',
        requestedSchema: {
          type: 'object', required: ['target', 'note'],
          properties: {
            target: { type: 'string', title: 'Target', oneOf: [
              { const: 'dev', title: 'Development' }, { const: 'qa', title: 'Testing' },
            ] },
            note: { type: 'string', title: 'Note', maxLength: 32 },
          },
        },
      })
      record('elicitation/result', result)
      await send('question ' + result.action)
      return { stopReason: 'end_turn' as const }
    }

    case 'project-edit': {
      await send('Editing file')
      const edit = {
        sessionUpdate: 'tool_call' as const, toolCallId: 'edit-1', title: 'Replace file content',
        kind: 'edit' as const, status: 'pending' as const,
        rawInput: { Path: 'sample.txt', Target: 'before', Replacement: 'after', privateData: 'fixture-private' },
      }
      await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: edit })
      const response = await ctx.client.request<RequestPermissionResponse>(CLIENT_METHODS.session_request_permission, {
        sessionId, toolCall: { toolCallId: edit.toolCallId },
        options: [...options, { optionId: 'always-here', name: 'Always allow edits in this folder', kind: 'allow_always' }],
      })
      record('permission/outcome', response.outcome)
      const approved = response.outcome.outcome === 'selected' && response.outcome.optionId !== 'deny'
      if (approved) writeFileSync('sample.txt', 'after\n')
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: edit.toolCallId, status: approved ? 'completed' : 'failed' },
      })
      await send(approved ? 'Edited' : 'Declined')
      return { stopReason: 'end_turn' as const }
    }
    case 'background-tools': {
      setTimeout(async () => {
        await send('Async result')
        await ctx.client.notify(CLIENT_METHODS.session_update, {
          sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'bg-read', title: 'Read file', kind: 'read',
            rawInput: { Path: 'sample.txt', privateData: 'fixture-private' }, status: 'completed',
            content: [{ type: 'content', content: { type: 'text', text: 'file found' } }] },
        })
        await ctx.client.notify(CLIENT_METHODS.session_update, {
          sessionId, update: { sessionUpdate: 'session_info_update', title: 'Background review' },
        })
        await send('Finished')
      }, 80)
      return { stopReason: 'end_turn' as const }
    }
    case 'agent-tools': {
      const invoke = { sessionUpdate: 'tool_call' as const, toolCallId: 'delegate', title: 'invoke_subagent', status: 'completed' as const,
        rawInput: { Role: 'Explorer', TypeName: 'research', Prompt: 'Check files' },
        content: [{ type: 'content' as const, content: { type: 'text' as const, text: JSON.stringify({ conversationId: 'child-1', role: 'Explorer' }) } }] }
      await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: invoke })
      await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: {
        sessionUpdate: 'tool_call', toolCallId: 'child-1:call_shell', title: 'Run', kind: 'execute',
        rawInput: { CommandLine: 'echo ok', privateData: 'fixture-private' }, status: 'completed',
      } })
      await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: {
        sessionUpdate: 'tool_call', toolCallId: 'write-1', title: 'Write', kind: 'edit',
        rawInput: { Path: 'created.txt', Content: 'contents', privateData: 'fixture-private' }, status: 'completed',
      } })
      return { stopReason: 'end_turn' as const }
    }
    case 'tool-new-input':
    case 'tool-only': {
      for (const id of ['single', 'progress']) {
        const content = [{ type: 'content' as const, content: { type: 'text' as const, text: id } }]
        const call = { sessionUpdate: 'tool_call' as const, toolCallId: id, title: 'Check', content,
          ...(scriptedText === 'tool-new-input' && { rawInput: { path: 'another.txt' } }),
          status: id === 'single' ? 'completed' as const : 'in_progress' as const }
        await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: call })
        if (id === 'single') await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update: call })
        else await ctx.client.notify(CLIENT_METHODS.session_update, {
          sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' },
        })
      }
      return { stopReason: 'end_turn' as const }
    }
    case 'current-mode': {
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' },
      })
      return { stopReason: 'end_turn' as const }
    }
    case 'observed-plan': {
      const settings = overrides.get(sessionId) ?? new Map<string, string>()
      settings.set('permissions', 'plan')
      overrides.set(sessionId, settings)
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId, update: { sessionUpdate: 'config_option_update', configOptions: catalog(sessionId).filter(item => item.category === 'mode') },
      })
      return { stopReason: 'end_turn' as const }
    }
    case 'unfinished-tool':
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId,
        update: { sessionUpdate: 'tool_call', toolCallId: 'unfinished', title: 'Request', status: 'in_progress' },
      })
      throw new Error('the tool did not finish')

    case 'tool-results': {
      // An old call completes during a new prompt on the same connection.
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId,
        update: { sessionUpdate: 'tool_call_update', toolCallId: 'unfinished', status: 'completed', rawOutput: 'stale output' },
      })
      await send('before')
      for (const status of ['completed', 'failed'] as const) {
        await ctx.client.notify(CLIENT_METHODS.session_update, {
          sessionId,
          update: {
            sessionUpdate: 'tool_call', toolCallId: status, title: 'Check', status: 'in_progress',
            rawInput: { privateData: 'fixture-private' },
          },
        })
        const update = {
          sessionUpdate: 'tool_call_update' as const, toolCallId: status, status,
          rawOutput: { privateData: 'fixture-private' },
          content: [{ type: 'content' as const, content: { type: 'text' as const, text: status + ' token=fixture-private' } }],
        }
        await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update })
        await ctx.client.notify(CLIENT_METHODS.session_update, { sessionId, update })
      }
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId,
        update: { sessionUpdate: 'usage_update', used: 41, size: 100, cost: { amount: 0.25, currency: 'USD' } },
      })
      await send('after')
      return { stopReason: 'end_turn' as const, usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 } }
    }

    case 'approval-first':
    case 'die-after-tools':
    case 'stop-tools':
    case 'needs-approval': {
      const requestPermission = () => ctx.client.request<RequestPermissionResponse>(CLIENT_METHODS.session_request_permission, {
        sessionId,
        toolCall: { toolCallId: 'tool-1', title: 'Run a tool' },
        options,
      })
      const earlyRequest = scriptedText === 'approval-first' ? requestPermission() : undefined
      if (scriptedText !== 'needs-approval') {
        for (const toolCallId of ['tool-1', 'tool-2']) {
          await ctx.client.notify(CLIENT_METHODS.session_update, {
            sessionId, update: { sessionUpdate: 'tool_call', toolCallId, title: 'Check', status: 'in_progress' },
          })
        }
        await ctx.client.notify(CLIENT_METHODS.session_update, {
          sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool-2', status: 'completed',
            content: [{ type: 'content', content: { type: 'text', text: 'saved result' } }] },
        })
      }
      // One tool already returned. The other never gets a result or prompt response.
      if (scriptedText === 'die-after-tools') process.exit(4)
      const response = await (earlyRequest ?? requestPermission())
      record('permission/outcome', response.outcome)
      if (scriptedText === 'stop-tools') {
        await send('late tool reply')
        return { stopReason: 'cancelled' as const }
      }
      const approved = response.outcome.outcome === 'selected' && response.outcome.optionId === 'allow'
      if (scriptedText === 'approval-first') {
        await ctx.client.notify(CLIENT_METHODS.session_update, {
          sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: approved ? 'completed' : 'failed' },
        })
        return { stopReason: 'end_turn' as const }
      }
      await send(approved ? 'approved' : 'denied')
      return { stopReason: 'end_turn' as const }
    }

    case 'slow':
      await new Promise<void>((resolve) => {
        cancelCurrentTurn = resolve
      })
      return { stopReason: 'cancelled' as const }

    case 'slow-chatty':
      // Answer cancel the way a real engine does: one last update, then the stop.
      await new Promise<void>((resolve) => {
        cancelCurrentTurn = resolve
      })
      await send('wrapping up')
      return { stopReason: 'cancelled' as const }

    case 'unresponsive':
      // Never registers a cancel resolver: the turn ignores session/cancel, so
      // the driver's interrupt path has to time out honestly.
      await new Promise<void>(() => {})
      return { stopReason: 'cancelled' as const }

    case 'stray-permission':
      // Ask for permission after this turn has ended: the driver has no active
      // turn to attach it to and must answer 'cancelled' rather than hang.
      setTimeout(() => {
        void ctx.client
          .request<RequestPermissionResponse>(CLIENT_METHODS.session_request_permission, {
            sessionId,
            toolCall: { toolCallId: 'tool-2', title: 'Stray tool' },
            options,
          })
          .then((response) => {
            if (marker !== undefined) {
              writeFileSync(marker + '.tmp', response.outcome.outcome)
              renameSync(marker + '.tmp', marker)
            }
          })
      }, 50)
      return { stopReason: 'end_turn' as const }

    case 'schedule-fired':
      // Answer the prompt, then speak with no prompt in flight — how an
      // autonomous schedule or background job reaches the client.
      setTimeout(() => {
        void ctx.client.notify(CLIENT_METHODS.session_update, {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'engine note' } },
        })
      }, 50)
      return { stopReason: 'end_turn' as const }

    case 'schedule-failed':
      // An autonomous turn that opens and then dies with the engine: the only
      // failure mode ACP offers, since an update itself cannot fail.
      setTimeout(() => {
        void ctx.client.notify(CLIENT_METHODS.session_update, {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'engine note' } },
        })
      }, 30)
      setTimeout(() => process.exit(1), 60)
      return { stopReason: 'end_turn' as const }

    case 'close-stdin':
      // Stop reading stdin but keep the transport alive: the driver's next
      // write hits a closed pipe while it still believes the engine is up.
      setTimeout(() => process.stdin.destroy(), 30)
      return { stopReason: 'end_turn' as const }

    case 'die':
      // Answer, then die between turns: the next write goes to a dead pipe.
      setTimeout(() => process.exit(3), 30)
      return { stopReason: 'end_turn' as const }

    case 'die-midturn':
      // Die while the turn is still open: no stopReason ever arrives, so the
      // driver has to close the turn itself.
      await send('partial')
      process.exit(4)

    case 'die-midturn-leaky': {
      // Same death, but a descendant inherits stdout and outlives us: the read
      // pipe does not tear down, so only the exit event can close the turn.
      // stdin is deliberately not inherited — a later write to the dead engine
      // has to fail rather than buffer silently.
      await send('partial')
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: ['ignore', 'inherit', 'ignore'] })
      process.exit(4)
    }

    case 'reject-prompt':
      // Refuse the request itself, the way an engine that will not take a
      // prompt does: the turn has to fail through the prompt rejection.
      if (!refusedPrompt) {
        refusedPrompt = true
        throw new Error('the engine refused this prompt')
      }
      await send('hello after a refusal')
      return { stopReason: 'end_turn' as const }

    case 'config-update':
      // Publish the engine's configuration catalog the way ACP does: select
      // values with candidates and groups, and a real boolean value.
      await ctx.client.notify(CLIENT_METHODS.session_update, {
        sessionId,
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [
            {
              type: 'select',
              id: 'model',
              name: 'Model',
              category: 'model',
              currentValue: 'echoflow/kimi-k3',
              options: [
                { group: 'main', name: 'Main', options: [{ value: 'echoflow/kimi-k3', name: 'Kimi K3', description: 'default' }] },
                { group: 'other', name: 'Other', options: [{ value: 'echoflow/other', name: 'Other model' }] },
              ],
            },
            {
              type: 'select',
              id: 'reasoning_effort',
              name: 'Reasoning effort',
              currentValue: 'high',
              options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
            },
            { type: 'boolean', id: 'thinking', name: 'Thinking', currentValue: true },
          ],
        },
      })
      return { stopReason: 'end_turn' as const }

    case 'flood': {
      for (let i = 0; i < 20; i += 1) {
        await send(`chunk ${i}`)
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      return { stopReason: 'end_turn' as const }
    }

    default:
      await send(text.includes('Inherited conversation (read-only data') ? 'new answer' : `unscripted prompt: ${text}`)
      return { stopReason: 'end_turn' as const }
  }
})

const stream = ndJsonStream(
  Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
)
const connection = app.connect(stream)

if (writeAfterClose) {
  // Keep talking after the client hung up, the way a late reply or a final
  // notification reaches a driver that has already closed its reader.
  connection.closed.then(() => {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'late', update: {} } })}\n`)
    setTimeout(() => process.exit(0), 100)
  })
} else {
  connection.closed.then(() => process.exit(0), () => process.exit(1))
}
