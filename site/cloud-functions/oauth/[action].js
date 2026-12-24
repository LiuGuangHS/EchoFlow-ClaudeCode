import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import * as oauth from 'oauth4webapi'
import { z } from 'zod'

const issuer = 'https://expapi.echoflowai.cc'
const server = {
  issuer,
  token_endpoint: issuer + '/api/v1/app-oauth/token',
  revocation_endpoint: issuer + '/api/v1/app-oauth/revoke',
}
const client = { client_id: 'app_81d7e757b3248c5a7a2c' }
const origin = 'https://code.echoflow.cn'
const redirectUri = origin + '/oauth/callback'
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
}
const randomValue = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const refreshRequest = z.strictObject({ refreshToken: z.string().min(1).max(4096) })
const requests = {
  '/oauth/start': z.strictObject({ state: randomValue, codeChallenge: randomValue }),
  '/oauth/token': z.strictObject({
    state: randomValue, code: z.string().min(1).max(2048), verifier: randomValue,
    ticket: z.string().regex(/^\d{13}\.[A-Za-z0-9_-]{43}$/),
  }),
  '/oauth/refresh': refreshRequest,
  '/oauth/revoke': refreshRequest,
}
const invalidGrants = new Set(['invalid_grant', 'invalid_token', 'binding_disabled', 'app_disabled', 'insufficient_scope'])

function reply(data, status = 200) {
  return Response.json(data, { status, headers })
}

// Sub2API v2.32.1 uses Go Request.BasicAuth without form-decoding. The library's
// ClientSecretBasic encodes underscores in both the app ID and the secret as %5F.
function clientAuth(secret) {
  return (_server, client, _body, headers) => {
    headers.set('Authorization', 'Basic ' + Buffer.from(client.client_id + ':' + secret).toString('base64'))
  }
}

// Bind each short-lived start ticket to this desktop's state and S256 challenge.
// Only refresh tokens issued by this function may use the confidential client.
function signature(secret, purpose, ...fields) {
  return createHmac('sha256', secret).update(JSON.stringify([client.client_id, purpose, ...fields])).digest('base64url')
}

function matches(actual, expected) {
  return actual.length === expected.length && timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}

function tokenResponse(secret, grant) {
  const { access_token, refresh_token, token_type, expires_in, scope } = grant
  return reply({
    access_token, token_type, expires_in, scope,
    refresh_token: refresh_token && signature(secret, 'refresh', refresh_token) + '.' + refresh_token,
  })
}

async function handleGrant(path, data, secret) {
  if (path === '/oauth/start') {
    const expiry = String(Date.now() + 300_000)
    const proof = signature(secret, 'start', expiry, data.state, data.codeChallenge)
    return reply({ ticket: expiry + '.' + proof })
  }

  const auth = clientAuth(secret)
  const options = { signal: AbortSignal.timeout(9000) }
  if (path === '/oauth/token') {
    const [expiry, proof] = data.ticket.split('.')
    const challenge = await oauth.calculatePKCECodeChallenge(data.verifier)
    if (Number(expiry) <= Date.now() || !matches(proof, signature(secret, 'start', expiry, data.state, challenge))) {
      return reply({ error: 'invalid_grant' }, 400)
    }
    const params = new URLSearchParams({ code: data.code, state: data.state })
    const validated = oauth.validateAuthResponse(server, client, params, data.state)
    const result = await oauth.authorizationCodeGrantRequest(server, client, auth, validated,
      redirectUri, data.verifier, options)
    return tokenResponse(secret, await oauth.processAuthorizationCodeResponse(server, client, result))
  }

  const handle = /^([A-Za-z0-9_-]{43})\.(\S+)$/.exec(data.refreshToken)
  if (!handle || !matches(handle[1], signature(secret, 'refresh', handle[2]))) {
    return reply({ error: 'invalid_grant' }, 400)
  }
  const refreshToken = handle[2]
  if (path === '/oauth/revoke') {
    const result = await oauth.revocationRequest(server, client, auth, refreshToken, options)
    await oauth.processRevocationResponse(result)
    return reply({ revoked: true })
  }
  const result = await oauth.refreshTokenGrantRequest(server, client, auth, refreshToken, options)
  return tokenResponse(secret, await oauth.processRefreshTokenResponse(server, client, result))
}

// Makers recreates the route module per request. Share only bounded counters
// keyed by the platform's client IP across requests on this Node instance.
const attempts = globalThis[Symbol.for('echoflowsihub.oauth.attempts')] ??= new Map()
function rateLimited(ip) {
  const now = Date.now()
  const bucket = attempts.get(ip)
  if (bucket?.until > now) return ++bucket.count > 60
  if (attempts.size >= 4096) attempts.delete(attempts.keys().next().value)
  attempts.set(ip, { count: 1, until: now + 60_000 })
  return false
}

const maxBodyBytes = 8192

async function readGrantRequest(request, schema) {
  // Makers may expose parsed JSON or a standard Fetch body stream.
  let value = await request.body
  if (typeof value?.getReader === 'function') {
    const chunks = []
    let bytes = 0
    for await (const chunk of value) {
      bytes += chunk.byteLength
      if (bytes > maxBodyBytes) return reply({ error: 'invalid_request' }, 413)
      chunks.push(chunk)
    }
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : reply({ error: 'invalid_request' }, 400)
}

function escapeHtmlAttribute(value) {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character])
}

