import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleApiRequest } from '../router.js'
import { setExpertMarketClientForTests, type ExpertMarketClient } from '../api/expertMarket.js'
import { MainStationContentError } from '../services/mainStationContent/contentClient.js'
import { buildSimpleArchive } from '../services/expertMarket/testTarBuilder.js'

let configDir: string
let prevConfigDir: string | undefined
let prevHome: string | undefined
let prevFetch: typeof fetch

beforeEach(async () => {
  configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'expert-api-test-'))
  prevConfigDir = process.env.CLAUDE_CONFIG_DIR
  prevHome = process.env.HOME
  prevFetch = globalThis.fetch
  process.env.CLAUDE_CONFIG_DIR = configDir
  process.env.HOME = path.join(configDir, 'home')
})

afterEach(async () => {
  setExpertMarketClientForTests(null)
  globalThis.fetch = prevFetch
  if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
  if (prevHome === undefined) delete process.env.HOME
  else process.env.HOME = prevHome
  await fs.rm(configDir, { recursive: true, force: true })
})

function callApi(pathname: string, method = 'GET', body?: unknown, remoteBrowser = false) {
  const url = new URL(`http://localhost${pathname}`)
  const req = new Request(url, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return handleApiRequest(req, url, { remoteBrowser })
}

function baseClient(overrides: Partial<ExpertMarketClient> = {}): ExpertMarketClient {
  const archive = buildSimpleArchive([{ path: 'SKILL.md', content: '# Solo\n人设' }])
  return {
    async getJson<T>(pathname: string) {
      if (pathname.startsWith('/api/desktop-content/catalog/expert?')) {
        return {
          data: {
            items: [{
              slug: 'solo-pro', name_zh: '单人专家', name_en: 'Solo Pro', description_zh: '简介', description_en: 'Intro',
              version: '1.0.0', category_ids: [3], tag_ids: [1, 2], expert_kind: 'single',
              opening_prompts_zh: ['试试这个'], icon_asset: { url: 'https://api.echoflowai.cc/api/desktop-content/assets/12/content?v=abc' },
            }],
            categories: [{ id: 3, slug: 'dev', name_zh: '研发', name_en: 'Dev', sort_order: 1 }],
            tags: [{ id: 1, name_zh: '代码', name_en: 'Code' }, { id: 2, name_zh: '审查', name_en: 'Review' }],
          } as unknown as T,
          stale: false, fromCache: false, fetchedAt: '2026-12-24T00:00:00.000Z',
        }
      }
      if (pathname === '/api/desktop-content/expert-showcases') {
        return {
          data: { items: [{ id: 1, slug: 'scene', title_zh: '场景', title_en: 'Scene', sort_order: 1, experts: [{ slug: 'solo-pro' }], cover_asset: { url: 'https://api.echoflowai.cc/api/desktop-content/assets/9/content' } }] } as unknown as T,
          stale: false, fromCache: false, fetchedAt: null,
        }
      }
      if (pathname.includes('/catalog/expert/solo-pro')) {
        return { data: { skills: [], prompts: [{ prompt: '详情提示' }] } as unknown as T, stale: false, fromCache: false, fetchedAt: null }
      }
      throw new MainStationContentError('not_found', 404)
    },
    async postJson<T>(pathname: string) {
      if (pathname.includes('/download-url')) {
        return { data: { url: 'https://cdn.invalid/archive.tar.gz', sha256: createHash('sha256').update(archive).digest('hex') } as unknown as T, fetchedAt: null }
      }
      throw new MainStationContentError('not_found', 404)
    },
    async downloadUnsigned() {
      return { bytes: archive, contentType: 'application/gzip' }
    },
    assetUrl: (u: string | undefined) => u ?? null,
    ...overrides,
  }
}

describe('expert-market API', () => {
  test('routes catalog, detail, install, uninstall through router', async () => {
    setExpertMarketClientForTests(baseClient())
    const catalogRes = await callApi('/api/expert-market/catalog')
    expect(catalogRes.status).toBe(200)
    const catalog = await catalogRes.json() as Record<string, any>
    expect(catalog.items[0]).toMatchObject({ slug: 'solo-pro', categoryId: 3, categoryIds: [3], kind: 'single', installed: false })
    expect(catalog.items[0].iconUrl).toStartWith('/api/expert-market/asset?url=')
    expect(catalog.showcases[0].expertSlugs).toEqual(['solo-pro'])

    const detailRes = await callApi('/api/expert-market/experts/solo-pro')
    expect(detailRes.status).toBe(200)
    const detail = await detailRes.json() as Record<string, any>
    expect(detail.detail.prompts).toEqual(['详情提示'])

    const installRes = await callApi('/api/expert-market/experts/solo-pro/install', 'POST', {})
    expect(installRes.status).toBe(200)
    expect((await installRes.json() as any).agentName).toBe('solo-pro')

    const afterInstall = await callApi('/api/expert-market/experts/solo-pro')
    expect(((await afterInstall.json()) as any).expert.installed).toBe(true)

    const dup = await callApi('/api/expert-market/experts/solo-pro/install', 'POST', {})
    expect(dup.status).toBe(409)
    expect(((await dup.json()) as any).error).toBe('EXPERT_ALREADY_INSTALLED')

    const uninstallRes = await callApi('/api/expert-market/experts/solo-pro/uninstall', 'POST')
    expect(uninstallRes.status).toBe(200)
    expect((await uninstallRes.json() as any).removedAgents).toContain('solo-pro')
  })

  test('validates slugs and maps 400/401/404/409/422 errors', async () => {
    expect((await callApi('/api/expert-market/experts/Bad_Slug!')).status).toBe(400)
    expect((await callApi('/api/expert-market/experts/bad_slug!/install', 'POST')).status).toBe(400)

    setExpertMarketClientForTests(baseClient({
      getJson: async () => { throw new MainStationContentError('auth_required', 401) },
    }))
    const unauth = await callApi('/api/expert-market/catalog')
    expect(unauth.status).toBe(401)
    expect(((await unauth.json()) as any).error).toBe('EXPERT_MARKET_AUTH_REQUIRED')

    setExpertMarketClientForTests(baseClient())
    expect((await callApi('/api/expert-market/experts/not-in-catalog')).status).toBe(404)

    // Digest mismatch -> 422
    const badDigest = baseClient({
      postJson: (async () => ({ data: { url: 'https://cdn.invalid/a', sha256: 'bad-digest' }, fetchedAt: null })) as ExpertMarketClient['postJson'],
    })
    setExpertMarketClientForTests(badDigest)
    const mismatch = await callApi('/api/expert-market/experts/solo-pro/install', 'POST', {})
    expect(mismatch.status).toBe(422)
    expect(((await mismatch.json()) as any).error).toBe('EXPERT_DIGEST_MISMATCH')

    // Invalid archive -> 422
    const notGz = Buffer.from('not a gz')
    const badArchive = baseClient({
      postJson: (async () => ({ data: { url: 'https://cdn.invalid/a', sha256: createHash('sha256').update(notGz).digest('hex') }, fetchedAt: null })) as ExpertMarketClient['postJson'],
      downloadUnsigned: async () => ({ bytes: notGz, contentType: 'application/gzip' }),
    })
    setExpertMarketClientForTests(badArchive)
    const invalidRes = await callApi('/api/expert-market/experts/solo-pro/install', 'POST', {})
    expect(invalidRes.status).toBe(422)
    expect(((await invalidRes.json()) as any).error).toBe('EXPERT_ARCHIVE_INVALID')
  })

  test('remoteBrowser rejects non-GET with 403 desktop_only while allowing GET', async () => {
    setExpertMarketClientForTests(baseClient())
    const install = await callApi('/api/expert-market/experts/solo-pro/install', 'POST', {}, true)
    expect(install.status).toBe(403)
    expect(await install.json()).toEqual({ error: 'desktop_only' })
    const uninstall = await callApi('/api/expert-market/experts/solo-pro/uninstall', 'POST', undefined, true)
    expect(uninstall.status).toBe(403)
    expect((await callApi('/api/expert-market/catalog', 'GET', undefined, true)).status).toBe(200)
  })

  test('asset proxy rejects SSRF targets and serves whitelisted images with cache headers', async () => {
    let receivedAuth: string | null = null
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      receivedAuth = new Headers(init?.headers).get('authorization')
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'content-type': 'image/png' } })
    }) as typeof fetch

    setExpertMarketClientForTests(baseClient())
    const badTargets = [
      'http://api.echoflowai.cc/api/desktop-content/assets/1/content',
      'https://evil.example.com/api/desktop-content/assets/1/content',
      'https://api.echoflowai.cc@evil.example.com/api/desktop-content/assets/1/content',
      'https://api.echoflowai.cc/api/desktop-content/assets/1/other',
      'https://api.echoflowai.cc/api/desktop-content/assets/abc/content',
      'https://api.echoflowai.cc.evil.example.com/api/desktop-content/assets/1/content',
    ]
    for (const target of badTargets) {
      const res = await callApi(`/api/expert-market/asset?url=${encodeURIComponent(target)}`)
      expect(res.status, target).toBe(400)
    }
    expect(receivedAuth).toBeNull()

    const okRes = await callApi(`/api/expert-market/asset?url=${encodeURIComponent('https://api.echoflowai.cc/api/desktop-content/assets/123/content?v=sha')}`)
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('content-type')).toBe('image/png')
    expect(okRes.headers.get('cache-control')).toBe('public, max-age=86400')
    expect(receivedAuth).toBeNull()

    // Non-image content type rejected
    globalThis.fetch = (async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })) as typeof fetch
    const htmlRes = await callApi(`/api/expert-market/asset?url=${encodeURIComponent('https://api.echoflowai.cc/api/desktop-content/assets/123/content')}`)
    expect(htmlRes.status).toBe(415)
  })
})
