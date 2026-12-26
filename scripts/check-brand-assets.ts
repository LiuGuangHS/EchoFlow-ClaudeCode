#!/usr/bin/env bun

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const root = path.resolve(import.meta.dir, '..')

const retiredMedia = [
  'site/src/pages/home/assets/project-session.png',
  'docs/images/readme/cover-en.webp',
  'docs/images/readme/cover-zh.webp',
  'docs/images/readme-cover-en.jpg',
  'docs/images/readme-cover-zh.jpg',
]

for (const relative of retiredMedia) {
  assert.equal(existsSync(path.join(root, relative)), false, relative + ' is retired legacy brand media')
}

const sourcePath = path.join(root, 'brand', 'echoflow-logo.svg')
const source = await readFile(sourcePath)
const sourceText = source.toString('utf8')

const svgCopies = [
  'desktop/public/app-icon.svg',
  'desktop/src-tauri/app-icon.svg',
  'desktop/src-tauri/app-icon-macos.svg',
  'desktop/src-tauri/icons/tray/tray.svg',
  'docs/images/app-icon.svg',
  'docs/images/app-icon-dark.svg',
]

for (const relative of svgCopies) {
  assert.deepEqual(await readFile(path.join(root, relative)), source, relative + ' differs from the canonical SVG')
}

const rasterAssets: Array<[string, number, string?]> = [
  ['desktop/public/app-icon.png', 1024],
  ['desktop/public/apple-touch-icon.png', 180],
  ['desktop/public/favicon-16x16.png', 16],
  ['desktop/public/favicon-32x32.png', 32],
  ['desktop/public/icon-192x192.png', 192],
  ['desktop/public/icon-512x512.png', 512],
  ['desktop/src-tauri/app-icon.png', 1024],
  ['desktop/src-tauri/icons/icon.png', 512],
  ['desktop/src-tauri/icons/32x32.png', 32],
  ['desktop/src-tauri/icons/64x64.png', 64],
  ['desktop/src-tauri/icons/128x128.png', 128],
  ['desktop/src-tauri/icons/128x128@2x.png', 256],
  ['desktop/src-tauri/icons/256x256.png', 256],
  ['desktop/src-tauri/icons/512x512.png', 512],
  ['desktop/src-tauri/icons/StoreLogo.png', 50],
  ['desktop/src-tauri/icons/tray/tray.png', 16],
  ['desktop/src-tauri/icons/tray/tray@2x.png', 32],
  ['mobile/assets/icon.png', 1024],
  ['mobile/assets/icon-ios.png', 1024, '#FFFFFF'],
  ['docs/images/app-icon.png', 1024],
  ['docs/images/app-icon-dark.png', 1024],
  ['docs/public/images/app-icon.png', 1024],
]

for (const size of [32, 64, 128, 256, 512]) {
  rasterAssets.push(['desktop/src-tauri/icons/' + size + 'x' + size + '.png', size])
}

for (const size of [30, 44, 71, 89, 107, 142, 150, 284, 310]) {
  rasterAssets.push(['desktop/src-tauri/icons/Square' + size + 'x' + size + 'Logo.png', size])
}

for (const [name, size] of [
  ['AppIcon-20x20@1x.png', 20],
  ['AppIcon-20x20@2x.png', 40],
  ['AppIcon-20x20@2x-1.png', 40],
  ['AppIcon-20x20@3x.png', 60],
  ['AppIcon-29x29@1x.png', 29],
  ['AppIcon-29x29@2x.png', 58],
  ['AppIcon-29x29@2x-1.png', 58],
  ['AppIcon-29x29@3x.png', 87],
  ['AppIcon-40x40@1x.png', 40],
  ['AppIcon-40x40@2x.png', 80],
  ['AppIcon-40x40@2x-1.png', 80],
  ['AppIcon-40x40@3x.png', 120],
  ['AppIcon-60x60@2x.png', 120],
  ['AppIcon-60x60@3x.png', 180],
  ['AppIcon-76x76@1x.png', 76],
  ['AppIcon-76x76@2x.png', 152],
  ['AppIcon-83.5x83.5@2x.png', 167],
  ['AppIcon-512@2x.png', 1024],
] as const) {
  rasterAssets.push(['desktop/src-tauri/icons/ios/' + name, size, '#FFFFFF'])
}

