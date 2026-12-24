import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'

const tmpDir = path.join(os.tmpdir(), `session-media-image-${Date.now()}-${Math.random().toString(36).slice(2)}`)
const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
process.env.CLAUDE_CONFIG_DIR = tmpDir

const { handleSessionsApi, normalizeSessionMediaImagePath, sameResolvedPath } = await import('../api/sessions.js')
const { sessionService } = await import('../services/sessionService.js')

async function api(sessionId: string, query: Record<string, string>, method = 'GET') {
  const params = new URLSearchParams(query)
  const url = new URL(`http://127.0.0.1/api/sessions/${sessionId}/media-image?${params}`)
  return handleSessionsApi(new Request(url, { method }), url, url.pathname.split('/').filter(Boolean))
}

const sessionId = 'b1b2c3d4-0000-4000-8000-000000000001'
let workDir: string
let outsideDir: string
let smallPng: Buffer

beforeAll(async () => {
  workDir = path.join(tmpDir, 'workspace')
  // Keep outside both HOME and TMPDIR (in the sandboxed test env they coincide).
  outsideDir = `/var/tmp/ef-media-outside-${process.pid}-${Date.now()}`
  await fs.mkdir(workDir, { recursive: true })
  await fs.mkdir(outsideDir, { recursive: true })
  smallPng = await sharp({
    create: { width: 32, height: 24, channels: 3, background: { r: 40, g: 120, b: 200 } },
  }).png().toBuffer()
  await fs.writeFile(path.join(workDir, 'shot.png'), smallPng)
  await fs.writeFile(path.join(workDir, 'secret.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  await fs.writeFile(path.join(outsideDir, 'unreferenced.png'), smallPng)

  const projectDir = path.join(tmpDir, 'projects', '-media-workspace')
  await fs.mkdir(projectDir, { recursive: true })
  const entries = [
    { type: 'user', uuid: 'u1', timestamp: '2026-12-01T00:00:00.000Z', cwd: workDir, message: { role: 'user', content: '看图' } },
    { type: 'session-meta', sessionId, workDir, cwd: workDir },
  ]
  await fs.writeFile(path.join(projectDir, `${sessionId}.jsonl`), entries.map(e => JSON.stringify(e)).join('\n') + '\n')
})

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true })
  await fs.rm(outsideDir, { recursive: true, force: true })
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
})

describe('session media-image endpoint', () => {
  it('normalizes local paths and rejects schemes, UNC and traversal tricks', () => {
    expect(normalizeSessionMediaImagePath('file:///tmp/a%20b.png')).toBe('/tmp/a b.png')
    expect(normalizeSessionMediaImagePath('C:\\pics\\a.png')).toBe('C:\\pics\\a.png')
    expect(normalizeSessionMediaImagePath('https://evil.example/a.png')).toBeNull()
    expect(normalizeSessionMediaImagePath('javascript:alert(1)')).toBeNull()
    expect(normalizeSessionMediaImagePath('\\\\server\\share\\a.png')).toBeNull()
    expect(normalizeSessionMediaImagePath('//server/share/a.png')).toBeNull()
  })

  it('serves workspace images with safe headers and rejects SVG or invalid variant', async () => {
    const res = await api(sessionId, { path: 'shot.png', variant: 'full' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await res.arrayBuffer()).equals(smallPng)).toBe(true)

    const badType = await api(sessionId, { path: 'secret.svg' }).catch(e => e)
    expect(badType.status).toBe(400)
    const badVariant = await api(sessionId, { path: 'shot.png', variant: 'raw' }).catch(e => e)
    expect(badVariant.status).toBe(400)
  })

  it('rejects relative escape, unknown session and unreferenced home files', async () => {
    const escape = await api(sessionId, { path: '../outside.png' }).catch(e => e)
    expect([403, 404]).toContain(escape.status)

    const missingSession = await api('b1b2c3d4-0000-4000-8000-000000009999', { path: path.join(workDir, 'shot.png') }).catch(e => e)
    expect(missingSession.status).toBe(404)

    const unreferenced = await api(sessionId, { path: path.join(outsideDir, 'unreferenced.png') }).catch(e => e)
    expect(unreferenced.status).toBe(403)
    expect(sessionService).toBeDefined()
  })

  it('compares Windows paths case-insensitively while keeping POSIX case-sensitive', () => {
    expect(sameResolvedPath('D:\\work\\demo', 'd:/work/demo', 'linux')).toBe(true)
    expect(sameResolvedPath('D:', 'd:/', 'linux')).toBe(true)
    expect(sameResolvedPath('\\\\SERVER\\Share\\Repo\\', '//server/share/repo', 'linux')).toBe(true)
    expect(sameResolvedPath('D:\\work\\demo\\sub', 'd:/work/demo', 'linux')).toBe(false)
    expect(sameResolvedPath('foo/Bar', 'foo/bar', 'win32')).toBe(true)
    expect(sameResolvedPath('/Users/A/repo', '/users/a/repo', 'linux')).toBe(false)
    expect(sameResolvedPath(null, 'd:/work/demo', 'linux')).toBe(false)
  })
})
