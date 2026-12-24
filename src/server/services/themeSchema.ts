// Pure wire contract. Also used by the renderer before a draft reaches the DOM.
export const THEME_STUDIO_PARENT = 'theme-studio'
export const MAX_THEME_IMAGE_BYTES = 3 * 1024 * 1024
export const MAX_THEME_BYTES = 9 * 1024 * 1024
export const MAX_THEME_LIBRARY_BYTES = 32 * 1024 * 1024

// The service runs without a DOM. The renderer regression checks these reading
// and control colors against the six data-theme declarations in globals.css.
function palette(bg: string, s0: string, s1: string, s2: string, t1: string, t2: string, t3: string, ac: string, ac2: string, on: string) {
  return {
    '--cc-bg': bg, '--cc-s0': s0, '--cc-s1': s1, '--cc-s2': s2,
    '--cc-t1': t1, '--cc-t2': t2, '--cc-t3': t3,
    '--cc-ac': ac, '--cc-ac2': ac2, '--cc-on-ac': on,
  }
}

export const themePalettes = {
  white: palette('#FFFFFF', '#F7F7F6', '#F1F0EE', '#F5F5F3', '#1A1917', '#494640', '#625E58', '#A24A2E', '#8C3F26', '#FFFFFF'),
  paper: palette('#FBF9F4', '#F3EFE5', '#ECE6D8', '#F7F4EC', '#231D12', '#6E6350', '#796E5B', '#96442B', '#7C3620', '#FBF6EC'),
  'warm-classic': palette('#F6F0E1', '#EDE5D1', '#E5DBC3', '#F1EBDA', '#251E11', '#6E6146', '#746951', '#96442B', '#7C3620', '#FBF6EC'),
  celadon: palette('#F5F8F5', '#EAF0EB', '#E0E9E2', '#F0F4F0', '#1C231D', '#5D6B60', '#667268', '#96442B', '#7C3620', '#FBF6EC'),
  dark: palette('#201D17', '#1A1813', '#2B271F', '#252119', '#F2EEE6', '#C4BBA9', '#AAA08E', '#D07B52', '#DE8F66', '#201D17'),
  'ink-blue': palette('#1A1D24', '#15181E', '#252A35', '#20242D', '#E8EAF0', '#9AA1B2', '#858B97', '#D07B52', '#DE8F66', '#1A1D24'),
}

export type ThemeBase = keyof typeof themePalettes
export type ThemeToken = keyof ReturnType<typeof palette> | '--cc-bd' | '--cc-bd2' | '--cc-bd-strong'
export type ThemeTokens = Partial<Record<ThemeToken, string>>
export type ThemeVisuals = {
  wallpaper?: { source: string; opacity?: number; scope?: 'chat' | 'app' | 'both' }
  mascot?: { assetId: string; opacity?: number; scale?: 'sm' | 'md' | 'lg' }
}

export type ThemeManifest = {
  schemaVersion: 1
  name: string
  baseGround: 'light' | 'dark'
  base: ThemeBase
  tokens: ThemeTokens
  windowBackground?: string
  visuals?: ThemeVisuals
}

export type SavedTheme = {
  id: string
  createdAt: string
  updatedAt: string
  manifest: ThemeManifest
}

export type ThemeSnapshot = {
  schemaVersion: 1
  revision: number
  activeId: string | null
  themes: SavedTheme[]
}

export class ThemeValidationError extends Error {
  constructor(readonly code: 'invalid' | 'contrast' = 'invalid') {
    super(code)
  }
}

export function isThemeObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function check(value: unknown): asserts value {
  if (!value) throw new ThemeValidationError()
}

export function themeGround(base: ThemeBase) {
  return base === 'dark' || base === 'ink-blue' ? 'dark' : 'light'
}

export function themeRgb(color: string): number[] {
  return [1, 3, 5].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16))
}

export function mixThemeColors(from: string, to: string, fraction: number) {
  const target = themeRgb(to)
  return '#' + themeRgb(from).map((channel, index) => {
    const value = channel + (target[index]! - channel) * fraction
    return Math.round(value).toString(16).padStart(2, '0')
  }).join('')
}

