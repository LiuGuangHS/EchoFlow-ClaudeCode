const releaseApiBase = 'https://github.com/LiuGuangHS/EchoFlow-AgentMates/releases'
const releaseTagPattern = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export const UPDATE_CHANNEL_FILES = new Set([
  'latest.yml',
  'latest-mac.yml',
  'latest-linux.yml',
  'latest-linux-arm64.yml',
])

export function isUpdateChannelFile(value) {
  return typeof value === 'string' && UPDATE_CHANNEL_FILES.has(value)
}

function resolveReleaseBase(env) {
  const releaseTag = typeof env?.RELEASE_TAG === 'string' ? env.RELEASE_TAG.trim() : ''
  if (releaseTag) {
    if (!releaseTagPattern.test(releaseTag)) throw new Error('invalid release tag')
    return `${releaseApiBase}/tags/${encodeURIComponent(releaseTag)}/download/`
  }
  if (env?.ALLOW_LATEST_RELEASE === 'true') return `${releaseApiBase}/latest/download/`
  throw new Error('RELEASE_TAG is required')
}

function configurationError() {
  return new Response('Update metadata unavailable', {
    status: 500,
    headers: { 'Cache-Control': 'no-store' },
  })
}

export async function onRequest({ request, env, fetchImpl = fetch }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  const file = new URL(request.url).searchParams.get('file')
  if (!isUpdateChannelFile(file)) {
    return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }
  let releaseBase
  try {
    releaseBase = resolveReleaseBase(env)
  } catch {
    return configurationError()
  }
  try {
    const upstream = await fetchImpl(releaseBase + file, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    })
    if (!upstream.ok) {
      return new Response('Update metadata unavailable', {
        status: 502,
        headers: { 'Cache-Control': 'no-store' },
      })
    }
    const body = request.method === 'HEAD' ? null : await upstream.text()
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/yaml; charset=utf-8',
        'Cache-Control': 'public, max-age=60',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch {
    return new Response('Update metadata unavailable', {
      status: 502,
      headers: { 'Cache-Control': 'no-store' },
    })
  }
}
