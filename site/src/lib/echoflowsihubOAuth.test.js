import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import * as oauth from 'oauth4webapi'
import { onRequest } from '../../cloud-functions/oauth/[action].js'
import { middleware } from '../../middleware.js'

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

function callback(query, requestOrigin = origin, method = 'GET', requestHeaders = {}) {
  return middleware({
    request: new Request(requestOrigin + '/oauth/callback' + (query ? '?' + query : ''), {
      method, headers: requestHeaders,
    }),
    next: () => new Response(null, { status: 204 }),
  })
}

test('launch opens only EchoFlowCode, an unexpected browser callback never forwards authorization data', async () => {
  const launch = await call('launch')
  assert.equal(launch.status, 302)
  assert.equal(launch.headers.get('location'), 'echoflowcode://open')
  assert.equal((await call('launch?to=https://example.org')).status, 404)
  const fallback = await callback('code=sensitive-code&state=sensitive-state')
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
  const start = await forwarded('start', {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ state, codeChallenge }),
  })
  assert.equal(start.status, 200)
  assert.equal((await forwarded('launch', { headers: { 'eo-pages-host': 'code.echoflow.cn' } })).status, 302)
})

test('uses the first forwarded protocol across Makers hops for the OAuth routes', async () => {
  const headers = { 'eo-pages-host': 'code.echoflow.cn', 'x-forwarded-proto': 'HTTPS , http' }
  const forwarded = (path, init) => onRequest({
    request: new Request('http://internal.example/oauth/' + path, { headers, ...init }),
    env, clientIp: '192.0.2.41',
  })
  assert.equal((await forwarded('launch')).status, 302)
  const start = await forwarded('start', {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ state, codeChallenge }),
  })
  assert.equal(start.status, 200)
  assert.match((await start.json()).ticket, /^\d{13}\.[\w-]{43}$/)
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
  assert.equal((await call('revoke', { refreshToken: grant.refresh_token })).status, 200)
  assert.equal(requests[2].url, 'https://expapi.echoflowai.cc/api/v1/app-oauth/revoke')
  assert.equal(requests[2].options.body.get('token'), 'fixture_refresh')
})

test('legacy token errors keep their OAuth mapping even when the issuer returns 404', async t => {
  const upstream = t.mock.method(globalThis, 'fetch')
  for (const [status, error, expectedStatus, expectedError] of [
    [400, 'invalid_grant', 400, 'invalid_grant'],
    [401, 'invalid_client', 503, 'not_configured'],
    [404, 'not_found', 502, 'unavailable'],
  ]) {
    upstream.mock.mockImplementation(async () => Response.json({ error }, { status }))
    const { ticket } = await (await call('start', { state, codeChallenge })).json()
    const response = await call('token', { state, verifier, ticket, code: 'fixture-code' })
    assert.equal(response.status, expectedStatus)
    assert.deepEqual(await response.json(), { error: expectedError })
  }
})

test('callback returns a nonce-protected auto-open page with an encoded manual deep link', async () => {
  const code = '</script><img src=x onerror=alert(1)>'
  const response = await callback('state=' + state + '&code=' + encodeURIComponent(code) + '&iss=' + encodeURIComponent('https://expapi.echoflowai.cc'))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.match(response.headers.get('cache-control'), /no-store/)
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  const html = await response.text()
  const clearIndex = html.indexOf('history.replaceState(null,"",location.pathname)')
  const openIndex = html.indexOf('location.assign(')
  assert.ok(clearIndex >= 0 && openIndex > clearIndex)
  const scriptUrl = JSON.parse(html.slice(openIndex + 'location.assign('.length, html.indexOf(')</script>', openIndex)))
  const wake = new URL(scriptUrl)
  assert.equal(wake.protocol, 'echoflowcode:')
  assert.equal(wake.pathname, '/callback')
  assert.equal(wake.searchParams.get('code'), code)
  assert.equal(wake.searchParams.get('state'), state)
  assert.equal(html.includes('<img src=x onerror=alert(1)>'), false)
  assert.match(html, /id="open-app" href="echoflowcode:\/\/oauth\/callback\?code=/)
  const nonce = /<script nonce="([^"]+)"/.exec(html)?.[1]
  assert.ok(nonce)
  assert.ok(response.headers.get('content-security-policy').includes("script-src 'nonce-" + nonce + "'"))
  assert.doesNotMatch(JSON.stringify([...response.headers]), /fixture_only|fixture-code|<\/script>/)
})