function luminance(color: string) {
  const rgb = themeRgb(color).map(byte => {
    const value = byte / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722
}

export function themeContrast(a: string, b: string) {
  const first = luminance(a)
  const second = luminance(b)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

export function resolveThemeColors({ base, tokens }: Pick<ThemeManifest, 'base' | 'tokens'>) {
  const colors = { ...themePalettes[base], ...tokens }
  const surfaces = [colors['--cc-bg'], colors['--cc-s0'], colors['--cc-s1'], colors['--cc-s2']]
  const readableOnSurfaces = (color: string) => surfaces.every(surface => themeContrast(color, surface) >= 4.5)
  if (tokens['--cc-ac'] && !tokens['--cc-ac2']) colors['--cc-ac2'] = tokens['--cc-ac']
  for (const key of ['--cc-t1', '--cc-t2', '--cc-t3', '--cc-ac', '--cc-ac2'] as const) {
    if (readableOnSurfaces(colors[key])) continue
    // Only inherited tiers can fall back. Explicit colors must pass as given.
    if (tokens[key] || key === '--cc-t1') throw new ThemeValidationError('contrast')
    const inherited = colors[key]
    for (let step = 1; step <= 20; step++) {
      colors[key] = mixThemeColors(inherited, colors['--cc-t1'], step / 20)
      if (readableOnSurfaces(colors[key])) break
    }
  }
  const accents = [colors['--cc-ac'], colors['--cc-ac2']]
  const readable = (text: string) => accents.every(bg => themeContrast(text, bg) >= 4.5)
  if (!readable(colors['--cc-on-ac'])) {
    const fallback = ['#000000', '#ffffff'].find(readable)
    if (tokens['--cc-on-ac'] || !fallback) throw new ThemeValidationError('contrast')
    colors['--cc-on-ac'] = fallback
  }
  return colors
}

function color(value: unknown): string {
  check(typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value))
  return value
}

const tokenNames = new Set([...Object.keys(themePalettes.white), '--cc-bd', '--cc-bd2', '--cc-bd-strong'])

export function themeImage(value: unknown): string {
  check(typeof value === 'string' && value.length <= MAX_THEME_IMAGE_BYTES * 4 / 3 + 32)
  const match = /^data:image\/(png|jpeg|webp);base64,([\da-zA-Z+/]+=*)$/.exec(value)
  check(match)
  let bytes: string
  try {
    bytes = atob(match[2]!)
  } catch {
    throw new ThemeValidationError()
  }
  check(bytes.length <= MAX_THEME_IMAGE_BYTES)
  switch (match[1]) {
    case 'png':
      check(bytes.startsWith('\x89PNG\r\n\x1a\n') && bytes.slice(12, 16) === 'IHDR'
        && bytes.includes('IDAT') && bytes.slice(-8, -4) === 'IEND')
      break
    case 'jpeg':
      check(bytes.startsWith('\xff\xd8\xff') && bytes.endsWith('\xff\xd9'))
      break
    case 'webp':
      check(bytes.startsWith('RIFF') && bytes.slice(8, 15) === 'WEBPVP8')
      break
  }
  return value
}

function opacity(value: unknown) {
  if (value === undefined) return undefined
  check(typeof value === 'number' && value >= 0 && value <= 1)
  return value
}

export function parseThemeVisuals(value: unknown) {
  check(isThemeObject(value))
  const { wallpaper, mascot } = value
  const visuals: ThemeVisuals = {}
  if (wallpaper !== undefined) {
    check(isThemeObject(wallpaper))
    const { source, scope } = wallpaper
    visuals.wallpaper = { source: themeImage(source), opacity: opacity(wallpaper.opacity) }
    if (scope !== undefined) {
      check(scope === 'both' || scope === 'app' || scope === 'chat')
      visuals.wallpaper.scope = scope
    }
  }
  if (mascot !== undefined) {
    check(isThemeObject(mascot))
    const { assetId, scale } = mascot
    visuals.mascot = { assetId: themeImage(assetId), opacity: opacity(mascot.opacity) }
    if (scale !== undefined) {
      check(scale === 'sm' || scale === 'md' || scale === 'lg')
      visuals.mascot.scale = scale
    }
  }
  return visuals
}

export function parseTheme(value: unknown): ThemeManifest {
  check(isThemeObject(value) && value.schemaVersion === 1)
  const { baseGround, tokens, name } = value
  check(typeof name === 'string' && name.trim().length > 0 && name.length <= 100 && !/[\r\n\0]/.test(name))
  check(baseGround === 'light' || baseGround === 'dark')
  const base = value.base === undefined ? (baseGround === 'light' ? 'white' : 'dark') : value.base
  check(typeof base === 'string' && Object.prototype.hasOwnProperty.call(themePalettes, base))
  check(themeGround(base as ThemeBase) === baseGround && isThemeObject(tokens))
  const manifest: ThemeManifest = { schemaVersion: 1, name: name.trim(), baseGround, base: base as ThemeBase, tokens: {} }
  for (const [key, item] of Object.entries(tokens)) {
    check(tokenNames.has(key))
    manifest.tokens[key as ThemeToken] = color(item)
  }
  if (value.windowBackground !== undefined) manifest.windowBackground = color(value.windowBackground)
  if (value.visuals !== undefined) manifest.visuals = parseThemeVisuals(value.visuals)
  resolveThemeColors(manifest)
  return manifest
}

export function parseThemeSnapshot(value: unknown): ThemeSnapshot {
  check(isThemeObject(value) && value.schemaVersion === 1)
  const { revision, activeId, themes } = value
  check(typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0)
  check(Array.isArray(themes))
  const ids = new Set<string>()
  const entries = themes.map(entry => {
    check(isThemeObject(entry))
    const { id, createdAt, updatedAt } = entry
    check(typeof id === 'string' && /^[a-z\d-]{1,64}$/.test(id) && !ids.has(id))
    check(typeof createdAt === 'string' && typeof updatedAt === 'string')
    ids.add(id)
    return { id, createdAt, updatedAt, manifest: parseTheme(entry.manifest) }
  })
  if (activeId === null) return { schemaVersion: 1, revision, activeId: null, themes: entries }
  check(typeof activeId === 'string' && ids.has(activeId))
  return { schemaVersion: 1, revision, activeId, themes: entries }
}
