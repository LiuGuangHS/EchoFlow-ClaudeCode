import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { parseTheme, resolveThemeColors, themeContrast, themeGround, themePalettes } from '@/api/themes'
import { THEME_MODES } from '@/types/settings'
import { decodeThemePack, encodeThemePack } from './themePack'
import { themeFromPrompt } from './themePrompt'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6qQAAAAASUVORK5CYII='
const manifest = {
  schemaVersion: 1, id: 'existing', name: 'Sakura', baseGround: 'light', windowBackground: '#faf6f6',
  tokens: { '--cc-bg': '#fff8f6', '--cc-t1': '#3a2628', '--cc-ac': '#b33a5d' },
}
const bytes = (value: unknown) => strToU8(JSON.stringify(value))

describe('custom theme import and export', () => {
  it('round trips local wallpaper and mascot images from a wrapped skin with no filesystem references', () => {
    const packed = zipSync({
      'Sakura/theme.json': bytes({ ...manifest, visuals: {
        wallpaper: { source: './assets/wall.png', opacity: 0.1, scope: 'both' },
        mascot: { assetId: 'assets/corner.png', scale: 'sm' },
      } }),
      'Sakura/assets/wall.png': Buffer.from(png, 'base64'),
      'Sakura/assets/corner.png': Buffer.from(png, 'base64'),
    })
    const imported = decodeThemePack(packed)
    expect(imported).not.toHaveProperty('id')
    expect(imported.visuals?.wallpaper?.source).toBe('data:image/png;base64,' + png)
    expect(imported.visuals?.mascot?.scale).toBe('sm')
    const exported = encodeThemePack({ ...imported, name: 'Another' })
    expect(Object.keys(unzipSync(exported))).toEqual(expect.arrayContaining(['theme.json', 'assets/wallpaper.png', 'assets/mascot.png']))
    expect(decodeThemePack(exported)).toEqual({ ...imported, name: 'Another' })
    expect(decodeThemePack(bytes(manifest))).toMatchObject({ name: 'Sakura', windowBackground: '#faf6f6' })
  })

  it('rejects path escape, external refs, missing assets, mislabeled images and ambiguous manifests', () => {
    for (const source of ['../wall.png', '/wall.png', 'http://example.invalid/wall.png', 'assets/missing.png', 'assets/wall.png']) {
      const pack = zipSync({
        'theme.json': bytes({ ...manifest, visuals: { wallpaper: { source } } }),
        'assets/wall.png': strToU8('<svg />'),
      })
      expect(() => decodeThemePack(pack)).toThrow()
    }
    for (const file of ['../extra', 'nested/theme.json', 'x\\..\\image.png', 'nested/dir/theme.json']) {
      expect(() => decodeThemePack(zipSync({ 'theme.json': bytes(manifest), [file]: bytes(manifest) }))).toThrow()
    }
    expect(() => decodeThemePack(bytes({ name: 'Not a skin' }))).toThrow()
    expect(() => decodeThemePack(bytes({ ...manifest, tokens: { '--cc-t1': '#888888' } }))).toThrow('contrast')
    expect(() => decodeThemePack(bytes({ ...manifest, tokens: { '--cc-ac': '#efefef' } }))).toThrow('contrast')
    expect(() => decodeThemePack(bytes({ ...manifest, tokens: { color: 'red' } }))).toThrow()
  })

  it('refuses excessive compressed inputs before preview', () => {
    const pack = zipSync({ 'theme.json': bytes(manifest), 'assets/big.png': new Uint8Array(5 * 1024 * 1024) })
    expect(() => decodeThemePack(pack)).toThrow()
  })

  it.each(THEME_MODES)('uses the real %s base colors and keeps reading text at 4.5:1', base => {
    const css = readFileSync(join(__dirname, '../../theme/globals.css'), 'utf8')
    const declaration = css.split('[data-theme="' + base + '"] {').find(part => part.split('}')[0]!.includes('--cc-bg:'))!
    for (const [key, value] of Object.entries(themePalettes[base])) {
      expect(declaration.split('}')[0]).toContain(key + ': ' + value + ';')
    }
    const colors = resolveThemeColors(parseTheme({ ...manifest, base, baseGround: themeGround(base), tokens: {} }))
    for (const text of [colors['--cc-t1'], colors['--cc-t2'], colors['--cc-t3']]) {
      for (const surface of [colors['--cc-bg'], colors['--cc-s0'], colors['--cc-s1'], colors['--cc-s2']]) {
        expect(themeContrast(text, surface)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})

describe('offline theme instructions', () => {
  it.each(['Make the accent blue', '强调色改蓝色', '強調色改藍色', 'アクセントを青に', '강조색을 파란색으로'])('edits an accent in %s', prompt => {
    const original = parseTheme(manifest)
    const result = themeFromPrompt(original, prompt)
    expect(result.tokens['--cc-ac']).not.toBe(original.tokens['--cc-ac'])
    expect(result.tokens['--cc-t1']).toBe(original.tokens['--cc-t1'])
    expect(result.windowBackground).toBe(original.windowBackground)
  })
  it('understands multiple semantic targets and keeps unsupported instructions out of the draft', () => {
    const original = parseTheme(manifest)
    const edited = themeFromPrompt(original, '背景 #fffbef，侧栏 #fef9ed，文字 #322222')
    expect(edited.tokens).toMatchObject({ '--cc-bg': '#fffbef', '--cc-s0': '#fef9ed', '--cc-t1': '#322222' })
    expect(() => themeFromPrompt(original, 'no matches')).toThrow()
    expect(() => themeFromPrompt(original, 'text #ffffff')).toThrow('contrast')
  })

  it('uses a requested ground and supports relative adjustments to the current colors', () => {
    const base = parseTheme({ ...manifest, tokens: {} })
    const dark = themeFromPrompt(base, '切换深色模式，侧栏再暗一点')
    expect(dark.base).toBe('dark')
    expect(dark.baseGround).toBe('dark')
    const first = dark.tokens['--cc-s0']!
    expect(first < themePalettes.dark['--cc-s0'].toLowerCase()).toBe(true)
    const second = themeFromPrompt(dark, 'Make the sidebar lighter')
    expect(second.tokens['--cc-s0']! > first).toBe(true)
    expect(themeFromPrompt(second, 'ライトモード').baseGround).toBe('light')
  })
})
