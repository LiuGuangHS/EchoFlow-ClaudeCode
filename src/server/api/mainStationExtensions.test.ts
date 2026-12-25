import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleApiRequest } from '../router.js'
import { MainStationContentClient } from '../services/mainStationContent/contentClient.js'

let tmpDir: string
let previousConfigDir: string | undefined
const originalFetch = globalThis.fetch

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-ext-api-test-'))
  previousConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = tmpDir
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  await fs.rm(tmpDir, { recursive: true, force: true })
})

function callApi(pathname: string, init?: RequestInit, remoteBrowser = false) {
  return handleApiRequest(new Request(`http://localhost:3456${pathname}`, init), new URL(`http://localhost:3456${pathname}`), remoteBrowser ? { remoteBrowser: true } : {})
}

describe('main-station-ext API routing', () => {
  test('maps missing sk key to 401 MAIN_STATION_AUTH_REQUIRED', async () => {
    globalThis.fetch = mock(async () => { throw new Error('unexpected network call') }) as unknown as typeof fetch
    const response = await callApi('/api/main-station-ext/connectors')
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'MAIN_STATION_AUTH_REQUIRED' })
  })

  test('lists connectors and home scenes via router', async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/catalog/connector')) {
        return Response.json({ success: true, data: { items: [{ slug: 'notion', name_zh: 'Notion', name_en: 'Notion' }] } })
      }
      if (url.endsWith('/home-scenes')) {
        return Response.json({ success: true, data: { items: [{ id: 1, slug: 'write', name_zh: '写作', prompts: [{ title: '润色', prompt: '帮我润色' }] }] } })
      }
      return Response.json({ success: false }, { status: 404 })
    }) as unknown as typeof fetch
    // Seed sk key via client mock route by intercepting token resolution: easier to stub fetch through module? Instead use direct handler deps.
    const { handleMainStationExtensionsApi } = await import('./mainStationExtensions.js')
    const client = new MainStationContentClient(async () => 'sk-test', 'https://station.test')
    const r1 = await handleMainStationExtensionsApi(new Request('http://x/api/main-station-ext/connectors'), new URL('http://x/api/main-station-ext/connectors'), ['api', 'main-station-ext', 'connectors'], {}, { createClient: () => client })
    expect(r1.status).toBe(200)
    expect((await r1.json()).items[0]).toMatchObject({ slug: 'notion', name: 'Notion' })

    const r2 = await handleMainStationExtensionsApi(new Request('http://x/api/main-station-ext/home-scenes'), new URL('http://x/api/main-station-ext/home-scenes'), ['api', 'main-station-ext', 'home-scenes'], {}, { createClient: () => client })
    expect(r2.status).toBe(200)
    expect((await r2.json()).scenes[0]).toMatchObject({ slug: 'write' })
  })

  test('validates slug and playbook id, and restricts connector install in remoteBrowser', async () => {
    const badSlug = await callApi('/api/main-station-ext/connectors/Bad_Slug!')
    expect(badSlug.status).toBe(400)
    const traversal = await callApi('/api/main-station-ext/playbooks/..%2Fescape/prepare', { method: 'POST' })
    expect([400, 404]).toContain(traversal.status)
    const badId = await callApi('/api/main-station-ext/playbooks/bad$id/prepare', { method: 'POST' })
    expect(badId.status).toBe(400)

    const remoteInstall = await callApi('/api/main-station-ext/connectors/notion/install', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }, true)
    expect(remoteInstall.status).toBe(403)
    expect(await remoteInstall.json()).toEqual({ error: 'desktop_only' })

    const remotePrepare = await callApi('/api/main-station-ext/playbooks/1/prepare', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }, true)
    expect(remotePrepare.status).toBe(403)
    expect(await remotePrepare.json()).toEqual({ error: 'desktop_only' })
  })

  test('token missing and oauth map to structured 400 errors on install', async () => {
    const { handleMainStationExtensionsApi } = await import('./mainStationExtensions.js')
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      const slug = url.split('/').pop()!
      if (slug === 'need-token') {
        return Response.json({ success: true, data: { connector_profile: { mcp_name: 'need_token', server_json: { url: 'https://example.com/mcp' }, auth_json: { mode: 'token', key: 'Authorization' } } } })
      }
      if (slug === 'need-oauth') {
        return Response.json({ success: true, data: { connector_profile: { mcp_name: 'need_oauth', server_json: { url: 'https://example.com/mcp' }, auth_json: { mode: 'oauth' } } } })
      }
      return Response.json({ success: false }, { status: 404 })
    }) as unknown as typeof fetch
    const client = new MainStationContentClient(async () => 'sk-test', 'https://station.test')
    for (const [slug, expected] of [['need-token', 'CONNECTOR_TOKEN_REQUIRED'], ['need-oauth', 'CONNECTOR_OAUTH_UNSUPPORTED']] as const) {
      const response = await handleMainStationExtensionsApi(
        new Request(`http://x/api/main-station-ext/connectors/${slug}/install`, { method: 'POST', body: '{}' }),
        new URL(`http://x/api/main-station-ext/connectors/${slug}/install`),
        ['api', 'main-station-ext', 'connectors', slug, 'install'],
        {},
        { createClient: () => client },
      )
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: expected })
    }
  })
})
