#!/usr/bin/env bun

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const root = path.resolve(import.meta.dir, '..')
const source = path.join(root, 'brand', 'echoflow-logo.svg')
const product = JSON.parse(readFileSync(path.join(root, 'brand', 'product.json'), 'utf8')) as {
  name: string
  wordmark: { primary: string; accent: string }
}
const sourceSvg = readFileSync(source)
const sourceSvgText = sourceSvg.toString('utf8')

function ensureParent(file: string) {
  mkdirSync(path.dirname(file), { recursive: true })
}

function copy(file: string, contents: Buffer | string) {
  ensureParent(file)
  writeFileSync(file, contents)
}

async function renderPng(file: string, size: number, background?: string) {
  ensureParent(file)
  let image = sharp(source).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  if (background) image = image.flatten({ background })
  await image.png().toFile(file)
}

async function iconPng(size: number) {
  return sharp(source).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
}

async function adaptiveForegroundPng(file: string, size: number) {
  // At 56 dp the cloud's lower-right tip fits inside Android's 66 dp safe circle.
  const padding = Math.round(size * (108 - 56) / 2 / 108)
  const artworkSize = size - 2 * padding
  await sharp(source)
    .resize(artworkSize, artworkSize)
    .extend({ top: padding, bottom: padding, left: padding, right: padding, background: 'transparent' })
    .png()
    .toFile(file)
}

async function writeWindowsIcon(file: string) {
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const images = await Promise.all(sizes.map(iconPng))
  const headerSize = 6 + images.length * 16
  const entriesSize = images.reduce((total, image) => total + image.byteLength, 0)
  const icon = Buffer.alloc(headerSize + entriesSize)
  icon.writeUInt16LE(0, 0)
  icon.writeUInt16LE(1, 2)
  icon.writeUInt16LE(images.length, 4)
  let imageOffset = headerSize
  images.forEach((image, index) => {
    const entryOffset = 6 + index * 16
    icon.writeUInt8(sizes[index] === 256 ? 0 : sizes[index], entryOffset)
    icon.writeUInt8(sizes[index] === 256 ? 0 : sizes[index], entryOffset + 1)
    icon.writeUInt8(0, entryOffset + 2)
    icon.writeUInt8(0, entryOffset + 3)
    icon.writeUInt16LE(1, entryOffset + 4)
    icon.writeUInt16LE(32, entryOffset + 6)
    icon.writeUInt32LE(image.byteLength, entryOffset + 8)
    icon.writeUInt32LE(imageOffset, entryOffset + 12)
    image.copy(icon, imageOffset)
    imageOffset += image.byteLength
  })
  ensureParent(file)
  writeFileSync(file, icon)
}

async function writeMacIcon(file: string) {
  const sizes = [16, 32, 64, 128, 256, 512, 1024]
  const chunkTypes = ['icp4', 'icp5', 'icp6', 'ic07', 'ic08', 'ic09', 'ic10']
  const images = await Promise.all(sizes.map(iconPng))
  const chunks = images.map((image, index) => {
    const chunk = Buffer.alloc(8 + image.byteLength)
    chunk.write(chunkTypes[index], 0, 4, 'ascii')
    chunk.writeUInt32BE(chunk.byteLength, 4)
    image.copy(chunk, 8)
    return chunk
  })
  const totalSize = 8 + chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
  const icon = Buffer.alloc(totalSize)
  icon.write('icns', 0, 4, 'ascii')
  icon.writeUInt32BE(totalSize, 4)
  let offset = 8
  for (const chunk of chunks) {
    chunk.copy(icon, offset)
    offset += chunk.byteLength
  }
  ensureParent(file)
  writeFileSync(file, icon)
}

function replaceEmbeddedMark(file: string) {
  let original = readFileSync(file, 'utf8')
  const data = sourceSvg.toString('base64')
  const embeddedImage = /href="data:image\/(?:png|svg\+xml);base64,[^"]+"/
  if (!embeddedImage.test(original)) throw new Error('Could not find the embedded brand mark in ' + file)
  original = original.replace(embeddedImage, 'href="data:image/svg+xml;base64,' + data + '"')
  const texts = Array.from(original.matchAll(/<text\b[^>]*>[^<]*<\/text>/g)).map(match => ({ index: match.index!, raw: match[0] }))
  if (texts.length >= 2) {
    const primaryTag = texts[0]!.raw.replace(/font-size="[^"]+"/, 'font-size="132"').replace(/>([^<]*)<\/text>$/, `>${product.wordmark.primary}</text>`)
    const accentTag = texts[1]!.raw.replace(/font-size="[^"]+"/, 'font-size="104"').replace(/>([^<]*)<\/text>$/, `>${product.wordmark.accent}</text>`)
    original = original.slice(0, texts[0]!.index) + primaryTag + original.slice(texts[0]!.index + texts[0]!.raw.length)
    original = original.replace(texts[1]!.raw, accentTag)
    original = original.replace(/<path d="M1080 414H1502"/, '<path d="M1450 414H1810"')
    original = original.replace(/<path d="M1538 414H1666"/, '<path d="M1846 414H1940"')
  }
  writeFileSync(file, original)
}

