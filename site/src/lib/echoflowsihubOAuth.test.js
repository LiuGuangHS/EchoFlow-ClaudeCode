import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as oauth from 'oauth4webapi'
import { onRequest } from '../../cloud-functions/oauth/[action].js'

const origin = 'https://code.echoflow.cn'
const env = { ECHOFLOWSIHUB_OAUTH_CLIENT_SECRET: 'fixture_only' }
const state = oauth.generateRandomState()
const verifier = oauth.generateRandomCodeVerifier()
const codeChallenge = await oauth.calculatePKCECodeChallenge(verifier)

function call(path, body, headers = {}, clientIp = '192.0.2.1') {
  const request = new Request(origin + '/oauth/' + path, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...headers },
  })
  // The EdgeOne Node runtime exposes the pre-parsed JSON on its enhanced Request.
  Object.defineProperty(request, 'body', { value: Promise.resolve(body) })
  return onRequest({ request, env, clientIp })
}

test('launch opens only EchoFlowCode, an unexpected browser callback never forwards authorization data', async () => {
  const launch = await call('launch')
  assert.equal(launch.status, 302)
  assert.equal(launch.headers.get('location'), 'echoflowcode://open')
  assert.equal((await call('launch?to=https://example.org')).status, 404)
  const fallback = await call('callback?code=sensitive-code&state=sensitive-state')
  assert.equal(fallback.headers.get('referrer-policy'), 'no-referrer')
  assert.match(fallback.headers.get('cache-control'), /no-store/)
  assert.equal(fallback.headers.has('location'), false)
  assert.doesNotMatch(await fallback.text(), /sensitive/)
})

test('uses the Makers public host for launch, callback and login behind the internal origin', async () => {
  const headers = { 'eo-pages-host': 'code.echoflow.cn', 'x-forwarded-proto': 'https' }
  const forwarded = (path, init) => onRequest({
    request: new Request('http://internal.example/oauth/' + path, { headers, ...init }),
    env, clientIp: '192.0.2.4',
  })
  const launch = await forwarded('launch')
  assert.equal(launch.status, 302)
  assert.equal(launch.headers.get('location'), 'echoflowcode://open')
  assert.equal((await forwarded('callback')).status, 200)
  const start = await forwarded('start', {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ state, codeChallenge }),
  })
  assert.equal(start.status, 200)
  assert.equal((await forwarded('launch', { headers: { 'eo-pages-host': 'code.echoflow.cn' } })).status, 302)
})

test('refuses preview hosts, plain HTTP and untrusted forwarding headers', async () => {
  for (const [base, headers] of [
    [origin, { 'eo-pages-host': 'preview.example' }],
    [origin, { 'eo-pages-host': 'code.echoflow.cn', 'x-forwarded-proto': 'http' }],
    [origin, { 'eo-pages-host': 'code.echoflow.cn,preview.example' }],
    ['https://preview.example', { 'x-forwarded-host': 'code.echoflow.cn' }],
    ['http://code.echoflow.cn', {}],
  ]) {
    const request = new Request(base + '/oauth/launch', { headers })
    assert.equal((await onRequest({ request, env })).status, 403)
  }
})

test('accepts a standard Fetch request as well as the pre-parsed Makers body', async () => {
  const start = body => onRequest({
    request: new Request(origin + '/oauth/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    }),
    clientIp: '192.0.2.3', env,
  })
  const valid = JSON.stringify({ state, codeChallenge })
  const response = await start(valid)
  assert.equal(response.status, 200)
  assert.match((await response.json()).ticket, /^\d{13}\.[\w-]{43}$/)
  assert.equal((await start('{')).status, 400)
  assert.equal((await start(valid + ' '.repeat(8192))).status, 413)
})

test('accepts only bounded desktop requests for the fixed grant endpoints', async () => {
  const body = { state, codeChallenge }
  assert.equal((await call('start')).status, 405)
  assert.equal((await call('start', body, { origin })).status, 403)
  assert.equal((await call('start', body, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await call('start', body, { 'content-length': '12000' })).status, 413)
  assert.equal((await call('start', { ...body, redirect_uri: 'https://other.example' })).status, 400)
  assert.equal((await call('refresh', { refreshToken: 'unknown', client_id: 'different' })).status, 400)
  assert.equal((await call('other', body)).status, 404)
  for (let i = 0; i < 60; i++) assert.equal((await call('start', body, {}, '192.0.2.2')).status, 200)
  // Makers initializes the route module again for each request on a warm instance.
  const next = await import('../../cloud-functions/oauth/[action].js?next-request')
  const request = new Request(origin + '/oauth/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  assert.equal((await next.onRequest({ request, env, clientIp: '192.0.2.2' })).status, 429)
})

test('binds the expiring ticket to both state and S256 and refuses unsigned refresh and revoke', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected upstream request') })
  const { ticket } = await (await call('start', { state, codeChallenge })).json()
  const grant = { state, code: 'fixture-code', verifier, ticket }
  assert.equal((await call('token', { ...grant, verifier: oauth.generateRandomCodeVerifier() })).status, 400)
  assert.equal((await call('token', { ...grant, state: oauth.generateRandomState() })).status, 400)
  t.mock.method(Date, 'now', () => Number(ticket.split('.')[0]) + 1)
  assert.equal((await call('token', grant)).status, 400)
  for (const action of ['refresh', 'revoke']) {
    const result = await call(action, { refreshToken: 'art_untrusted' })
    assert.deepEqual(await result.json(), { error: 'invalid_grant' })
  }
  assert.equal(upstream.mock.callCount(), 0)
})

test('uses raw Basic only at the fixed issuer and returns a narrow no-store response', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options })
    return Response.json({
      access_token: 'fixture_access', refresh_token: 'fixture_refresh', token_type: 'Bearer',
      expires_in: 120, other_field: 'private',
    })
  })
  const { ticket } = await (await call('start', { state, codeChallenge })).json()
  const result = await call('token', { state, verifier, ticket, code: 'fixture' })
  assert.equal(result.status, 200)
  assert.match(result.headers.get('cache-control'), /no-store/)
  const grant = await result.json()
  assert.equal(grant.access_token, 'fixture_access')
  assert.equal(grant.other_field, undefined)
  assert.doesNotMatch(JSON.stringify(grant), /fixture_only/)
  const [{ url, options }] = requests
  assert.equal(url, 'https://expapi.echoflowai.cc/api/v1/app-oauth/token')
  assert.equal(options.redirect, 'manual')
  assert.equal(options.body.get('redirect_uri'), origin + '/oauth/callback')
  assert.equal(options.body.get('code_verifier'), verifier)
  assert.equal(options.body.has('client_secret'), false)
  assert.equal(options.headers.authorization, 'Basic ' + Buffer.from('app_81d7e757b3248c5a7a2c:fixture_only').toString('base64'))
  const tampered = grant.refresh_token + 'changed'
  assert.equal((await call('refresh', { refreshToken: tampered })).status, 400)
  assert.equal(requests.length, 1)
  assert.equal((await call('refresh', { refreshToken: grant.refresh_token })).status, 200)
  assert.equal(requests[1].options.body.get('refresh_token'), 'fixture_refresh')
})
