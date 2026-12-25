export const config = { matcher: ['/', '/((?!_edgeone|assets|images|favicon).*)'] }

const primaryOrigin = 'https://agentmates.echoflow.cn'
const callbackOrigin = 'https://code.echoflow.cn'
const releaseDownloadBase = 'https://github.com/LiuGuangHS/EchoFlow-AgentMates/releases/download/'
const issuer = 'https://expapi.echoflowai.cc'
const channelFiles = ['latest.yml', 'latest-mac.yml', 'latest-linux.yml', 'latest-linux-arm64.yml']
const updateAssetPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:exe|dmg|zip|appimage|deb|rpm|blockmap)$/i
const releaseAssetVersionPattern = /-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-(?=(?:win|mac|linux)-)/

function requestOrigin(request) {
  const eoHost = request.headers.get('eo-pages-host')?.trim()
  const headerHost = eoHost || request.headers.get('host')?.trim()
  if (headerHost) {
    const protoHeader = request.headers.get('x-forwarded-proto')?.split(',', 1)[0]?.trim().toLowerCase()
    const protocol = protoHeader === 'http' || protoHeader === 'https' ? protoHeader : 'https'
    return `${protocol}://${headerHost.toLowerCase()}`
  }
  return new URL(request.url).origin
}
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

function releaseAssetUrl(assetName) {
  const match = releaseAssetVersionPattern.exec(assetName)
  if (!match) return null
  return `${releaseDownloadBase}v${match[1]}/${encodeURIComponent(assetName)}`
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
  const callbackUrl = new URL('/oauth/callback', callbackOrigin)
  callbackUrl.search = wake.search
  const nonceBytes = crypto.getRandomValues(new Uint8Array(18))
  const nonce = Array.from(nonceBytes, byte => byte.toString(16).padStart(2, '0')).join('')
  const scriptUrl = JSON.stringify(wakeUrl).replace(/</g, '\\u003c')
  const browserCallbackUrl = JSON.stringify(callbackUrl.href).replace(/</g, '\\u003c')
  const handoff = String.raw`history.replaceState(null,"",location.pathname)
    if (window.opener && !window.opener.closed) {
      const receive = event => {
        if (event.source !== window.opener || event.data?.source !== 'echoflow-sihub-oauth-request') return
        if (event.data.state !== ${JSON.stringify(state)}) return
        if (!/^https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/.test(event.origin)) return
        window.removeEventListener('message', receive)
        window.opener.postMessage({ source: 'echoflow-sihub-oauth', callback: ${browserCallbackUrl} }, event.origin)
        setTimeout(() => window.close(), 50)
      }
      window.addEventListener('message', receive)
      window.opener.postMessage({ source: 'echoflow-sihub-oauth-ready' }, '*')
    } else location.assign(${scriptUrl})`
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>EchoFlow AgentMates</title>' +
    '<style nonce="' + nonce + '">body{color-scheme:light dark;font:16px/1.6 system-ui;color:CanvasText;background:Canvas;margin:15vh auto;padding:24px;max-width:430px}h1{font-size:24px}a{display:inline-block;border-radius:24px;padding:10px 22px;background:CanvasText;color:Canvas;text-decoration:none}</style>' +
    '<h1>EchoFlow AgentMates</h1><p>正在返回 EchoFlow AgentMates。若应用没有自动打开，请点击下方按钮。<br>Returning to EchoFlow AgentMates. If it does not open, use the button below.</p>' +
    '<a id="open-app" href="' + escapeHtmlAttribute(wakeUrl) + '">打开 EchoFlow AgentMates</a>' +
    '<script nonce="' + nonce + '">' + handoff + '</script></html>'

  return new Response(html, {
    headers: {
      ...callbackHeaders,
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'",
    },
  })
}

function handleCallback(request, expectedOrigin) {
  const url = new URL(request.url)
  if (request.method !== 'GET' || requestOrigin(request) !== expectedOrigin || url.search.length > 8192) {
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

export function middleware({ request, next, rewrite, redirect }) {
  const url = new URL(request.url)
  const origin = requestOrigin(request)
  const legacyOrigin = new URL(callbackOrigin).origin
  const currentOrigin = new URL(primaryOrigin).origin
  const isSafeMethod = request.method === 'GET' || request.method === 'HEAD'
  const updateMatch = /^\/update\/([^/]+)$/.exec(url.pathname)
  const updateFile = updateMatch ? decodeURIComponent(updateMatch[1]) : null
  const isChannelFile = updateFile !== null && channelFiles.includes(updateFile)
  if (url.pathname === '/download/manifest.json' && isSafeMethod && typeof rewrite === 'function') {
    return rewrite('/download-manifest')
  }
  if (isChannelFile && typeof rewrite === 'function' && isSafeMethod) {
    return rewrite('/update-metadata?file=' + encodeURIComponent(updateFile))
  }
  // Direct installer/blockmap requests under /update/ redirect to the current
  // versioned GitHub release assets (302, so GET/Range download semantics are preserved).
  if (updateFile !== null && !isChannelFile && updateAssetPattern.test(updateFile) && isSafeMethod) {
    const destination = releaseAssetUrl(updateFile)
    if (destination) return typeof redirect === 'function' ? redirect(destination, 302) : Response.redirect(destination, 302)
  }
  // OAuth token grants and update metadata never use 301/302 (POST bodies are
  // dropped on 301/302); serve them directly on both domains.
  if (origin === legacyOrigin && (url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/update/') || !isSafeMethod)) {
    if (url.pathname === '/oauth/callback') return handleCallback(request, legacyOrigin)
    return next()
  }
  if (origin === legacyOrigin) {
    const target = new URL(url.pathname + url.search, primaryOrigin)
    return Response.redirect(target.href, 301)
  }
  if (url.pathname === '/oauth/callback') {
    return handleCallback(request, origin === currentOrigin ? currentOrigin : primaryOrigin)
  }
  return next()
}
