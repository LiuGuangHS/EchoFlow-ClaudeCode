import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { MainStationContentClient } from '../mainStationContent/contentClient.js'
import { getEchoFlowInternalDir } from '../echoFlowConfigRoot.js'
import { PLAYBOOK_MAX_BYTES, listPlaybooks, preparePlaybook } from './playbooks.js'

let tmpDir: string
let previousConfigDir: string | undefined
const originalFetch = globalThis.fetch

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'playbook-ext-test-'))
  previousConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = tmpDir
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('playbooks and home scenes service', () => {
  test('passes expertSlug query and normalizes playbook items', async () => {
    const urls: string[] = []
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      urls.push(String(input))
      return Response.json({
        success: true,
        data: {
          items: [{
            id: 42,
            slug: 'landing-case',
            title_zh: '落地页案例',
            title_en: 'Landing Case',
            init_prompt: '做一个咖啡品牌落地页',
            current_revision: { artifact_type: 'html' },
            experts: [{ id: 7, slug: 'designer', name_zh: '设计师' }],
          }],
        },
      })
    }) as typeof fetch
    const client = new MainStationContentClient(async () => 'sk-test', 'https://station.test')
    const result = await listPlaybooks(client, 'Designer')
    expect(urls[0]).toContain('/api/desktop-content/playbooks?expert_slug=designer')
    expect(result.items[0]).toMatchObject({ id: 42, title: '落地页案例', initPrompt: '做一个咖啡品牌落地页', experts: [{ slug: 'designer' }] })
  })

  test('prepare downloads HTML without Authorization, writes 0600 in internal cache, and embeds path', async () => {
    const seen: Array<{ url: string; auth: string | null }> = []
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      seen.push({ url, auth: new Headers(init?.headers).get('authorization') })
      if (url.endsWith('/playbooks/42/artifact-url')) {
        return Response.json({ success: true, data: { url: 'https://cdn.example.com/case-42.html?sig=abc', artifact_type: 'html' } })
      }
      if (url.startsWith('https://cdn.example.com/')) {
        return new Response('<!doctype html><html><body>demo</body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })
      }
      return Response.json({
        success: true,
        data: { items: [{ id: 42, slug: 'landing-case', title_zh: '案例', init_prompt: '制作同款页面', current_revision: { artifact_type: 'html' } }] },
      })
    }) as typeof fetch
    const client = new MainStationContentClient(async () => 'sk-test', 'https://station.test')
    const result = await preparePlaybook(client, '42')
    const cdn = seen.find(item => item.url.startsWith('https://cdn.example.com/'))
    expect(cdn?.auth).toBeNull()
    expect(seen.filter(item => !item.url.startsWith('https://cdn.example.com/')).every(item => item.auth === 'Bearer sk-test')).toBe(true)
    expect(result.referencePath).toContain(path.join(getEchoFlowInternalDir(tmpDir), 'playbooks'))
    expect(path.isAbsolute(result.referencePath)).toBe(true)
    expect(result.referencePath.startsWith(tmpDir)).toBe(true)
    const stat = await fs.stat(result.referencePath)
    expect(stat.mode & 0o777).toBe(0o600)
    expect(result.prompt).toContain('制作同款页面')
    expect(result.prompt).toContain(result.referencePath)
    expect(result.prompt).not.toContain('Authorization:')
  })

  test('rejects non-html artifact_type and path traversal ids', async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('artifact-url')) {
        return Response.json({ success: true, data: { url: 'https://cdn.example.com/a.zip', artifact_type: 'zip' } })
      }
      return Response.json({ success: true, data: { items: [{ id: 5, slug: 'zip-case' }] } })
    }) as typeof fetch
    const client = new MainStationContentClient(async () => 'sk-test', 'https://station.test')
    expect(await preparePlaybook(client, '5').catch(e => e)).toMatchObject({ code: 'PLAYBOOK_UNSUPPORTED_ARTIFACT', status: 400 })
    expect(await preparePlaybook(client, '../../etc/passwd').catch(e => e)).toMatchObject({ code: 'PLAYBOOK_INVALID_ID', status: 400 })
    expect(await preparePlaybook(client, 'a%2Fb').catch(e => e)).toMatchObject({ code: 'PLAYBOOK_INVALID_ID', status: 400 })
  })

  test('rejects non-public artifact URLs before downloading', async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('artifact-url')) {
        return Response.json({ success: true, data: { url: 'http://127.0.0.1:8080/secret.html', artifact_type: 'html' } })
      }
      return Response.json({ success: true, data: { items: [{ id: 11, slug: 'private' }] } })
    }) as typeof fetch
    const client = new MainStationContentClient(async () => 'sk-test', 'https://station.test')
    expect(await preparePlaybook(client, '11').catch(e => e)).toMatchObject({ code: 'PLAYBOOK_ARTIFACT_UNAVAILABLE', status: 502 })
  })

  test('aborts streamed downloads exceeding 8MB and rejects non-html content', async () => {
    const bigBody = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024)
        for (let i = 0; i < 9; i++) controller.enqueue(chunk)
        controller.close()
      },
    })
    let cdnFetched = false
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('artifact-url')) {
        return Response.json({ success: true, data: { url: 'https://cdn.example.com/big.html', artifact_type: 'html' } })
      }
      if (url.startsWith('https://cdn.example.com/')) {
        cdnFetched = true
        return new Response(bigBody, { headers: { 'content-type': 'text/html' } })
      }
      return Response.json({ success: true, data: { items: [{ id: 9, slug: 'big' }] } })
    }) as typeof fetch
    const client = new MainStationContentClient(async () => 'sk-test', 'https://station.test')
    const tooBig = await preparePlaybook(client, '9').catch(e => e)
    expect(cdnFetched).toBe(true)
    expect(tooBig).toMatchObject({ code: 'invalid_response', status: 413 })

    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('artifact-url')) {
        return Response.json({ success: true, data: { url: 'https://cdn.example.com/file', artifact_type: 'html' } })
      }
      if (url.startsWith('https://cdn.example.com/')) {
        return new Response('plain text', { headers: { 'content-type': 'text/plain' } })
      }
      return Response.json({ success: true, data: { items: [{ id: 10, slug: 'text' }] } })
    }) as typeof fetch
    const client2 = new MainStationContentClient(async () => 'sk-test', 'https://station.test')
    expect(await preparePlaybook(client2, '10').catch(e => e)).toMatchObject({ code: 'PLAYBOOK_INVALID_ARTIFACT' })
    expect(PLAYBOOK_MAX_BYTES).toBe(8 * 1024 * 1024)
  })
})
