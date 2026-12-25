// @vitest-environment node
import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeepLinkHandler } from './deepLinkHandler'
import { EchoFlowLoginViewHost } from './echoFlowLoginView'
import { openEchoFlowSiHubLogin } from './echoFlowSiHubLogin'

const state = 's'.repeat(43)
const redirectUri = 'https://code.echoflow.cn/oauth/callback'
const authorize = new URL('https://expapi.echoflowai.cc/app-oauth/authorize')
authorize.search = new URLSearchParams({
  state, redirect_uri: redirectUri, client_id: 'app_81d7e757b3248c5a7a2c', response_type: 'code',
  scope: 'profile models:read inference:invoke offline_access', code_challenge_method: 'S256', code_challenge: 'x'.repeat(43),
}).toString()
const serverUrl = 'http://127.0.0.1:3456'
const route = serverUrl + '/api/echoflowsihub-app-oauth/'
const callback = redirectUri + '?code=fixture-code&state=' + state

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function open(authorizeUrl = authorize.href, startError?: string, redirect = redirectUri) {
  const owner = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(), isDestroyed: () => false,
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  })
  let loaded!: (url: string) => void
  const loading = new Promise<string>(resolve => { loaded = resolve })
  const makeView = vi.fn(() => { throw new Error('unexpected embedded login') })
  const external = vi.fn(async (url: string) => loaded(url))
  let check: () => void = () => {}
  const unsubscribe = vi.fn()
  let notifyFailure!: () => void
  const syncFailed = new Promise<void>(resolve => { notifyFailure = resolve })
  const onSyncFailed = vi.fn(notifyFailure)
  const host = new EchoFlowLoginViewHost(makeView)
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    if (url === route + 'browser-start' && startError) return Response.json({ error: startError }, { status: 503 })
    if (url === route + 'browser-start') return Response.json({ authorizeUrl, state, redirectUri: redirect })
    return Response.json({ ok: true })
  })
  const result = host.open(owner as unknown as BrowserWindow, 'attempt', null, signal => openEchoFlowSiHubLogin({
    signal, serverUrl, localAccessToken: 'fixture-local', bridgeToken: 'fixture-bridge',
    openExternal: external,
    onSyncFailed,
    onCheck(callback) { check = callback; return unsubscribe },
  }), 'dedicated')
  return { syncFailed, loading, makeView, host, external, request, result, unsubscribe, onSyncFailed, check: () => check() }
}

describe('echoflowsihub external browser', () => {
  it('launches the browser and sends one complete callback to the local service', async () => {
    const login = open()
    expect(await login.loading).toBe(authorize.href)
    expect(login.makeView).not.toHaveBeenCalled()
    expect(login.request).toHaveBeenCalledTimes(1)
    const handler = new DeepLinkHandler(vi.fn())
    handler.handle('echoflowcode://oauth/callback?code=fixture-code&state=' + state)
    handler.handle('echoflowcode://oauth/callback?code=fixture-code&state=' + state)
    await expect(login.result).resolves.toBe('authenticated')
    expect(login.unsubscribe).toHaveBeenCalledOnce()
    expect(login.request).toHaveBeenCalledTimes(2)
    expect(login.request).toHaveBeenLastCalledWith(route + 'callback', expect.objectContaining({
      method: 'POST', redirect: 'error', body: JSON.stringify({ callback }),
      headers: expect.objectContaining({ Authorization: 'Bearer fixture-local', 'x-echoflow-site-session-bridge': 'fixture-bridge' }),
    }))
    expect(login.request.mock.calls.map(([url]) => url)).not.toContain(route + 'browser-claim')
  })

  it('keeps the attempt open to retry model sync without opening a second browser', async () => {
    const login = open()
    await login.loading
    login.request.mockResolvedValueOnce(Response.json({ pending: true, syncFailed: true }))
    new DeepLinkHandler(vi.fn()).handle('echoflowcode://oauth/callback?code=fixture-code&state=' + state)
    await login.syncFailed
    expect(login.onSyncFailed).toHaveBeenCalledOnce()
    expect(login.unsubscribe).not.toHaveBeenCalled()
    login.check()
    await expect(login.result).resolves.toBe('authenticated')
    expect(login.external).toHaveBeenCalledOnce()
    expect(login.request.mock.calls.map(([url]) => url)).toEqual([
      route + 'browser-start', route + 'callback', route + 'callback',
    ])
  })

  it('rejects a callback for another state and maps access denial to cancellation', async () => {
    const mismatch = open()
    await mismatch.loading
    new DeepLinkHandler(vi.fn()).handle('echoflowcode://oauth/callback?code=fixture-code&state=' + 'x'.repeat(43))
    await expect(mismatch.result).resolves.toBe('failed')
    expect(mismatch.request.mock.calls.map(([url]) => url)).toEqual([route + 'browser-start', route + 'cancel'])

    mismatch.request.mockRestore()
    const denied = open()
    await denied.loading
    denied.request.mockResolvedValueOnce(Response.json({ error: 'cancelled' }, { status: 400 }))
    new DeepLinkHandler(vi.fn()).handle('echoflowcode://oauth/callback?error=access_denied&state=' + state)
    await expect(denied.result).resolves.toBe('cancelled')
    expect(denied.request.mock.calls.map(([url]) => url)).toEqual([
      route + 'browser-start', route + 'callback', route + 'cancel',
    ])
    expect(denied.request.mock.calls[1]?.[1]).toMatchObject({ body: JSON.stringify({
      callback: redirectUri + '?error=access_denied&state=' + state,
    }) })
  })

  it.each(['cancel', 'timeout'])('discards the pending session on %s', async action => {
    vi.useFakeTimers()
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal)
    const login = open()
    await login.loading
    if (action === 'cancel') login.host.cancel('attempt')
    if (action === 'timeout') vi.advanceTimersByTime(300_000)
    await expect(login.result).resolves.toBe(action === 'timeout' ? 'failed' : 'cancelled')
    login.check()
    expect(login.request).toHaveBeenCalledTimes(2)
    expect(login.request).toHaveBeenLastCalledWith(route + 'cancel', expect.objectContaining({ body: JSON.stringify({ state }) }))
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['state', 'code_challenge_method', 'client_id', 'scope'])('rejects a duplicate or incorrect %s', async name => {
    const url = new URL(authorize)
    if (name === 'state') url.searchParams.append(name, state)
    else url.searchParams.set(name, 'wrong')
    const login = open(url.href)
    await expect(login.result).resolves.toBe('failed')
    expect(login.external).not.toHaveBeenCalled()
  })

  it('rejects a different authorization origin before opening the browser', async () => {
    const login = open(authorize.href.replace('expapi.', 'other.'))
    await expect(login.result).resolves.toBe('failed')
    expect(login.makeView).not.toHaveBeenCalled()
  })

  it('pins the registered redirect even when both URLs returned by the sidecar agree', async () => {
    const url = new URL(authorize)
    const redirect = 'https://other.example/oauth/callback'
    url.searchParams.set('redirect_uri', redirect)
    const login = open(url.href, undefined, redirect)
    await expect(login.result).resolves.toBe('failed')
    expect(login.makeView).not.toHaveBeenCalled()
  })

  it.each(['not_configured', 'invalid_redirect_uri'])('reports %s before creating a login window', async code => {
    const login = open(authorize.href, code)
    await expect(login.result).resolves.toBe(code)
    expect(login.makeView).not.toHaveBeenCalled()
  })

  it('keeps arbitrary server error text out of the renderer', async () => {
    const login = open(authorize.href, 'fixture-sensitive-detail')
    await expect(login.result).resolves.toBe('failed')
  })
})
