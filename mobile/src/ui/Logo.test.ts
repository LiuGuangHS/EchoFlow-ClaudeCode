import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'bun:test'

const here = dirname(fileURLToPath(import.meta.url))
const logoPath = join(here, 'Logo.tsx')
const iconPath = join(here, '..', '..', 'assets', 'icon.png')
const adaptiveIconForegroundPath = join(here, '..', '..', 'assets', 'icon-foreground.png')
const iconIosPath = join(here, '..', '..', 'assets', 'icon-ios.png')

const sourceSvgPath = join(here, '..', '..', '..', 'brand', 'echoflow-logo.svg')
const desktopIconPath = join(here, '..', '..', '..', 'desktop', 'public', 'app-icon.png')

// Follow the repo's isolated-mock convention: mock.module is process-global in
// bun, so the render assertion runs in a child process (see ProfileContent.test.ts).
test('mobile Logo renders the self-owned app-icon asset, not the inline upstream CC mark', () => {
  const script = `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const pngPath = ${JSON.stringify(iconPath)}
    const rnPath = ${JSON.stringify(import.meta.resolve('react-native'))}
    // The asset is a binary PNG; replace it with a sentinel so this process
    // never parses raster bytes, while Logo still receives the require result.
    mock.module(pngPath, () => ({ default: 'SELF_OWNED_APP_ICON' }))
    mock.module(rnPath, () => ({ Image: 'Image' }))
    const { Logo } = await import(${JSON.stringify(logoPath)})
    const expectedSource = require(pngPath)
    const node = Logo({ size: 34 })
    assert.equal(node.type, 'Image')
    assert.equal(node.props.source, expectedSource)
    assert.equal(node.props.style.width, 34)
    assert.equal(node.props.style.height, 34)
    assert.equal(node.props.style.resizeMode, 'contain')
    assert.equal(node.props.accessibilityRole, 'image')
    assert.equal(node.props.accessibilityLabel, 'EchoFlow AgentMates 标志')
    assert.ok(!JSON.stringify(node).includes('437.75 695.01'), 'no inline CC geometry')
  `
  execFileSync(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
})

test('Logo references the self-owned icon asset that actually ships', () => {
  const src = readFileSync(logoPath, 'utf8')
  // Real raster derivative of the source SVG, shared by app.json and the app UI.
  expect(src).toContain("require('../../assets/icon.png')")
  // The upstream CC geometry must not be inlined any more.
  expect(src).not.toContain('437.75 695.01')
  expect(src).not.toContain('viewBox="250 300 524 434"')

  expect(existsSync(iconPath)).toBe(true)
  const bytes = readFileSync(iconPath)
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  // The shared app icon is a 1024px raster derived from the canonical SVG.
  expect(bytes.length).toBeGreaterThan(100_000)
})

test('app.json icons are the self-owned artwork, with an opaque iOS derivative', () => {
  const sourceSvg = readFileSync(sourceSvgPath, 'utf8')
  expect(sourceSvg).toContain('<linearGradient id="cloud"')
  expect(sourceSvg).toContain('M192 199L135 248L192 297')
  expect(readFileSync(iconPath)).toEqual(readFileSync(desktopIconPath))

  // iOS app icons must be opaque (no alpha channel). Derived by flattening the
  // self-owned source, not by guessing a shape.
  const ios = readFileSync(iconIosPath)
  expect(ios.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  expect(ios.readUInt32BE(16)).toBe(1024) // width
  expect(ios.readUInt32BE(20)).toBe(1024) // height
  expect(ios[25]).toBe(2) // PNG colour type 2 = RGB (no alpha)
})

test('Android adaptive icon ships a separate RGBA foreground over white', () => {
  const appJson = JSON.parse(readFileSync(join(here, '..', '..', 'app.json'), 'utf8'))
  expect(appJson.expo.android.adaptiveIcon.foregroundImage).toBe('./assets/icon-foreground.png')
  expect(appJson.expo.android.adaptiveIcon.backgroundColor).toBe('#FFFFFF')

  const foreground = readFileSync(adaptiveIconForegroundPath)
  expect(foreground.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  expect(foreground.readUInt32BE(16)).toBe(1024)
  expect(foreground.readUInt32BE(20)).toBe(1024)
  expect(foreground[25]).toBe(6) // RGBA. check:brand-assets verifies the visible pixels.
})
