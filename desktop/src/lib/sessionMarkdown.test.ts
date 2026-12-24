import { afterEach, expect, it, vi } from 'vitest'
import { sessionsApi } from '@/api/sessions'
import { runSessionMarkdown, sessionFilename, sessionMarkdown } from './sessionMarkdown'

afterEach(() => { vi.restoreAllMocks() })

it('keeps the transcript order and markdown while omitting binary and signed metadata', () => {
  const result = sessionMarkdown('Plan', [
    { id: '1', type: 'user', timestamp: '', content: { role: 'user', content: 'first' } },
    { id: '2', type: 'assistant', timestamp: '', content: [
      { type: 'thinking', thinking: 'consider', signature: 'private' },
      { type: 'text', text: '**Answer**' },
      { type: 'tool_use', name: 'Read', input: { path: 'sample' } },
      { type: 'image', source: { media_type: 'image/png', type: 'base64', data: 'private' } },
      { type: 'redacted_thinking', data: 'private' },
      { type: 'tool_result', is_error: true, content: 'failed' },
    ], toolUseResult: 'do not repeat' },
  ])
  expect(result).toMatch(/# Plan[\s\S]*first[\s\S]*consider[\s\S]*\*\*Answer\*\*[\s\S]*sample[\s\S]*image\/png[\s\S]*failed/)
  expect(result).not.toMatch(/private|do not repeat/)
  expect(sessionFilename('CON.txt')).toBe('session-CON.txt.md')
  const file = sessionFilename('🌱'.repeat(200))
  expect(new TextEncoder().encode(file).length).toBeLessThanOrEqual(255)
  expect(file).toMatch(/^(🌱)+\.md$/u)
})

it('coalesces repeated exports and discards an old host before writing the clipboard', async () => {
  const controller = new AbortController()
  const history = vi.spyOn(sessionsApi, 'getFullHistory').mockResolvedValue({ messages: [] })
  const run = runSessionMarkdown('a', 'A', 'copy', controller.signal)
  const duplicate = runSessionMarkdown('a', 'A', 'export', controller.signal)
  controller.abort()
  await expect(run).resolves.toBeUndefined()
  await expect(duplicate).resolves.toBeUndefined()
  expect(history).toHaveBeenCalledOnce()
})
