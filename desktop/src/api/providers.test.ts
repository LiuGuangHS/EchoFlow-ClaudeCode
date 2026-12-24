import { afterEach, describe, expect, it, vi } from 'vitest'

const apiGetMock = vi.hoisted(() => vi.fn())

vi.mock('./client', () => ({
  api: { get: apiGetMock },
}))

import { providersApi } from './providers'

describe('providersApi.authStatus', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('only requests a forced quota refresh for a manual action', () => {
    providersApi.quota('grok-official')
    providersApi.quota('deepseek-account', true)
    expect(apiGetMock.mock.calls).toEqual([
      ['/api/providers/grok-official/quota'],
      ['/api/providers/deepseek-account/quota?refresh=1'],
    ])
  })

  it('asks about the global default when no provider is named', () => {
    providersApi.authStatus()
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/auth-status')
  })

  it('asks about one provider when the composer chose it', () => {
    providersApi.authStatus('claude-official')
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/auth-status?providerId=claude-official')
  })

  it('encodes a saved provider id into the query', () => {
    providersApi.authStatus('team a/b&c')
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/auth-status?providerId=team%20a%2Fb%26c')
  })
})
