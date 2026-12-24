import { describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { teamsApi } from './teams'

vi.mock('@/api/client', () => ({ api: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() } }))

describe('team member wire contract', () => {
  it('keeps physical member identity on writes and requests older history separately from the follow cursor', () => {
    const identity = { incarnationId: 'current', sessionId: 'physical-member' }
    teamsApi.sendMemberMessage('name', 'a@name', '/compact', identity)
    teamsApi.updateMemberRuntime('name', 'a@name', { ...identity, providerId: null, modelId: 'small' })
    teamsApi.getMemberTranscript('name', 'a@name', { incarnationId: 'current', olderCursor: 'page:1' })
    expect(api.post).toHaveBeenCalledWith('/api/teams/name/members/a%40name/messages', { ...identity, content: '/compact' })
    expect(api.patch).toHaveBeenCalledWith('/api/teams/name/members/a%40name/runtime', { ...identity, providerId: null, modelId: 'small' })
    expect(api.get).toHaveBeenCalledWith('/api/teams/name/members/a%40name/transcript?incremental=true&olderCursor=page%3A1&incarnationId=current')
  })

  it("switches a member's model through its team, never a session route", () => {
    teamsApi.updateMemberRuntime('team / one', 'reader@team / one', { providerId: null, modelId: 'claude-sonnet-4-6', effortLevel: 'high' })
    expect(api.patch).toHaveBeenCalledWith(
      '/api/teams/team%20%2F%20one/members/reader%40team%20%2F%20one/runtime',
      { providerId: null, modelId: 'claude-sonnet-4-6', effortLevel: 'high' },
    )
  })
})