test('browser callback is sent once to the local opener that confirms the login state', async () => {
  const response = await callback('state=' + state + '&code=fixture-code')
  const script = /<script nonce="[^"]+">([\s\S]+?)<\/script>/.exec(await response.text())[1]
  const sent = []
  const opener = { postMessage: (data, target) => sent.push({ ...data, target }) }
  const listeners = new Set()
  const window = {
    opener,
    addEventListener: (name, listener) => listeners.add(listener),
    removeEventListener: (name, listener) => listeners.delete(listener),
    close() {},
  }
  runInNewContext(script, { window, history: { replaceState() {} }, location: { pathname: '/oauth/callback' }, setTimeout() {} })
  assert.deepEqual(sent, [{ source: 'echoflow-sihub-oauth-ready', target: '*' }])
  const localOrigin = 'http://127.0.0.1:1420'
  const confirm = (origin, value = state, source = opener) => {
    for (const listener of listeners) listener({ origin, source, data: { source: 'echoflow-sihub-oauth-request', state: value } })
  }
  confirm('https://localhost.example.org')
  confirm(localOrigin, 'stale')
  confirm(localOrigin, state, {})
  assert.equal(sent.length, 1)
  confirm(localOrigin)
  confirm(localOrigin)
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1], {
    source: 'echoflow-sihub-oauth',
    callback: origin + '/oauth/callback?code=fixture-code&state=' + state,
    target: localOrigin,
  })
})

test('callback denial forwards only access_denied and state', async () => {
  const description = 'sensitive-provider-description'
  const response = await callback('state=' + state + '&error=access_denied&error_description=' + description)
  assert.equal(response.status, 200)
  const html = await response.text()
  const openIndex = html.indexOf('location.assign(')
  const wake = new URL(JSON.parse(html.slice(openIndex + 'location.assign('.length, html.indexOf(')</script>', openIndex))))
  assert.deepEqual([...wake.searchParams.entries()], [['error', 'access_denied'], ['state', state]])
  assert.equal(html.includes(description), false)
})

test('callback rejects bad state, issuer, duplicate and unexpected parameters without echoing them', async () => {
  for (const query of [
    'state=short&code=private-code',
    'state=' + state + '&state=' + state + '&code=private-code',
    'state=' + state + '&code=private-code&code=private-code',
    'state=' + state + '&code=private-code&iss=https://other.example',
    'state=' + state + '&code=private-code&access_token=private-token',
    'state=' + state + '&code=private-code&error=access_denied',
    'state=' + state + '&error=temporarily_unavailable&error_description=private-detail',
    'state=' + state + '&error=access_denied&error_description=' + 'x'.repeat(2049),
  ]) {
    const response = await callback(query)
    assert.equal(response.status, 400, query.slice(0, 80))
    assert.doesNotMatch(await response.text(), /private-code|private-token|private-detail/)
    assert.equal(response.headers.has('location'), false)
  }
})

test('callback middleware responds at the edge without forwarding authorization data to the Node route', async () => {
  const response = await callback('state=' + state + '&code=fixture-code')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  const html = await response.text()
  assert.match(html, /echoflowcode:\/\/oauth\/callback\?code=fixture-code/)
  assert.match(html, /window\.opener\.postMessage/)
  assert.match(html, /echoflow-sihub-oauth/)
  assert.equal((await callback('state=' + state + '&code=fixture-code', 'https://preview.example')).status, 400)
  assert.equal((await callback('state=' + state + '&code=fixture-code', origin, 'POST')).status, 400)
  assert.equal((await callback('code=' + 'x'.repeat(8192))).status, 400)
  assert.equal((await callback('state=' + state + '&code=fixture-code', 'https://agentmates.echoflow.cn')).status, 200)
})

test('legacy domain 301s public pages while preserving OAuth POST and update endpoints', () => {
  const run = (url, method = 'GET') => middleware({
    request: new Request(url, { method }),
    next: () => new Response(null, { status: 204 }),
  })
  const redirected = run('https://code.echoflow.cn/start/first-session?lang=zh')
  assert.equal(redirected.status, 301)
  assert.equal(redirected.headers.get('location'), 'https://agentmates.echoflow.cn/start/first-session?lang=zh')

  const update = run('https://code.echoflow.cn/update/latest.yml')
  assert.equal(update.status, 204)
  assert.equal(update.headers.get('location'), null)

  const oauthPost = run('https://code.echoflow.cn/oauth/token', 'POST')
  assert.equal(oauthPost.status, 204)
  assert.equal(oauthPost.headers.get('location'), null)

  const primary = run('https://agentmates.echoflow.cn/desktop/index')
  assert.equal(primary.status, 204)
})
