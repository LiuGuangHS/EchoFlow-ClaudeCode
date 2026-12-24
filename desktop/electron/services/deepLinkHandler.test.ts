import { describe, expect, it, vi } from 'vitest'
import { encodeConfigPayload } from '../../src/lib/configShare'
import type { ShareableConfig } from '../../src/types/configShare'
import { DeepLinkHandler, extractDeepLinkFromArgs } from './deepLinkHandler'

const config: ShareableConfig = {
  version: 1,
  source: 'test',
  timestamp: Date.now(),
  config: { providers: [{
    presetId: 'anthropic',
    name: 'Test Provider',
    baseUrl: 'https://api.test.com',
    apiFormat: 'anthropic',
    models: { main: 'opus', haiku: 'haiku', sonnet: 'sonnet', opus: 'opus' },
  }] },
}

describe('deep link handler', () => {
  it('passes the complete authorized callback to login without disturbing a pending import', () => {
    const check = vi.fn()
    const handler = new DeepLinkHandler(vi.fn(), check)
    handler.handle('echoflowcode://config/import?v=1&data=' + encodeConfigPayload(config))
    const callback = 'echoflowcode://oauth/callback?code=fixture%2Dcode&state=' + 's'.repeat(43)
    handler.handle(callback)
    expect(handler.take()).toEqual({ config })
    expect(check).toHaveBeenCalledOnce()
    expect(check).toHaveBeenCalledWith(callback)
  })

  it('accepts the single access-denied result and rejects malformed OAuth callbacks without logging their URL', () => {
    const check = vi.fn()
    const handler = new DeepLinkHandler(vi.fn(), check)
    const state = 's'.repeat(43)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const denied = 'echoflowcode://oauth/callback?error=access_denied&state=' + state
    handler.handle(denied)
    expect(check).toHaveBeenCalledOnce()
    expect(check).toHaveBeenCalledWith(denied)

    const invalid = [
      'echoflowcode://oauth/callback?code=x&state=' + state + '&state=' + state,
      'echoflowcode://oauth/callback?code=x&code=y&state=' + state,
      'echoflowcode://oauth/callback?code=x&state=' + state + '&extra=y',
      'echoflowcode://oauth/callback?error=server_error&state=' + state,
      'echoflowcode://oauth/callback?code=x&error=access_denied&state=' + state,
      'echoflowcode://oauth/callback?code=x&state=invalid',
      'echoflowcode://other/callback?code=x&state=' + state,
      'echoflowcode:/oauth/callback?code=x&state=' + state,
    ]
    for (const url of invalid) handler.handle(url)
    expect(check).toHaveBeenCalledOnce()
    expect(warning.mock.calls.flat().join(' ')).not.toContain('fixture')
    warning.mockRestore()
  })

  it('accepts only a payload-free app launch and preserves a pending import', () => {
    const notify = vi.fn()
    const handler = new DeepLinkHandler(notify)
    handler.handle('echoflowcode://open')
    expect(notify).not.toHaveBeenCalled()
    handler.handle('echoflowcode://config/import?v=1&data=' + encodeConfigPayload(config))
    handler.handle('echoflowcode://open/')
    expect(handler.take()).toEqual({ config })
    handler.handle('echoflowcode://open?code=unexpected')
    expect(handler.take()).toEqual({ invalid: true })
  })

  it('keeps an import received before the window is ready until the renderer acknowledges it', () => {
    const notify = vi.fn()
    const handler = new DeepLinkHandler(notify)
    const url = `echoflowcode://config/import?v=1&data=${encodeConfigPayload(config)}`

    handler.handle(url)
    expect(notify).toHaveBeenCalledOnce()
    expect(handler.take()).toEqual({ config })
    expect(handler.take()).toEqual({ config })

    handler.ack()
    expect(handler.take()).toBeNull()
  })

  it('replaces malformed links with a safe invalid-link result', () => {
    const handler = new DeepLinkHandler(vi.fn())
    handler.handle('echoflowcode://config/import?v=1&data=broken')
    expect(handler.take()).toEqual({ invalid: true })
  })

  it('extracts protocol links from launch arguments', () => {
    expect(extractDeepLinkFromArgs(['/app', 'echoflowcode://config/import?v=1'])).toBe('echoflowcode://config/import?v=1')
    expect(extractDeepLinkFromArgs(['/app'])).toBeNull()
  })
})
