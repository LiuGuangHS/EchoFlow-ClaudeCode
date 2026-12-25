const releaseApiBase = 'https://api.github.com/repos/LiuGuangHS/EchoFlow-AgentMates/releases'
const releaseTagPattern = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const assetPrefix = 'EchoFlow-AgentMates-'
const requiredAssetKeys = ['win-x64', 'win-arm64', 'mac-arm64', 'mac-x64', 'linux-x86_64', 'linux-arm64']

function normalizeArch(arch) {
  return arch === 'amd64' || arch === 'x86_64' ? 'x64' : 'arm64'
}

function installerKey(name) {
  const win = name.match(/-win-(x64|arm64)\.exe$/)
  if (win) return `win-${win[1]}`
  const mac = name.match(/-mac-(arm64|x64)\.dmg$/)
  if (mac) return `mac-${mac[1]}`
  const linux = name.match(/-linux-(x86_64|arm64)\.AppImage$/)
  if (linux) return `linux-${linux[1]}`
  const packageAsset = name.match(/-linux-(amd64|x86_64|arm64|aarch64)\.(deb|rpm)$/)
  if (packageAsset) return `${packageAsset[2]}-${normalizeArch(packageAsset[1])}`
  return null
}

function isInstallerName(name) {
  return /\.(?:exe|dmg|AppImage|deb|rpm)$/i.test(name)
}

export function buildReleaseManifest(release) {
  const assets = {}
  const extras = {}
  for (const asset of release.assets ?? []) {
    if (!isInstallerName(asset.name)) continue
    if (!asset.name.startsWith(assetPrefix)) throw new Error(`unexpected release asset: ${asset.name}`)
    const key = installerKey(asset.name)
    if (!key) throw new Error(`unrecognized release asset: ${asset.name}`)
    const target = key.startsWith('deb-') || key.startsWith('rpm-') ? extras : assets
    if (target[key]) throw new Error(`duplicate release asset: ${key}`)
    target[key] = asset.name
  }
  for (const key of requiredAssetKeys) {
    if (!assets[key]) throw new Error(`missing release asset: ${key}`)
  }
  return {
    version: String(release.tag_name).replace(/^v/, ''),
    tag: release.tag_name,
    assets: Object.fromEntries(requiredAssetKeys.map(key => [key, assets[key]])),
    extras: Object.fromEntries(Object.entries(extras).sort(([left], [right]) => left.localeCompare(right))),
  }
}

function jsonResponse(value, status = 200, cacheControl = 'public, max-age=60, s-maxage=300') {
  return new Response(JSON.stringify(value) + '\n', {
    status,
    headers: {
      'Cache-Control': cacheControl,
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

function resolveReleaseApiUrl(env) {
  const releaseTag = typeof env?.RELEASE_TAG === 'string' ? env.RELEASE_TAG.trim() : ''
  if (releaseTag) {
    if (!releaseTagPattern.test(releaseTag)) throw new Error('invalid release tag')
    return `${releaseApiBase}/tags/${encodeURIComponent(releaseTag)}`
  }
  if (env?.ALLOW_LATEST_RELEASE === 'true') return `${releaseApiBase}/latest`
  throw new Error('RELEASE_TAG is required')
}

export async function onRequest({ request, env, fetchImpl = fetch }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  let releaseApiUrl
  try {
    releaseApiUrl = resolveReleaseApiUrl(env)
  } catch {
    return jsonResponse({ error: 'release_misconfigured' }, 500, 'no-store')
  }
  try {
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'EchoFlow-AgentMates-EdgeOne',
    }
    const token = env?.GITHUB_TOKEN?.trim()
    if (token) headers.Authorization = `Bearer ${token}`
    const response = await fetchImpl(releaseApiUrl, {
      headers,
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) return jsonResponse({ error: 'release_unavailable' }, 502)
    const manifest = buildReleaseManifest(await response.json())
    if (request.method === 'HEAD') {
      const result = jsonResponse(manifest)
      return new Response(null, { status: result.status, headers: result.headers })
    }
    return jsonResponse(manifest)
  } catch {
    return jsonResponse({ error: 'release_unavailable' }, 502)
  }
}
