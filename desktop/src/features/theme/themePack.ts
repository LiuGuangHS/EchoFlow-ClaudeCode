import { strToU8, unzipSync, zipSync } from 'fflate'
import {
  isThemeObject,
  MAX_THEME_BYTES,
  MAX_THEME_IMAGE_BYTES,
  parseTheme,
  themeImage,
  ThemeValidationError,
  type ThemeManifest,
} from '@/api/themes'
import { inspectOfficeZip } from '@/lib/workspace/officeZipGuard'

const imageFormats = new Set(['png', 'jpeg', 'webp'])

function imageData(bytes: Uint8Array, name: string) {
  const extension = name.split('.').pop()?.toLowerCase()
  const format = extension === 'jpg' ? 'jpeg' : extension
  if (!format || !imageFormats.has(format) || bytes.length > MAX_THEME_IMAGE_BYTES) throw new ThemeValidationError()
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return themeImage('data:image/' + format + ';base64,' + btoa(binary))
}

export function themeImageBlob(data: string) {
  const comma = data.indexOf(',')
  const bytes = Uint8Array.from(atob(data.slice(comma + 1)), char => char.charCodeAt(0))
  return new Blob([bytes], { type: data.slice(5, data.indexOf(';')) })
}

function validPath(path: string) {
  return path.length > 0 && path.length <= 512 && !/[\\:\0%]/.test(path)
    && path.split('/').every(part => part && part !== '.' && part !== '..' && part !== '__proto__')
}

function unpack(bytes: Uint8Array) {
  inspectOfficeZip(bytes, {
    maxEntries: 32, maxEntryBytes: MAX_THEME_IMAGE_BYTES, maxTotalBytes: MAX_THEME_BYTES,
    ratioFloorBytes: 1024 * 1024, maxRatio: 200,
  })
  const paths = new Set<string>()
  const files = unzipSync(bytes, {
    filter(entry) {
      const path = entry.name.replace(/\/$/, '')
      if (!validPath(path) || paths.has(path) || ![0, 8].includes(entry.compression)) throw new ThemeValidationError()
      paths.add(path)
      return !entry.name.endsWith('/')
    },
  })
  const manifests = Object.keys(files).filter(path => path.split('/').pop() === 'theme.json')
  const path = manifests[0]
  if (!path || manifests.length !== 1 || path.split('/').length > 2) throw new ThemeValidationError()
  const prefix = path.slice(0, -'theme.json'.length)
  const manifest: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files[path]))
  if (!isThemeObject(manifest) || !isThemeObject(manifest.visuals)) return manifest
  for (const [kind, key] of [['wallpaper', 'source'], ['mascot', 'assetId']] as const) {
    const visual = manifest.visuals[kind]
    if (!isThemeObject(visual)) continue
    const ref = visual[key]
    if (typeof ref !== 'string') throw new ThemeValidationError()
    const relative = ref.replace(/^\.\//, '')
    const image = files[prefix + relative]
    if (!validPath(relative) || !(image instanceof Uint8Array)) throw new ThemeValidationError()
    visual[key] = imageData(image, relative)
  }
  return manifest
}

export function decodeThemePack(bytes: Uint8Array) {
  if (bytes.length > MAX_THEME_BYTES) throw new ThemeValidationError()
  const content = bytes[0] === 0x50 && bytes[1] === 0x4b
    ? unpack(bytes)
    : JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  return parseTheme(content)
}

export function encodeThemePack(theme: ThemeManifest) {
  const manifest = parseTheme(theme)
  const files: Record<string, Uint8Array> = {}
  function addImage(data: string, name: string) {
    const ext = data.slice('data:image/'.length, data.indexOf(';'))
    const path = 'assets/' + name + '.' + ext
    files[path] = Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), char => char.charCodeAt(0))
    return './' + path
  }
  const { wallpaper, mascot } = manifest.visuals ?? {}
  if (wallpaper) wallpaper.source = addImage(wallpaper.source, 'wallpaper')
  if (mascot) mascot.assetId = addImage(mascot.assetId, 'mascot')
  files['theme.json'] = strToU8(JSON.stringify(manifest, null, 2))
  return zipSync(files, { level: 0 })
}

export function downloadTheme(theme: ThemeManifest) {
  const bytes = encodeThemePack(theme)
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = theme.name.replace(/[\\/:*?"<>|]/g, '-') + '.echoflow-skin.zip'
    link.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function readThemeFile(file: File, kind?: 'wallpaper' | 'mascot', draft?: ThemeManifest | null) {
  if (file.size > (kind ? MAX_THEME_IMAGE_BYTES : MAX_THEME_BYTES)) throw new ThemeValidationError()
  const buffer = file.arrayBuffer
    ? await file.arrayBuffer()
    : await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(reader.error)
      reader.onabort = () => reject(new ThemeValidationError())
      reader.readAsArrayBuffer(file)
    })
  const bytes = new Uint8Array(buffer)
  let theme: ThemeManifest
  if (kind) {
    if (!draft) throw new ThemeValidationError()
    const source = imageData(bytes, file.name)
    const visuals = { ...draft.visuals }
    if (kind === 'wallpaper') visuals.wallpaper = { source }
    else visuals.mascot = { assetId: source }
    theme = { ...draft, visuals }
  } else {
    theme = decodeThemePack(bytes)
  }
  if (typeof createImageBitmap === 'function') {
    for (const data of [theme.visuals?.wallpaper?.source, theme.visuals?.mascot?.assetId]) {
      if (!data) continue
      const image = await createImageBitmap(themeImageBlob(data))
      try {
        if (image.width * image.height > 16_777_216) throw new ThemeValidationError()
      } finally {
        image.close()
      }
    }
  }
  return theme
}
