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

test('non-channel files and non-GET requests do not rewrite', () => {
  const run = (url, method) => {
    let rewritten = false
    middleware({
      request: new Request(url, { method }),
      next: () => new Response(null, { status: 204 }),
      rewrite: () => { rewritten = true; return new Response() },
    })
    return rewritten
  }
  assert.equal(run('https://code.echoflow.cn/update/EchoFlow-AgentMates-0.8.0-win-x64.exe', 'GET'), false)
  assert.equal(run('https://code.echoflow.cn/update/latest.yml', 'POST'), false)
})

test('update metadata function proxies only allowed channel yml files', async () => {
  const requested = []
  const fetchImpl = async (url) => {
    requested.push(url)
    return new Response('version: 0.8.0\nfiles: []\n', { status: 200 })
  }
  const ok = await onRequest({
    request: new Request('https://code.echoflow.cn/update-metadata?file=latest-mac.yml'),
    fetchImpl,
  })
  assert.equal(ok.status, 200)
  assert.match(ok.headers.get('content-type'), /text\/yaml/)
  assert.equal(requested[0], 'https://github.com/LiuGuangHS/EchoFlow-AgentMates/releases/latest/download/latest-mac.yml')

  for (const bad of ['../package.json', 'EchoFlow-AgentMates-0.8.0.exe', 'latest.yml.exe']) {
    const res = await onRequest({
      request: new Request(`https://code.echoflow.cn/update-metadata?file=${encodeURIComponent(bad)}`),
      fetchImpl,
    })
    assert.equal(res.status, 404)
  }
  const upstream404 = await onRequest({
    request: new Request('https://code.echoflow.cn/update-metadata?file=latest.yml'),
    fetchImpl: async () => new Response('missing', { status: 404 }),
  })
  assert.equal(upstream404.status, 502)
})