for (const [directory, size] of [
  ['mipmap-mdpi', 48],
  ['mipmap-hdpi', 72],
  ['mipmap-xhdpi', 96],
  ['mipmap-xxhdpi', 144],
  ['mipmap-xxxhdpi', 192],
] as const) {
  for (const name of ['ic_launcher.png', 'ic_launcher_foreground.png', 'ic_launcher_round.png']) {
    rasterAssets.push(['desktop/src-tauri/icons/android/' + directory + '/' + name, size])
  }
}

for (const [relative, size, background] of rasterAssets) {
  let expected = sharp(sourcePath).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  if (background) expected = expected.flatten({ background })
  const actualPixels = await sharp(path.join(root, relative)).ensureAlpha().raw().toBuffer()
  const expectedPixels = await expected.ensureAlpha().raw().toBuffer()
  assert.deepEqual(actualPixels, expectedPixels, relative + ' differs from the canonical SVG rendering')
}

// Android masks a 108 dp layer. Keep the whole mark inside the central 66 dp circle.
const foreground = sharp(path.join(root, 'mobile/assets/icon-foreground.png'))
const { data: alpha, info } = await foreground.extractChannel('alpha').raw().toBuffer({ resolveWithObject: true })
assert.equal(info.width, info.height)
const center = info.width / 2
const safeRadius = info.width * 33 / 108
let outerRadius = 0
for (let index = 0; index < alpha.length; index++) {
  if (alpha[index] === 0) continue
  const x = index % info.width + 0.5 - center
  const y = Math.floor(index / info.width) + 0.5 - center
  outerRadius = Math.max(outerRadius, Math.hypot(x, y))
}
assert.ok(outerRadius > 0 && outerRadius <= safeRadius, 'Android foreground is empty or exceeds the adaptive icon safe zone')

const logoData = 'data:image/svg+xml;base64,' + source.toString('base64')
for (const relative of ['docs/images/logo-horizontal.svg', 'docs/images/logo-horizontal-dark.svg']) {
  assert.ok((await readFile(path.join(root, relative), 'utf8')).includes(logoData), relative + ' does not embed the canonical SVG mark')
  const wordmarkSvg = await readFile(path.join(root, relative), 'utf8')
  assert.ok(wordmarkSvg.includes('>EchoFlow</text>') && wordmarkSvg.includes('>AgentMates</text>'), relative + ' does not use the canonical product wordmark')
  const rendered = await sharp(path.join(root, relative)).ensureAlpha().raw().toBuffer()
  const pngPath = relative.replace(/\.svg$/, '.png')
  const actual = await sharp(path.join(root, pngPath)).ensureAlpha().raw().toBuffer()
  assert.deepEqual(actual, rendered, pngPath + ' differs from its SVG wordmark')
}

const bannerSvg = await readFile(path.join(root, 'docs', 'public', 'images', 'banner.svg'), 'utf8')
assert.ok(bannerSvg.includes('>EchoFlow AgentMates</text>'), 'banner.svg does not use the canonical product name')

const windowsIcon = await readFile(path.join(root, 'desktop/src-tauri/icons/icon.ico'))
assert.equal(windowsIcon.readUInt16LE(0), 0, 'The Windows icon has an invalid reserved field')
assert.equal(windowsIcon.readUInt16LE(2), 1, 'The Windows icon has an invalid resource type')
assert.ok(windowsIcon.readUInt16LE(4) >= 5, 'The Windows icon is missing common display sizes')

const macIcon = await readFile(path.join(root, 'desktop/src-tauri/icons/icon.icns'))
assert.equal(macIcon.toString('ascii', 0, 4), 'icns', 'The macOS icon has an invalid file header')
assert.equal(macIcon.readUInt32BE(4), macIcon.byteLength, 'The macOS icon length field is out of sync')

assert.ok(sourceText.includes('M192 199L135 248L192 297'), 'The code mark is missing from the canonical SVG')
console.log('[brand-assets] SVG source and platform derivatives match')