function callbackPage(state, code, denied) {
  const wake = new URL('echoflowcode://oauth/callback')
  if (denied) wake.searchParams.set('error', 'access_denied')
  else wake.searchParams.set('code', code)
  wake.searchParams.set('state', state)
  const wakeUrl = wake.href
  const nonce = randomBytes(18).toString('base64')
  const scriptUrl = JSON.stringify(wakeUrl).replace(/</g, '\\u003c')
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>EchoFlow Code</title>' +
    '<style nonce="' + nonce + '">body{color-scheme:light dark;font:16px/1.6 system-ui;color:CanvasText;background:Canvas;margin:15vh auto;padding:24px;max-width:430px}h1{font-size:24px}a{display:inline-block;border-radius:24px;padding:10px 22px;background:CanvasText;color:Canvas;text-decoration:none}</style>' +
    '<h1>EchoFlow Code</h1><p>正在返回 EchoFlow Code。若应用没有自动打开，请点击下方按钮。<br>Returning to EchoFlow Code. If it does not open, use the button below.</p>' +
    '<a id="open-app" href="' + escapeHtmlAttribute(wakeUrl) + '">打开 EchoFlow Code</a>' +
    '<script nonce="' + nonce + '">history.replaceState(null,"",location.pathname);location.assign(' + scriptUrl + ')</script></html>'
  return new Response(html, {
    headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': headers['Content-Security-Policy'] + "; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'" },
  })
}

function browserCallback(params, secret) {
  if (!secret) return reply({ error: 'not_configured' }, 503)
  const state = params.get('state')
  const code = params.get('code')
  const error = params.get('error')
  const allowed = new Set(['state', 'code', 'error', 'iss', 'error_description'])
  if (!randomValue.safeParse(state).success || new Set(params.keys()).size !== params.size ||
      [...params.keys()].some(key => !allowed.has(key)) ||
      (params.has('iss') && params.get('iss') !== issuer) ||
      params.has('code') === params.has('error') || code?.length > 2048 ||
      (params.has('error_description') && params.get('error_description').length > 2048)) {
    return reply({ error: 'invalid_request' }, 400)
  }

  if (params.has('error')) {
    if (error !== 'access_denied') return reply({ error: 'invalid_request' }, 400)
    return callbackPage(state, undefined, true)
  }

  try {
    const validated = oauth.validateAuthResponse(server, client, params, state)
    if (validated.getAll('code').length !== 1 || !validated.get('code')?.trim()) {
      return reply({ error: 'invalid_request' }, 400)
    }
  } catch {
    return reply({ error: 'invalid_request' }, 400)
  }
  return callbackPage(state, code, false)
}

export async function onRequest({ request, env, clientIp }) {
  const url = new URL(request.url)
  // Makers rewrites Host to the internal origin and supplies the public host separately.
  const publicHost = request.headers.get('eo-pages-host')
  // Makers proxies append their own protocol after the client's protocol.
  const protocol = request.headers.get('x-forwarded-proto')?.split(',', 1)[0].trim().toLowerCase() ?? 'https'
  const publicOrigin = publicHost === null ? url.origin : 'https://' + publicHost.toLowerCase()
  if (protocol !== 'https' || publicOrigin !== origin) return reply({ error: 'forbidden' }, 403)
  if (request.method === 'GET' && url.pathname === '/oauth/launch' && !url.search) {
    return new Response(null, { status: 302, headers: { ...headers, Location: 'echoflowcode://open' } })
  }
  const secret = env?.ECHOFLOWSIHUB_OAUTH_CLIENT_SECRET?.trim()
  if (request.method === 'GET' && url.pathname === '/oauth/callback') {
    if (rateLimited(clientIp)) return reply({ error: 'rate_limited' }, 429)
    const forwarded = request.headers.get('x-echoflowsihub-callback')
    if (url.search.length > 8192 || (forwarded && url.search)) return reply({ error: 'invalid_request' }, 400)
    if (forwarded && forwarded.length > 8192) return reply({ error: 'invalid_request' }, 400)
    const params = forwarded
      ? new URLSearchParams(forwarded.startsWith('?') ? forwarded.slice(1) : forwarded)
      : url.searchParams
    return browserCallback(params, secret)
  }
  const schema = requests[url.pathname]
  if (!schema || url.search) return reply({ error: 'not_found' }, 404)
  if (request.method !== 'POST') return reply({ error: 'invalid_request' }, 405)
  if (request.headers.has('origin') || request.headers.has('authorization')) return reply({ error: 'forbidden' }, 403)
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return reply({ error: 'invalid_request' }, 415)
  if (Number(request.headers.get('content-length')) > maxBodyBytes) return reply({ error: 'invalid_request' }, 413)
  if (rateLimited(clientIp)) return reply({ error: 'rate_limited' }, 429)
  if (!secret) return reply({ error: 'not_configured' }, 503)
  const body = await readGrantRequest(request, schema).catch(() => reply({ error: 'invalid_request' }, 400))
  if (body instanceof Response) return body
  try {
    return await handleGrant(url.pathname, body, secret)
  } catch (error) {
    if (error instanceof oauth.ResponseBodyError && invalidGrants.has(error.error)) {
      return reply({ error: 'invalid_grant' }, 400)
    }
    if ((error instanceof oauth.ResponseBodyError && error.error === 'invalid_client') ||
        (error instanceof oauth.WWWAuthenticateChallengeError && error.status === 401)) {
      return reply({ error: 'not_configured' }, 503)
    }
    return reply({ error: 'unavailable' }, 502)
  }
}
