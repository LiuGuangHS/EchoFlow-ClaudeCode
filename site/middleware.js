export const config = { matcher: ['/', '/((?!_edgeone|assets|images|favicon).*)'] }

const primaryOrigin = 'https://agentmates.echoflow.cn'
const callbackOrigin = 'https://code.echoflow.cn'
const issuer = 'https://expapi.echoflowai.cc'
const callbackHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Type': 'text/html; charset=utf-8',
}

function escapeHtmlAttribute(value) {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character])
}

function invalidCallback() {
  return new Response('Invalid OAuth callback.', {
    status: 400,
    headers: {
      ...callbackHeaders,
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    },
  })
}

function callbackPage(state, code, denied) {
  const wake = new URL('echoflowcode://oauth/callback')
  if (denied) wake.searchParams.set('error', 'access_denied')
  else wake.searchParams.set('code', code)
  wake.searchParams.set('state', state)

  const wakeUrl = wake.href
  const callbackUrl = new URL('https://code.echoflow.cn/oauth/callback')
  if (denied) callbackUrl.searchParams.set('error', 'access_denied')
  else callbackUrl.searchParams.set('code', code)
  callbackUrl.searchParams.set('state', state)
  const nonceBytes = crypto.getRandomValues(new Uint8Array(18))
  const nonce = Array.from(nonceBytes, byte => byte.toString(16).padStart(2, '0')).join('')
  const scriptUrl = JSON.stringify(wakeUrl).replace(/</g, '\\u003c')
  const browserCallbackUrl = JSON.stringify(callbackUrl.href).replace(/</g, '\\u003c')
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>EchoFlow AgentMates</title>' +
    '<style nonce="' + nonce + '">body{color-scheme:light dark;font:16px/1.6 system-ui;color:CanvasText;background:Canvas;margin:15vh auto;padding:24px;max-width:430px}h1{font-size:24px}a{display:inline-block;border-radius:24px;padding:10px 22px;background:CanvasText;color:Canvas;text-decoration:none}</style>' +
    '<h1>EchoFlow AgentMates</h1><p>正在返回 EchoFlow AgentMates。若应用没有自动打开，请点击下方按钮。<br>Returning to EchoFlow AgentMates. If it does not open, use the button below.</p>' +
    '<a id="open-app" href="' + escapeHtmlAttribute(wakeUrl) + '">打开 EchoFlow AgentMates</a>' +
    '<script nonce="' + nonce + '">history.replaceState(null,"",location.pathname);if(window.opener&&!window.opener.closed){window.opener.postMessage({source:"echoflow-sihub-oauth",callback:' + browserCallbackUrl + '},"*");setTimeout(()=>window.close(),50)}else location.assign(' + scriptUrl + ')</script></html>'

  return new Response(html, {
    headers: {
      ...callbackHeaders,
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'",
    },
  })
}

function handleCallback(request, expectedOrigin) {
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== expectedOrigin || url.search.length > 8192) {
    return invalidCallback()
  }

  const params = url.searchParams
  const state = params.get('state')
  const code = params.get('code')
  const error = params.get('error')
  const allowed = new Set(['state', 'code', 'error', 'iss', 'error_description'])
  if (!/^[A-Za-z0-9_-]{43}$/.test(state ?? '') || new Set(params.keys()).size !== params.size ||
      [...params.keys()].some(key => !allowed.has(key)) ||
      (params.has('iss') && params.get('iss') !== issuer) ||
      params.has('code') === params.has('error') || code?.length > 2048 ||
      (params.has('error_description') && params.get('error_description').length > 2048)) {
    return invalidCallback()
  }

  if (params.has('error')) {
    if (error !== 'access_denied') return invalidCallback()
    return callbackPage(state, undefined, true)
  }
  if (!code?.trim()) return invalidCallback()
  return callbackPage(state, code, false)
}

export function middleware({ request, next, rewrite }) {
  const url = new URL(request.url)
  const legacyOrigin = new URL(callbackOrigin).origin
  const currentOrigin = new URL(primaryOrigin).origin
  const updateMatch = /^\/update\/([^/]+)$/.exec(url.pathname)
  const updateFile = updateMatch ? decodeURIComponent(updateMatch[1]) : null
  const isChannelFile = updateFile !== null && [
    'latest.yml',
    'latest-mac.yml',
    'latest-linux.yml',
    'latest-linux-arm64.yml',
  ].includes(updateFile)
  if (isChannelFile && typeof rewrite === 'function' && (request.method === 'GET' || request.method === 'HEAD')) {
    return rewrite('/update-metadata?file=' + encodeURIComponent(updateFile))
  }
  // OAuth token grants and update metadata never use 301/302 (POST bodies are
  // dropped on 301/302); serve them directly on both domains.
  if (url.origin === legacyOrigin && (url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/update/') || (request.method !== 'GET' && request.method !== 'HEAD'))) {
    if (url.pathname === '/oauth/callback') return handleCallback(request, legacyOrigin)
    return next()
  }
  if (url.origin === legacyOrigin) {
    const target = new URL(url.pathname + url.search, primaryOrigin)
    return Response.redirect(target.href, 301)
  }
  if (url.pathname === '/oauth/callback') {
    return handleCallback(request, url.origin === currentOrigin ? currentOrigin : primaryOrigin)
  }
  return next()
}
