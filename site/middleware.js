export const config = { matcher: ['/oauth/callback'] }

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
  const nonceBytes = crypto.getRandomValues(new Uint8Array(18))
  const nonce = Array.from(nonceBytes, byte => byte.toString(16).padStart(2, '0')).join('')
  const scriptUrl = JSON.stringify(wakeUrl).replace(/</g, '\\u003c')
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>EchoFlow Code</title>' +
    '<style nonce="' + nonce + '">body{color-scheme:light dark;font:16px/1.6 system-ui;color:CanvasText;background:Canvas;margin:15vh auto;padding:24px;max-width:430px}h1{font-size:24px}a{display:inline-block;border-radius:24px;padding:10px 22px;background:CanvasText;color:Canvas;text-decoration:none}</style>' +
    '<h1>EchoFlow Code</h1><p>正在返回 EchoFlow Code。若应用没有自动打开，请点击下方按钮。<br>Returning to EchoFlow Code. If it does not open, use the button below.</p>' +
    '<a id="open-app" href="' + escapeHtmlAttribute(wakeUrl) + '">打开 EchoFlow Code</a>' +
    '<script nonce="' + nonce + '">history.replaceState(null,"",location.pathname);location.assign(' + scriptUrl + ')</script></html>'

  return new Response(html, {
    headers: {
      ...callbackHeaders,
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'",
    },
  })
}

function handleCallback(request) {
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== callbackOrigin || url.search.length > 8192) {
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

export function middleware({ request, next }) {
  if (new URL(request.url).pathname !== '/oauth/callback') return next()
  return handleCallback(request)
}
