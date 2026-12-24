import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { getEchoFlowInternalDir } from '../services/echoFlowConfigRoot.js'
import { handleThemesApi } from './themes.js'
import type { ThemeSnapshot } from '../services/themeSchema.js'

const theme = {
  schemaVersion: 1,
  name: 'Ink',
  baseGround: 'light',
  tokens: { '--cc-bg': '#fffefa', '--cc-t1': '#2a231b', '--cc-ac': '#84492a' },
}
let previous: string | undefined
let root: string
let path: string

beforeEach(async () => {
  previous = process.env.CLAUDE_CONFIG_DIR
  root = await mkdtemp(join(tmpdir(), 'echoflow-themes-'))
  process.env.CLAUDE_CONFIG_DIR = root
  path = join(getEchoFlowInternalDir(), 'themes.json')
})

afterEach(async () => {
  if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previous
  await rm(root, { recursive: true, force: true })
})

function request(action = '', data?: unknown) {
  const url = new URL('/api/themes' + action, 'http://localhost')
  const req = new Request(url, { method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data) })
  return handleThemesApi(req, url, url.pathname.slice(1).split('/'))
}

async function state(action = '', data?: unknown) {
  const response = await request(action, data)
  expect(response.status).toBe(200)
  return await response.json() as ThemeSnapshot
}

describe('theme library API', () => {
  it('leaves a legacy installation untouched on read and supports save, apply, restore and delete', async () => {
    expect(await state()).toEqual({ schemaVersion: 1, revision: 0, activeId: null, themes: [] })
    expect(await Bun.file(path).exists()).toBe(false)
    const saved = await state('/save', { theme })
    const id = saved.themes[0]!.id
    expect(saved.activeId).toBeNull()
    expect((await state('/apply', { id, expectedRevision: 1 })).activeId).toBe(id)
    expect((await state('/apply', { id: null, expectedRevision: 2 })).activeId).toBeNull()
    await state('/apply', { id, expectedRevision: 3 })
    expect(await state('/delete', { id, expectedRevision: 4 })).toMatchObject({ revision: 5, themes: [], activeId: null })
    expect((await request('/apply', { id, expectedRevision: 5 })).status).toBe(404)
    expect((await request('/%zz', {})).status).toBe(404)
    expect((await request('/save')).status).toBe(405)
  })

  it('allocates independent IDs on concurrent imports including truncated, Unicode and reserved names', async () => {
    const long = 'a'.repeat(70)
    const names = ['state', '白纸', '白纸', long + 'b', long + 'c', 'dark', 'Ink', 'Ink']
    await Promise.all(names.map(name => state('/save', { theme: { ...theme, id: 'state', name } })))
    const saved = await state()
    const ids = saved.themes.map(entry => entry.id)
    expect(new Set(ids).size).toBe(names.length)
    expect(ids).not.toContain('state')
    expect(ids).not.toContain('dark')
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]{1,64}$/)
    const imported = await state('/save', { theme: { ...theme, id: ids[0] } })
    expect(imported.themes.length).toBe(names.length + 1)
    expect(imported.themes.slice(0, -1)).toEqual(saved.themes)
  })

  it('only updates an explicitly targeted version, retaining creation time and unowned fields', async () => {
    const saved = await state('/save', { theme, apply: true, expectedRevision: 0 })
    const entry = saved.themes[0]!
    expect(saved.activeId).toBe(entry.id)
    const extended = { ...entry, extra: 1, manifest: { ...entry.manifest, authorNote: 'keep' } }
    await writeFile(path, JSON.stringify({ ...saved, extension: 'keep', themes: [extended] }))
    const change = { theme: { ...theme, name: 'Revised' }, targetId: entry.id, expectedRevision: 1 }
    const responses = await Promise.all([request('/save', change), request('/save', change)])
    expect(responses.map(r => r.status).sort()).toEqual([200, 409])
    const bytes = await readFile(path, 'utf8')
    expect(JSON.parse(bytes)).toMatchObject({
      extension: 'keep', revision: 2, activeId: entry.id,
      themes: [{ id: entry.id, createdAt: entry.createdAt, extra: 1, manifest: { name: 'Revised', authorNote: 'keep' } }],
    })
    expect((await request('/delete', { id: entry.id, expectedRevision: 1 })).status).toBe(409)
    expect((await request('/save', { ...change, targetId: 'missing', expectedRevision: 2 })).status).toBe(404)
    expect(await readFile(path, 'utf8')).toBe(bytes)
  })

  it('rejects unreadable or future libraries without rewriting any bytes', async () => {
    await mkdir(dirname(path), { recursive: true })
    for (const bytes of ['{', '{"schemaVersion":2}', '{"schemaVersion":1,"themes":[{}]}']) {
      await writeFile(path, bytes)
      expect((await request('/save', { theme })).status).toBe(409)
      expect(await readFile(path, 'utf8')).toBe(bytes)
    }
  })

  it('decodes actual image pixels and preserves unowned visual metadata on a rename', async () => {
    const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6qQAAAAASUVORK5CYII='
    const wallpaper = { source, opacity: 0.12 }
    const withImage = { ...theme, visuals: { wallpaper } }
    const saved = await state('/save', { theme: withImage, apply: true, expectedRevision: 0 })
    const entry = saved.themes[0]!
    expect(entry.manifest.visuals?.wallpaper).toEqual(wallpaper)
    await writeFile(path, JSON.stringify({
      ...saved, themes: [{ ...entry, manifest: { ...entry.manifest, visuals: {
        wallpaper: { ...wallpaper, anchor: 'top' }, extension: { author: 'fixture' },
      } } }],
    }))
    await state('/save', { targetId: entry.id, theme: { ...withImage, name: 'Renamed' }, expectedRevision: 1 })
    const disk = JSON.parse(await readFile(path, 'utf8'))
    expect(disk.themes[0].manifest.visuals).toEqual({
      wallpaper: { ...wallpaper, anchor: 'top' }, extension: { author: 'fixture' },
    })
    const damaged = Buffer.from(source.split(',')[1]!, 'base64')
    damaged.fill(0, damaged.indexOf('IDAT') + 4, damaged.length - 12)
    const invalid = { ...theme, visuals: { wallpaper: { source: 'data:image/png;base64,' + damaged.toString('base64') } } }
    expect((await request('/save', { theme: invalid, apply: true, expectedRevision: 2 })).status).toBe(400)
    expect((await state()).revision).toBe(2)
  })

  it('retains the active theme on invalid colors, images, unsupported versions and low text contrast', async () => {
    const saved = await state('/save', { theme, apply: true, expectedRevision: 0 })
    const malicious = [
      { schemaVersion: 2 }, { tokens: { '--cc-unknown': '#123456' } },
      { tokens: { '--cc-bg': 'url(https://invalid.example)' } },
      { tokens: { '--cc-t1': '#777777', '--cc-bg': '#ffffff' } },
      { tokens: { '--cc-t2': '#eeeeee' } }, { tokens: { '--cc-t3': '#aaaaaa' } },
      { tokens: { '--cc-on-ac': '#ffffff', '--cc-ac': '#eeeeee' } },
      { tokens: { '--cc-s0': '#242424', '--cc-t1': '#212121' } },
      { visuals: { wallpaper: { source: 'https://invalid.example' } } },
      { visuals: { mascot: { assetId: 'data:image/png;base64,ZmFrZQ==' } } },
    ]
    for (const patch of malicious) {
      const res = await request('/save', { theme: { ...theme, ...patch }, apply: true, expectedRevision: 1 })
      expect(res.status).toBe(400)
    }
    expect(await state()).toEqual(saved)
  })
})
