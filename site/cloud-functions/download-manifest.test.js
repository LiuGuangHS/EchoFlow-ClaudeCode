import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildReleaseManifest, onRequest } from './download-manifest.js'

const assets = [
  'EchoFlow-AgentMates-0.8.0-win-x64.exe',
  'EchoFlow-AgentMates-0.8.0-win-arm64.exe',
  'EchoFlow-AgentMates-0.8.0-mac-arm64.dmg',
  'EchoFlow-AgentMates-0.8.0-mac-x64.dmg',
  'EchoFlow-AgentMates-0.8.0-linux-x86_64.AppImage',
  'EchoFlow-AgentMates-0.8.0-linux-arm64.AppImage',
  'EchoFlow-AgentMates-0.8.0-linux-amd64.deb',
  'EchoFlow-AgentMates-0.8.0-linux-aarch64.rpm',
].map(name => ({ name }))

test('builds a manifest from the new release inventory only', () => {
  assert.deepEqual(buildReleaseManifest({ tag_name: 'v0.8.0', assets }), {
    version: '0.8.0',
    tag: 'v0.8.0',
    assets: {
      'win-x64': 'EchoFlow-AgentMates-0.8.0-win-x64.exe',
      'win-arm64': 'EchoFlow-AgentMates-0.8.0-win-arm64.exe',
      'mac-arm64': 'EchoFlow-AgentMates-0.8.0-mac-arm64.dmg',
      'mac-x64': 'EchoFlow-AgentMates-0.8.0-mac-x64.dmg',
      'linux-x86_64': 'EchoFlow-AgentMates-0.8.0-linux-x86_64.AppImage',
      'linux-arm64': 'EchoFlow-AgentMates-0.8.0-linux-arm64.AppImage',
    },
    extras: {
      'deb-x64': 'EchoFlow-AgentMates-0.8.0-linux-amd64.deb',
      'rpm-arm64': 'EchoFlow-AgentMates-0.8.0-linux-aarch64.rpm',
    },
  })
})

test('rejects an installer from the old release identity', () => {
  assert.throws(
    () => buildReleaseManifest({
      tag_name: 'v0.8.0',
      assets: [{ name: 'EchoFlow-Code-0.8.0-win-x64.exe' }],
    }),
    /unexpected release asset/,
  )
})

test('requests the configured fixed release tag', async () => {
  const calls = []
  const response = await onRequest({
    request: new Request('https://agentmates.echoflow.cn/download-manifest'),
    env: { RELEASE_TAG: 'v0.8.0' },
    fetchImpl: async (url) => {
      calls.push(url)
      return new Response(JSON.stringify({ tag_name: 'v0.8.0', assets }))
    },
  })
  assert.equal(response.status, 200)
  assert.deepEqual(calls, ['https://api.github.com/repos/LiuGuangHS/EchoFlow-AgentMates/releases/tags/v0.8.0'])
  assert.match(response.headers.get('content-type') ?? '', /application\/json/)
  assert.equal((await response.json()).tag, 'v0.8.0')
})

test('uses latest only when explicitly allowed for preview use', async () => {
  const calls = []
  const response = await onRequest({
    request: new Request('https://agentmates.echoflow.cn/download-manifest'),
    env: { ALLOW_LATEST_RELEASE: 'true' },
    fetchImpl: async (url) => {
      calls.push(url)
      return new Response(JSON.stringify({ tag_name: 'v0.8.0', assets }))
    },
  })
  assert.equal(response.status, 200)
  assert.deepEqual(calls, ['https://api.github.com/repos/LiuGuangHS/EchoFlow-AgentMates/releases/latest'])
})

test('rejects a missing or invalid release tag without calling GitHub', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    return new Response(JSON.stringify({ tag_name: 'v0.8.0', assets }))
  }

  const missing = await onRequest({
    request: new Request('https://agentmates.echoflow.cn/download-manifest'),
    env: {},
    fetchImpl,
  })
  const invalid = await onRequest({
    request: new Request('https://agentmates.echoflow.cn/download-manifest'),
    env: { RELEASE_TAG: 'latest' },
    fetchImpl,
  })

  assert.equal(missing.status, 500)
  assert.deepEqual(await missing.json(), { error: 'release_misconfigured' })
  assert.equal(missing.headers.get('cache-control'), 'no-store')
  assert.equal(invalid.status, 500)
  assert.deepEqual(await invalid.json(), { error: 'release_misconfigured' })
  assert.deepEqual(calls, [])
})

test('returns a safe error when GitHub cannot provide the release', async () => {
  const response = await onRequest({
    request: new Request('https://agentmates.echoflow.cn/download-manifest'),
    env: { RELEASE_TAG: 'v0.8.0' },
    fetchImpl: async () => { throw new Error('network failure') },
  })

  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), { error: 'release_unavailable' })
})
