// @vitest-environment node
import { EventEmitter } from 'node:events'
import type { BrowserWindow, WebContentsView } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EchoFlowLoginViewHost } from './echoFlowLoginView'
import { openEchoFlowSiHubLogin } from './echoFlowSiHubLogin'

const state = 'fixture-state'
const redirectUri = 'https://code.echoflow.cn/oauth/callback'
const authorize = new URL('https://expapi.echoflowai.cc/app-oauth/authorize')
authorize.search = new URLSearchParams({ state, redirect_uri: redirectUri }).toString()
const callback = redirectUri + '?state=' + state + '&code=fixture-code'
const serverUrl = 'http://127.0.0.1:3456'
const route = serverUrl + '/api/echoflowsihub-app-oauth/'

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
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn(), close: vi.fn(), isDestroyed: () => false,
    loadURL: async (url: string) => { loaded(url) },
  })
  const makeView = vi.fn(() => ({ webContents: contents, setVisible: vi.fn() } as unknown as WebContentsView))
  const host = new EchoFlowLoginViewHost(makeView)
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    if (url === route + 'start' && startError) return Response.json({ error: startError }, { status: 503 })
    if (url === route + 'start') return Response.json({ authorizeUrl, state, redirectUri: redirect })
    return Response.json({ ok: true })
  })
  const result = host.open(owner as unknown as BrowserWindow, 'attempt', null, signal => openEchoFlowSiHubLogin({
    signal, serverUrl, localAccessToken: 'fixture-local', bridgeToken: 'fixture-bridge',
    createWindow: partition => host.createWindow(partition),
  }), 'dedicated')
  const navigate = (event: string, url: string, isMainFrame = true) => {
    const preventDefault = vi.fn()
    contents.emit(event, { preventDefault, isMainFrame, url }, url)
    return preventDefault
  }
  return { loading, makeView, host, request, contents, result, navigate }
}

describe('echoflowsihub HTTPS login view', () => {
  it.each(['will-navigate', 'will-redirect'])('intercepts %s only once and hands the code to the local bridge', async event => {
    const login = open()
    expect(await login.loading).toBe(authorize.href)
    expect(login.makeView).toHaveBeenCalledWith(expect.stringMatching(/^echoflowsihub-/))
    expect(login.contents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: 'deny' })
    expect(login.navigate(event, callback.replace('code.', 'untrusted.'))).toHaveBeenCalledOnce()
    expect(login.navigate(event, callback.replace('https:', 'http:'))).toHaveBeenCalledOnce()
    expect(login.navigate(event, callback, false)).toHaveBeenCalledOnce()
    expect(login.request).toHaveBeenCalledTimes(1)
    expect(login.navigate(event, callback)).toHaveBeenCalledOnce()
    expect(login.navigate(event, callback)).toHaveBeenCalledOnce()
    await expect(login.result).resolves.toBe('authenticated')
    expect(login.contents.close).toHaveBeenCalledOnce()
    expect(login.request).toHaveBeenCalledTimes(2)
    expect(login.request).toHaveBeenLastCalledWith(route + 'callback', expect.objectContaining({
      method: 'POST', redirect: 'error', body: JSON.stringify({ callback }),
      headers: expect.objectContaining({ Authorization: 'Bearer fixture-local', 'x-echoflow-site-session-bridge': 'fixture-bridge' }),
    }))
  })

  it.each(['cancel', 'close', 'timeout', 'bad state'])('discards the pending session on %s', async action => {
    vi.useFakeTimers()
    // Bun counts AbortSignal.timeout for the mocked HTTP requests as fake timers.
    // Isolate the login window's own deadline and verify that it is cleared.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal)
    const login = open()
    await login.loading
    if (action === 'cancel') login.host.cancel('attempt')
    if (action === 'close') login.contents.emit('destroyed')
    if (action === 'timeout') vi.advanceTimersByTime(300_000)
    if (action === 'bad state') login.navigate('will-redirect', callback.replace(state, 'wrong'))
    await expect(login.result).resolves.toBe(action === 'timeout' || action === 'bad state' ? 'failed' : 'cancelled')
    expect(login.request).toHaveBeenCalledTimes(2)
    expect(login.request).toHaveBeenLastCalledWith(route + 'cancel', expect.objectContaining({ body: JSON.stringify({ state }) }))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects a different authorization origin before opening the view', async () => {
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
