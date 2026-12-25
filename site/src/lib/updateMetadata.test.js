import assert from 'node:assert/strict'
import test from 'node:test'
import { middleware } from '../../middleware.js'
import { onRequest } from '../../cloud-functions/update-metadata.js'

test('channel update metadata rewrites transparently without a 301 on both domains', () => {
  for (const origin of ['https://code.echoflow.cn', 'https://agentmates.echoflow.cn']) {
    let rewrittenTo = null
    const response = middleware({
      request: new Request(`${origin}/update/latest.yml`),
      next: () => new Response('next', { status: 204 }),
      rewrite: (target) => {
        rewrittenTo = target
        return new Response('rewritten', { status: 200 })
      },
    })
    assert.equal(rewrittenTo, '/update-metadata?file=latest.yml')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('location'), null)
  }
})

test('download manifest rewrites to the EdgeOne function without redirecting', () => {
  for (const origin of ['https://code.echoflow.cn', 'https://agentmates.echoflow.cn']) {
    let rewrittenTo = null
    const response = middleware({
      request: new Request(`${origin}/download/manifest.json`),
      next: () => new Response('next', { status: 204 }),
      rewrite: (target) => {
        rewrittenTo = target
        return new Response('rewritten', { status: 200 })
      },
    })
    assert.equal(rewrittenTo, '/download-manifest')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('location'), null)
  }
})

test('non-channel files redirect to their matching immutable release asset', () => {
  const run = (url, method) => {
    let rewritten = false
    const response = middleware({
      request: new Request(url, { method }),
      next: () => new Response(null, { status: 204 }),
      rewrite: () => { rewritten = true; return new Response() },
    })
    return { rewritten, status: response.status, location: response.headers.get('location') }
  }
  const asset = run('https://code.echoflow.cn/update/EchoFlow-AgentMates-0.8.0-win-x64.exe', 'GET')
  assert.equal(asset.rewritten, false)
  assert.equal(asset.status, 302)
  assert.equal(asset.location, 'https://github.com/LiuGuangHS/EchoFlow-AgentMates/releases/download/v0.8.0/EchoFlow-AgentMates-0.8.0-win-x64.exe')
  const blockmap = run('https://agentmates.echoflow.cn/update/EchoFlow-AgentMates-0.8.0-win-x64.exe.blockmap', 'GET')
  assert.equal(blockmap.status, 302)
  assert.equal(blockmap.location, 'https://github.com/LiuGuangHS/EchoFlow-AgentMates/releases/download/v0.8.0/EchoFlow-AgentMates-0.8.0-win-x64.exe.blockmap')
})

test('OAuth and update non-safe methods never redirect or rewrite', () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const path of ['/oauth/token', '/update/latest.yml', '/download/manifest.json']) {
      const response = middleware({
        request: new Request(`https://code.echoflow.cn${path}`, { method }),
        next: () => new Response(null, { status: 204 }),
        rewrite: () => new Response('unexpected rewrite', { status: 500 }),
      })
      assert.equal(response.status, 204, `${method} ${path}`)
      assert.equal(response.headers.get('location'), null, `${method} ${path}`)
    }
  }
})

test('versionless update assets stay on the origin instead of falling back to latest', () => {
  let nextCalls = 0
  const response = middleware({
    request: new Request('https://code.echoflow.cn/update/installer.exe'),
    next: () => {
      nextCalls += 1
      return new Response(null, { status: 204 })
    },
  })
  assert.equal(response.status, 204)
  assert.equal(response.headers.get('location'), null)
  assert.equal(nextCalls, 1)
})

test('middleware resolves the public origin from eo-pages-host when Makers rewrites host', () => {
  const response = middleware({
    request: new Request('https://internal-host.local/start?lang=zh', {
      headers: { 'eo-pages-host': 'code.echoflow.cn', 'x-forwarded-proto': 'https,http' },
    }),
    next: () => new Response(null, { status: 204 }),
  })
  assert.equal(response.status, 301)
  assert.equal(response.headers.get('location'), 'https://agentmates.echoflow.cn/start?lang=zh')

  const internal = middleware({
    request: new Request('https://internal-host.local/desktop/', {
      headers: { host: 'code.echoflow.cn' },
    }),
    next: () => new Response(null, { status: 204 }),
  })
  assert.equal(internal.status, 301)
  assert.equal(internal.headers.get('location'), 'https://agentmates.echoflow.cn/desktop/')
})

