import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { MainStationContentClient, MainStationContentError } from './contentClient.js'

let dir: string
let prevDir: string | undefined
let prevHome: string | undefined
let prevFetch: typeof fetch

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-content-'))
  prevDir = process.env.CLAUDE_CONFIG_DIR
  prevHome = process.env.HOME
  process.env.CLAUDE_CONFIG_DIR = dir
  process.env.HOME = path.join(dir, 'home')
  prevFetch = globalThis.fetch
})

afterEach(async () => {
  globalThis.fetch = prevFetch
  if (prevDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prevDir
  if (prevHome === undefined) delete process.env.HOME
  else process.env.HOME = prevHome
  await fs.rm(dir, { recursive: true, force: true })
})

describe('MainStationContentClient', () => {
  test('sends sk- bearer, caches by ETag on 304, and falls back to stale on 5xx', async () => {
    const seen: { auth: string | null; inm: string | null }[] = []
    let mode: 'ok' | '304' | '503' = 'ok'
    globalThis.fetch = mock(async (_input: string | URL | Request, init?: RequestInit) => {
      const h = new Headers(init?.headers)
      seen.push({ auth: h.get('authorization'), inm: h.get('if-none-match') })
      if (mode === '304') return new Response(null, { status: 304, headers: { ETag: 'W/"abc"' } })
      if (mode === '503') return new Response('oops', { status: 503 })
      return Response.json({ success: true, data: { items: [1, 2] } }, { headers: { ETag: 'W/"abc"' } })
    }) as typeof fetch

    const client = new MainStationContentClient(async () => 'sk-held')
    const first = await client.getJson('/api/desktop-content/test')
    expect(first).toMatchObject({ data: { items: [1, 2] }, stale: false, fromCache: false })
    expect(seen[0]).toEqual({ auth: 'Bearer sk-held', inm: null })

    mode = '304'
    const second = await client.getJson('/api/desktop-content/test', { refresh: true })
    expect(second.fromCache).toBe(true)
    expect(second.stale).toBe(false)
    expect(seen[1]?.inm).toBe('W/"abc"')

    mode = '503'
    const third = await client.getJson('/api/desktop-content/test', { refresh: true })
    expect(third).toMatchObject({ stale: true, data: { items: [1, 2] } })
  })

  test('never sends requests without a key and surfaces auth_required', async () => {
    const spy = mock(async () => Response.json({}))
    globalThis.fetch = spy as unknown as typeof fetch
    const client = new MainStationContentClient(async () => null)
    await expect(client.getJson('/api/desktop-content/x')).rejects.toMatchObject({ code: 'auth_required' })
    expect(spy).not.toHaveBeenCalled()
  })

  test('unsigned downloads omit Authorization header and enforce byte limits', async () => {
    let auth: string | null = 'init'
    globalThis.fetch = mock(async (_i: string | URL | Request, init?: RequestInit) => {
      auth = new Headers(init?.headers).get('authorization')
      return new Response('0123456789')
    }) as typeof fetch
    const client = new MainStationContentClient(async () => 'sk-secret')
    const res = await client.downloadUnsigned('https://cdn.example.com/pkg.tar.gz', 100)
    expect(auth).toBeNull()
    expect(res.bytes.toString()).toBe('0123456789')
    await expect(client.downloadUnsigned('https://cdn.example.com/pkg.tar.gz', 4)).rejects.toBeInstanceOf(MainStationContentError)
  })

  test('handles disk cache body persisted as parsed object across instances', async () => {
    globalThis.fetch = mock(async () => Response.json({ success: true, data: { hello: 'world' } })) as typeof fetch
    const c1 = new MainStationContentClient(async () => 'sk-k')
    await c1.getJson('/api/desktop-content/cache-check')
    await new Promise(resolve => setTimeout(resolve, 50))
    globalThis.fetch = mock(async () => { throw new Error('offline') }) as typeof fetch
    const c2 = new MainStationContentClient(async () => 'sk-k')
    const res = await c2.getJson('/api/desktop-content/cache-check')
    expect(res.stale).toBe(true)
    expect(res.data).toEqual({ hello: 'world' })
  })
})
