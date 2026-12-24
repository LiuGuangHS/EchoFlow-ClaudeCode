import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getImageProcessor } from '../../tools/FileReadTool/imageProcessor.js'
import { lock } from '../../utils/lockfile.js'
import { resolveManagedStoragePath } from '../../utils/managedStoragePath.js'
import { ApiError } from '../middleware/errorHandler.js'
import { getEchoFlowInternalDir } from './echoFlowConfigRoot.js'
import {
  MAX_THEME_LIBRARY_BYTES,
  parseTheme,
  parseThemeSnapshot,
  themePalettes,
  ThemeValidationError,
  type SavedTheme,
  type ThemeManifest,
  type ThemeSnapshot,
} from './themeSchema.js'

type ThemeAction = 'save' | 'apply' | 'delete'

function libraryPath() {
  return resolveManagedStoragePath(join(getEchoFlowInternalDir(), 'themes.json'), 'Theme library')
}

async function readLibrary(path: string, preserveUnknown = false): Promise<ThemeSnapshot> {
  try {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > MAX_THEME_LIBRARY_BYTES) throw new ThemeValidationError()
    const library = JSON.parse(await readFile(path, 'utf8'))
    // Keep the original object for read-modify-write. Only the validated
    // projection goes to clients, including on installations with extra fields.
    const snapshot = parseThemeSnapshot(library)
    return preserveUnknown ? library : snapshot
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { schemaVersion: 1, revision: 0, activeId: null, themes: [] }
    }
    if (error instanceof SyntaxError || error instanceof ThemeValidationError) {
      throw ApiError.conflict('Unreadable or unsupported theme library')
    }
    throw error
  }
}

async function writeLibrary(path: string, library: ThemeSnapshot) {
  const data = JSON.stringify(library) + '\n'
  if (Buffer.byteLength(data) > MAX_THEME_LIBRARY_BYTES) {
    throw new ApiError(413, 'Theme library is full', 'THEME_TOO_LARGE')
  }
  const temp = path + '.' + randomUUID() + '.tmp'
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(data)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temp, path)
  } finally {
    await unlink(temp).catch(() => {})
  }
}

function allocateId(name: string, themes: SavedTheme[]) {
  const used = new Set(['state', ...Object.keys(themePalettes), ...themes.map(entry => entry.id)])
  const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'theme'
  let id = stem
  for (let i = 2; used.has(id); i++) {
    const suffix = '-' + i
    id = stem.slice(0, 64 - suffix.length) + suffix
  }
  return id
}

async function validateImages({ visuals }: ThemeManifest) {
  for (const image of [visuals?.wallpaper?.source, visuals?.mascot?.assetId]) {
    if (!image) continue
    const processor = await getImageProcessor()
    try {
      const input = processor(Buffer.from(image.slice(image.indexOf(',') + 1), 'base64'))
      const { format, width, height } = await input.metadata()
      if (width * height > 16_777_216 || !image.startsWith('data:image/' + format + ';')) {
        throw new ThemeValidationError()
      }
      await input.resize(1, 1).png().toBuffer()
    } catch {
      throw new ThemeValidationError()
    }
  }
}

function findTheme(library: ThemeSnapshot, id: unknown) {
  if (typeof id !== 'string') throw new ThemeValidationError()
  const entry = library.themes.find(theme => theme.id === id)
  if (!entry) throw ApiError.notFound('Theme not found')
  return entry
}

async function mutateLibrary(library: ThemeSnapshot, action: ThemeAction, body: Record<string, unknown>) {
  const createOnly = action === 'save' && body.targetId === undefined && !body.apply
  if ((!createOnly || body.expectedRevision !== undefined) && body.expectedRevision !== library.revision) {
    throw ApiError.conflict('Theme library changed')
  }
  if (action === 'save') {
    if (body.apply !== undefined && typeof body.apply !== 'boolean') throw new ThemeValidationError()
    const manifest = parseTheme(body.theme)
    await validateImages(manifest)
    const now = new Date().toISOString()
    let entry: SavedTheme
    if (body.targetId === undefined) {
      // An imported manifest's id is metadata, never permission to replace a theme.
      entry = { id: allocateId(manifest.name, library.themes), createdAt: now, updatedAt: now, manifest }
      library.themes.push(entry)
    } else {
      entry = findTheme(library, body.targetId)
      const previous = entry.manifest.visuals
      const { wallpaper, mascot } = manifest.visuals ?? {}
      entry.manifest = {
        ...entry.manifest, ...manifest,
        windowBackground: manifest.windowBackground,
        visuals: previous || manifest.visuals ? {
          ...previous,
          wallpaper: wallpaper && { ...previous?.wallpaper, ...wallpaper },
          mascot: mascot && { ...previous?.mascot, ...mascot },
        } : undefined,
      }
      entry.updatedAt = now
    }
    if (body.apply) library.activeId = entry.id
  } else if (action === 'apply') {
    library.activeId = body.id === null ? null : findTheme(library, body.id).id
  } else {
    const { id } = findTheme(library, body.id)
    library.themes = library.themes.filter(entry => entry.id !== id)
    if (library.activeId === id) library.activeId = null
  }
  library.revision++
}

export class ThemeService {
  private static writes = Promise.resolve()

  static drainForMigration() {
    return this.writes
  }

  static async read() {
    return readLibrary(libraryPath())
  }

  static update(action: ThemeAction, body: Record<string, unknown>) {
    const path = libraryPath()
    const write = this.writes.then(async () => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      const release = await lock(path, { realpath: false, retries: { retries: 30, minTimeout: 10, maxTimeout: 100 } })
      try {
        const library = await readLibrary(path, true)
        await mutateLibrary(library, action, body)
        const snapshot = parseThemeSnapshot(library)
        await writeLibrary(path, library)
        return snapshot
      } finally {
        await release()
      }
    })
    this.writes = write.then(() => {}, () => {})
    return write
  }
}