test('legacy public HEAD requests keep the path and query in a 301', () => {
  const response = middleware({
    request: new Request('https://code.echoflow.cn/start?lang=en', { method: 'HEAD' }),
    next: () => new Response(null, { status: 204 }),
  })
  assert.equal(response.status, 301)
  assert.equal(response.headers.get('location'), 'https://agentmates.echoflow.cn/start?lang=en')
})

test('update metadata function proxies only allowed channel yml files', async () => {
  const requested = []
  const fetchImpl = async (url) => {
    requested.push(url)
    return new Response('version: 0.8.0\nfiles: []\n', { status: 200 })
  }
  const ok = await onRequest({
    request: new Request('https://code.echoflow.cn/update-metadata?file=latest-mac.yml'),
    env: { RELEASE_TAG: 'v0.8.0' },
    fetchImpl,
  })
  assert.equal(ok.status, 200)
  assert.match(ok.headers.get('content-type'), /text\/yaml/)
  assert.equal(requested[0], 'https://github.com/LiuGuangHS/EchoFlow-AgentMates/releases/tags/v0.8.0/download/latest-mac.yml')

  const head = await onRequest({
    request: new Request('https://code.echoflow.cn/update-metadata?file=latest.yml', { method: 'HEAD' }),
    env: { RELEASE_TAG: 'v0.8.0' },
    fetchImpl,
  })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  assert.equal(requested[1], 'https://github.com/LiuGuangHS/EchoFlow-AgentMates/releases/tags/v0.8.0/download/latest.yml')

  const preview = await onRequest({
    request: new Request('https://code.echoflow.cn/update-metadata?file=latest-linux.yml'),
    env: { ALLOW_LATEST_RELEASE: 'true' },
    fetchImpl,
  })
  assert.equal(preview.status, 200)
  assert.equal(requested[2], 'https://github.com/LiuGuangHS/EchoFlow-AgentMates/releases/latest/download/latest-linux.yml')

  for (const bad of ['../package.json', 'EchoFlow-AgentMates-0.8.0.exe', 'latest.yml.exe']) {
    const res = await onRequest({
      request: new Request(`https://code.echoflow.cn/update-metadata?file=${encodeURIComponent(bad)}`),
      fetchImpl,
    })
    assert.equal(res.status, 404)
  }
  const upstream404 = await onRequest({
    request: new Request('https://code.echoflow.cn/update-metadata?file=latest.yml'),
    env: { RELEASE_TAG: 'v0.8.0' },
    fetchImpl: async () => new Response('missing', { status: 404 }),
  })
  assert.equal(upstream404.status, 502)
})

test('rejects missing or invalid release configuration before contacting GitHub', async () => {
  const requested = []
  const fetchImpl = async (url) => {
    requested.push(url)
    return new Response('version: 0.8.0\nfiles: []\n', { status: 200 })
  }

  const missing = await onRequest({
    request: new Request('https://code.echoflow.cn/update-metadata?file=latest.yml'),
    env: {},
    fetchImpl,
  })
  const invalid = await onRequest({
    request: new Request('https://code.echoflow.cn/update-metadata?file=latest.yml'),
    env: { RELEASE_TAG: 'latest' },
    fetchImpl,
  })

  assert.equal(missing.status, 500)
  assert.equal(missing.headers.get('cache-control'), 'no-store')
  assert.equal(await missing.text(), 'Update metadata unavailable')
  assert.equal(invalid.status, 500)
  assert.equal(await invalid.text(), 'Update metadata unavailable')
  assert.deepEqual(requested, [])
})

test('returns a safe error when GitHub cannot provide update metadata', async () => {
  const response = await onRequest({
    request: new Request('https://code.echoflow.cn/update-metadata?file=latest.yml'),
    env: { RELEASE_TAG: 'v0.8.0' },
    fetchImpl: async () => { throw new Error('network failure') },
  })

  assert.equal(response.status, 502)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(await response.text(), 'Update metadata unavailable')
})