function renderBannerSvg() {
  const file = path.join(root, 'docs', 'public', 'images', 'banner.svg')
  let original = readFileSync(file, 'utf8')
  original = original.replace(/<text([^>]*)>EchoFlow Code<\/text>/, `<text$1>${product.name}</text>`)
  original = original.replace(/<text([^>]*)>github\.com\/[^<]*<\/text>/, '<text$1>github.com/LiuGuangHS/EchoFlow-AgentMates</text>')
  writeFileSync(file, original)
}

async function generate() {
  const publicDir = path.join(root, 'desktop', 'public')
  const tauriDir = path.join(root, 'desktop', 'src-tauri')
  const tauriIcons = path.join(tauriDir, 'icons')
  const mobileAssets = path.join(root, 'mobile', 'assets')
  const docsImages = path.join(root, 'docs', 'images')

  for (const file of [
    path.join(publicDir, 'app-icon.svg'),
    path.join(tauriDir, 'app-icon.svg'),
    path.join(tauriDir, 'app-icon-macos.svg'),
    path.join(tauriIcons, 'tray', 'tray.svg'),
    path.join(docsImages, 'app-icon.svg'),
    path.join(docsImages, 'app-icon-dark.svg'),
  ]) copy(file, sourceSvgText)

  for (const [name, size] of [
    ['app-icon.png', 1024],
    ['icon-512x512.png', 512],
    ['icon-192x192.png', 192],
    ['favicon-32x32.png', 32],
    ['favicon-16x16.png', 16],
    ['apple-touch-icon.png', 180],
  ] as const) await renderPng(path.join(publicDir, name), size)

  await renderPng(path.join(tauriDir, 'app-icon.png'), 1024)
  await renderPng(path.join(tauriIcons, 'icon.png'), 512)
  for (const size of [32, 64, 128, 256, 512]) await renderPng(path.join(tauriIcons, size + 'x' + size + '.png'), size)
  await renderPng(path.join(tauriIcons, '128x128@2x.png'), 256)
  for (const size of [30, 44, 71, 89, 107, 142, 150, 284, 310]) {
    await renderPng(path.join(tauriIcons, 'Square' + size + 'x' + size + 'Logo.png'), size)
  }
  await renderPng(path.join(tauriIcons, 'StoreLogo.png'), 50)

  const iosSizes: Record<string, number> = {
    'AppIcon-20x20@1x.png': 20,
    'AppIcon-20x20@2x.png': 40,
    'AppIcon-20x20@2x-1.png': 40,
    'AppIcon-20x20@3x.png': 60,
    'AppIcon-29x29@1x.png': 29,
    'AppIcon-29x29@2x.png': 58,
    'AppIcon-29x29@2x-1.png': 58,
    'AppIcon-29x29@3x.png': 87,
    'AppIcon-40x40@1x.png': 40,
    'AppIcon-40x40@2x.png': 80,
    'AppIcon-40x40@2x-1.png': 80,
    'AppIcon-40x40@3x.png': 120,
    'AppIcon-60x60@2x.png': 120,
    'AppIcon-60x60@3x.png': 180,
    'AppIcon-76x76@1x.png': 76,
    'AppIcon-76x76@2x.png': 152,
    'AppIcon-83.5x83.5@2x.png': 167,
    'AppIcon-512@2x.png': 1024,
  }
  for (const [name, size] of Object.entries(iosSizes)) {
    await renderPng(path.join(tauriIcons, 'ios', name), size, '#FFFFFF')
  }

  for (const [name, size] of [
    ['mipmap-mdpi', 48],
    ['mipmap-hdpi', 72],
    ['mipmap-xhdpi', 96],
    ['mipmap-xxhdpi', 144],
    ['mipmap-xxxhdpi', 192],
  ] as const) {
    const destination = path.join(tauriIcons, 'android', name)
    for (const file of ['ic_launcher.png', 'ic_launcher_foreground.png', 'ic_launcher_round.png']) {
      await renderPng(path.join(destination, file), size)
    }
  }

  await renderPng(path.join(tauriIcons, 'tray', 'tray.png'), 16)
  await renderPng(path.join(tauriIcons, 'tray', 'tray@2x.png'), 32)
  await writeWindowsIcon(path.join(tauriIcons, 'icon.ico'))
  await writeMacIcon(path.join(tauriIcons, 'icon.icns'))

  await renderPng(path.join(mobileAssets, 'icon.png'), 1024)
  await adaptiveForegroundPng(path.join(mobileAssets, 'icon-foreground.png'), 1024)
  await renderPng(path.join(mobileAssets, 'icon-ios.png'), 1024, '#FFFFFF')

  await renderPng(path.join(docsImages, 'app-icon.png'), 1024)
  await renderPng(path.join(docsImages, 'app-icon-dark.png'), 1024)
  await renderPng(path.join(root, 'docs', 'public', 'images', 'app-icon.png'), 1024)
  replaceEmbeddedMark(path.join(docsImages, 'logo-horizontal.svg'))
  replaceEmbeddedMark(path.join(docsImages, 'logo-horizontal-dark.svg'))
  await sharp(path.join(docsImages, 'logo-horizontal.svg')).png().toFile(path.join(docsImages, 'logo-horizontal.png'))
  await sharp(path.join(docsImages, 'logo-horizontal-dark.svg')).png().toFile(path.join(docsImages, 'logo-horizontal-dark.png'))
  renderBannerSvg()
}

generate().catch(error => {
  console.error(error)
  process.exitCode = 1
})
