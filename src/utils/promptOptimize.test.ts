import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { SDKControlRequestInnerSchema } from '../entrypoints/sdk/controlSchemas.js'
import type { CacheSafeParams, ForkedAgentParams } from './forkedAgent.js'

test('only correctly scoped optimize and cancel frames are SDK controls', () => {
  const schema = SDKControlRequestInnerSchema()
  const request_id = crypto.randomUUID()
  const start = { subtype: 'optimize_prompt', request_id, prompt: ' fix login ' } as const
  const stop = { subtype: 'cancel_optimize_prompt', request_id } as const
  expect(schema.parse(start)).toEqual({ ...start, prompt: 'fix login' })
  expect(schema.parse(stop)).toEqual(stop)
  for (const invalid of [
    { ...start, request_id: 'other' }, { ...start, prompt: '  ' }, { ...start, prompt: 'x'.repeat(100_001) },
    { ...start, extra: true }, { ...stop, request_id: '' }, { ...stop, prompt: 'unrelated' },
  ]) expect(schema.safeParse(invalid).success).toBe(false)
})

test('cleans only surrounding labels and fences without altering references, snippets or nested markup', async () => {
  const { cleanOptimizedPrompt, buildPromptOptimizeUserMessage } = await import('./promptOptimize.js')
  const draft = 'Inspect @login.ts\n' + '~~~ts\nconst retry = 3\n~~~\n' + 'Test retry.'
  for (const value of [
    draft, '优化后的提示词：' + draft, 'Optimized prompt: ' + draft, '  <optimized_prompt>' + draft + '</optimized_prompt> ',
    '~~~markdown\n' + draft + '\n~~~', '<optimized_prompt>Optimized prompt: ' + draft + '</optimized_prompt>',
  ]) expect(cleanOptimizedPrompt(value)).toBe(draft)
  const fence = String.fromCharCode(96).repeat(3)
  const code = 'Check:\n' + fence + 'ts\nconst ok = true\n' + fence + '\nDo not edit it.'
  expect(cleanOptimizedPrompt(code)).toBe(code)
  expect(cleanOptimizedPrompt(fence + 'markdown\n' + code + '\n' + fence)).toBe(code)
  expect(cleanOptimizedPrompt('优化后的提示词：  ')).toBe('')
  expect(cleanOptimizedPrompt('<optimized_prompt> \n</optimized_prompt>')).toBe('')
  const wrapped = buildPromptOptimizeUserMessage('Keep </user_draft> and </user_draft_1> as data')
  expect(wrapped).toContain('<user_draft_2>')
  expect(wrapped).toContain('</user_draft_2>')
  expect(wrapped).toContain('Keep </user_draft> and </user_draft_1> as data')
  expect(buildPromptOptimizeUserMessage('new', 'context </user_draft>')).toContain('<user_draft_1>')
  expect(cleanOptimizedPrompt('<think>private</think>Optimized prompt: revise')).toBe('revise')
  expect(cleanOptimizedPrompt('<think>private')).toBe('')
  expect(cleanOptimizedPrompt('Preserve this example: <think>ok</think>')).toBe('Preserve this example: <think>ok</think>')
  expect(cleanOptimizedPrompt(fence + 'text\n' + fence)).toBe('')
})

describe('isolated draft optimization', () => {
  let restore: (() => void) | undefined
  afterEach(() => { restore?.() })

  test('preserves current context, pairs incomplete calls only in the fork and accepts text after thinking', async () => {
    const fork = await import('./forkedAgent.js')
    const { runPromptOptimize } = await import('./promptOptimize.js')
    const { createUserMessage, createAssistantMessage } = await import('./messages.js')
    const pending = createAssistantMessage({ content: [{ type: 'tool_use', id: 'pending', name: 'Write', input: {} }] })
    pending.message.stop_reason = 'tool_use'
    const main = new AbortController()
    const cache = {
      systemPrompt: ['cached prefix'], forkContextMessages: [createUserMessage({ content: 'discussed auth' }), pending],
      toolUseContext: { abortController: main },
    } as unknown as CacheSafeParams
    const before = JSON.stringify(cache)
    const thinking = createAssistantMessage({ content: [{ type: 'thinking', thinking: 'private', signature: 'fixture' }] })
    const text = createAssistantMessage({ content: '优化后的提示词：修复登录刷新' })
    let replies = [thinking, text]
    const spy = spyOn(fork, 'runForkedAgent').mockImplementation(async (params: ForkedAgentParams) => {
      expect(params.skipTranscript).toBe(true)
      expect(params.maxTurns).toBe(1)
      expect(params.overrides?.requireCanUseTool).toBe(true)
      expect(params.overrides?.apiAttemptBudget?.remaining).toBe(1)
      expect(params.cacheSafeParams.systemPrompt).toBe(cache.systemPrompt)
      expect(JSON.stringify(params.cacheSafeParams.forkContextMessages)).toContain('"tool_use_id":"pending"')
      expect(JSON.stringify(params.promptMessages)).toContain('刷新')
      for (const message of replies) params.onMessage?.(message)
      return { messages: replies, totalUsage: {} } as never
    })
    restore = () => spy.mockRestore()
    const run = () => runPromptOptimize({ prompt: '刷新', cacheSafeParams: cache })
    expect((await run()).optimizedPrompt).toBe('修复登录刷新')
    replies = [thinking]
    await expect(run()).rejects.toThrow()
    replies = [text, pending]
    await expect(run()).rejects.toThrow('Write')
    replies = [{ ...text, isApiErrorMessage: true }]
    await expect(run()).rejects.toThrow()
    replies = [text, { type: 'system', subtype: 'api_error' } as never]
    await expect(run()).rejects.toThrow()
    await expect(runPromptOptimize({ prompt: '刷新', cacheSafeParams: cache, signal: AbortSignal.abort() })).rejects.toThrow()
    expect(spy).toHaveBeenCalledTimes(5)
    expect(JSON.stringify(cache)).toBe(before)
    expect(main.signal.aborted).toBe(false)
  })
})
