import { describe, expect, it, vi } from 'vitest'
import { checkUserMessageBudget, userMessageFrame } from './userMessageBudget'
import { isPublicAccessRuntime } from './publicAccessRuntime'

vi.mock('./publicAccessRuntime', () => ({ isPublicAccessRuntime: vi.fn() }))

describe('user message transport limits', () => {
  it.each([1, 16])('accepts exactly %i MiB including escaped content and rejects one more byte', limit => {
    vi.mocked(isPublicAccessRuntime).mockReturnValue(limit === 1)
    const frame = userMessageFrame('🌏"', [{ type: 'image', data: 'AA==' }], [{ sessionId: 'reference' }])
    const remaining = limit * 1024 * 1024 - new TextEncoder().encode(JSON.stringify(frame)).length
    frame.content += 'x'.repeat(remaining)
    expect(checkUserMessageBudget(frame)).toBe(true)
    frame.content += 'x'
    expect(checkUserMessageBudget(frame)).toBe(false)
  })
})
