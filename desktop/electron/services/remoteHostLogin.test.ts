// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { relayRemoteLogin } from './remoteHostLogin'

const state = 'state-for-a-local-test-only'
function flow(port: number) {
  const url = new URL('https://auth.x.ai/oauth2/authorize')
  url.searchParams.set('state', state)
  url.searchParams.set('redirect_uri', 'http://127.0.0.1:' + port + '/callback')
  return { authorizeUrl: url.href, state }
}

it('opens the consent URL only after binding the callback and relays one matching code to the original host', async () => {
  const controller = new AbortController()
  const statuses: number[] = []
  let callback = ''
  const request = vi.fn(async (path: string, input: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (path === '/login/start') return flow(Number(input.port))
    return { ok: true }
  })
  let callbackDone!: () => void
  const completed = new Promise<void>(resolve => { callbackDone = resolve })
  await relayRemoteLogin('grok', controller.signal, request, async url => {
    callback = new URL(url).searchParams.get('redirect_uri')!
    statuses.push((await fetch(callback + '?code=sample&state=other')).status)
    statuses.push((await fetch(callback + '?code=sample&state=' + state + '&state=other')).status)
    statuses.push((await fetch(callback + '?code=sample&state=' + state)).status)
    callbackDone()
  })
  await completed
  expect(statuses).toEqual([400, 400, 200])
  expect(request).toHaveBeenCalledTimes(2)
  expect(request).toHaveBeenLastCalledWith('/login/complete', { state, code: 'sample' }, expect.any(AbortSignal))
  await expect(fetch(callback)).rejects.toThrow()
})

it('cancels the attempt when the host changes or a supplied account URL is not the official one', async () => {
  for (const bad of [false, true]) {
    const controller = new AbortController()
    const calls: string[] = []
    const open = vi.fn(async () => controller.abort())
    const request = async (path: string, input: Record<string, unknown>) => {
      calls.push(path)
      const response = flow(Number(input.port))
      if (bad) response.authorizeUrl = response.authorizeUrl.replace('auth.x.ai', 'other.test')
      return response
    }
    await expect(relayRemoteLogin('grok', controller.signal, request, open)).rejects.toThrow()
    expect(open).toHaveBeenCalledTimes(bad ? 0 : 1)
    expect(calls).toEqual(['/login/start', '/login/cancel'])
  }
})

it('reports a lost sign-in receipt after exchange without submitting the code again', async () => {
  const calls: string[] = []
  const request = async (path: string, input: Record<string, unknown>) => {
    calls.push(path)
    if (path === '/login/start') return flow(Number(input.port))
    throw new Error('reply lost')
  }
  const result = relayRemoteLogin('grok', new AbortController().signal, request, async address => {
    const callback = new URL(address).searchParams.get('redirect_uri')!
    await fetch(callback + '?code=sample&state=' + state)
  })
  await expect(result).rejects.toMatchObject({ code: 'loginUnknown' })
  expect(calls).toEqual(['/login/start', '/login/complete'])
})
