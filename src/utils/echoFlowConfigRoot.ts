import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

import { PRODUCT_IDENTITY, PRODUCT_NAME, PRODUCT_APP_ID, PRODUCT_CONFIG_DIR } from './productIdentity.generated'

export const ECHOFLOW_APP_NAME = PRODUCT_NAME
export const ECHOFLOW_APP_ID = PRODUCT_APP_ID
export const ECHOFLOW_INTERNAL_DIR = PRODUCT_CONFIG_DIR
export const ECHOFLOW_MARKER_FILE = 'app.json'
export const ECHOFLOW_DATA_ENV = 'CLAUDE_CONFIG_DIR'

export type ResolveOptions = {
  env?: Readonly<Record<string, string | undefined>>
  platform?: NodeJS.Platform
  homeDir?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export type EchoFlowOwnershipMarker = {
  owner: string
  appId: typeof ECHOFLOW_APP_ID
  schemaVersion: 1
}

export const LEGACY_OWNERSHIP_NAMES: readonly string[] = [PRODUCT_IDENTITY.storageName, ...PRODUCT_IDENTITY.legacyDesktopNames]

type PreviousMarker = { owner: string; appId: 'com.echoflow.code.desktop'; schemaVersion: 1 }

function isPreviousMarker(value: unknown): value is PreviousMarker {
  return isRecord(value) && value.owner === PRODUCT_IDENTITY.storageName && value.appId === 'com.echoflow.code.desktop' && value.schemaVersion === 1
}

export function isEchoFlowOwnershipMarker(value: unknown, directory?: string): value is EchoFlowOwnershipMarker | PreviousMarker {
  if (directory && isPreviousMarker(value)) {
    const home = os.homedir()
    const previousRoots = [
      path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), PRODUCT_IDENTITY.storageName),
      path.join(home, 'Library', 'Application Support', PRODUCT_IDENTITY.storageName),
      getDefaultEchoFlowConfigDir({ platform: 'linux', homeDir: home }),
    ]
    const canonical = realpathSync.native(directory)
    return previousRoots.some(root => lstatSync(root, { throwIfNoEntry: false })?.isDirectory()
      && realpathSync.native(root) === canonical)
  }
  return isRecord(value)
    && typeof value.owner === 'string'
    && (value.owner === PRODUCT_NAME || LEGACY_OWNERSHIP_NAMES.includes(value.owner))
    && value.appId === PRODUCT_APP_ID
    && value.schemaVersion === 1
}

function namedDefaultRoot(local: string, platform: 'win32' | 'darwin'): string {
  const current = path.join(local, ECHOFLOW_APP_NAME)
  const previous = path.join(local, PRODUCT_IDENTITY.storageName)
  // macOS Electron can create an empty default profile even after userData
  // was bound to the verified 0.7.7 root. Keep that binding on relaunch.
  const profile = lstatSync(current, { throwIfNoEntry: false })
  if (profile && (platform !== 'darwin' || !profile.isDirectory() || readdirSync(current).length > 0)) return current
  const directory = lstatSync(previous, { throwIfNoEntry: false })
  if (!directory) return current
  if (!directory.isDirectory()) throw new Error('Linked or invalid previous desktop profile')
  const marker = getEchoFlowMarkerPath(previous)
  const file = lstatSync(marker, { throwIfNoEntry: false })
  if (!file) return current
  if (!file.isFile() || file.nlink !== 1) throw new Error('Linked or invalid previous desktop marker')
  const value: unknown = JSON.parse(readFileSync(marker, 'utf8'))
  return isPreviousMarker(value) || isEchoFlowOwnershipMarker(value) ? previous : current
}

const browserDirectories = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Dictionaries',
  'Local Storage', 'Network', 'Partitions', 'Session Storage', 'Shared Dictionary', 'blob_storage',
  'IndexedDB', 'WebStorage', 'ShaderCache', 'GrShaderCache', 'Crashpad',
])
const browserFiles = new Set([
  '.updaterId', 'Local State', 'Preferences', 'lockfile', 'DIPS', 'DIPS-wal', 'DIPS-shm', 'DIPS-journal',
  'SharedStorage', 'SharedStorage-wal', 'SharedStorage-shm', 'SharedStorage-journal',
])

/** v0.7.7 used populated Local even when Chromium left a separate package profile in Roaming.
 * Leave that browser state untouched. Any app state or unknown entry still requires resolution. */
export function retainedWindowsBrowserProfile(root: string, options: ResolveOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== 'win32') return
  const env = options.env ?? process.env
  if (!env.APPDATA || !env.LOCALAPPDATA || !path.isAbsolute(env.APPDATA) || !path.isAbsolute(env.LOCALAPPDATA)) return
  if (root !== path.join(env.LOCALAPPDATA, PRODUCT_IDENTITY.storageName)) return
  const browser = path.join(env.APPDATA, PRODUCT_IDENTITY.legacyDesktopPackageNames[0])
  if (!lstatSync(browser, { throwIfNoEntry: false })?.isDirectory()) return
  if (namedDefaultRoot(env.LOCALAPPDATA, 'win32') !== root ||
    realpathSync.native(root) !== root || realpathSync.native(browser) !== browser) return
  // Login partitions and the updater ID are optional in earlier installations.
  const required = new Set(['Local State', 'Preferences'])
  for (const entry of readdirSync(browser, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!browserDirectories.has(entry.name)) return
    } else {
      if (!entry.isFile() || (!browserFiles.has(entry.name) && !/^[a-z]{2}-[A-Z]{2}-\d+-\d+\.bdic$/.test(entry.name))) return
      if (lstatSync(path.join(browser, entry.name)).nlink !== 1) return
    }
    required.delete(entry.name)
  }
  if (!required.size) return browser
}

export function getDefaultEchoFlowConfigDir(options: ResolveOptions = {}): string {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const homeDir = options.homeDir ?? os.homedir()

  if (platform === 'win32') {
    return namedDefaultRoot(env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local'), platform)
  }

  if (platform === 'darwin') {
    return namedDefaultRoot(path.join(homeDir, 'Library', 'Application Support'), platform)
  }

  return path.join(env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share'), PRODUCT_CONFIG_DIR)
}

export type StorageBinding = Readonly<{
  root: string
  internalDir: string
  selection: 'default' | 'explicit'
  /** Launch context for storage maintenance, never a source of business data. */
  location?: { file: string; moveSource?: string }
}>

let boundRoot: StorageBinding | undefined

/** All launch controls must describe the same complete root. */
export function resolveStorageBinding(options: ResolveOptions & { roots?: readonly string[] } = {}): StorageBinding {
  const env = options.env ?? process.env
  const candidates = [env[ECHOFLOW_DATA_ENV], ...(options.roots ?? [])].filter((value): value is string => !!value)
  const normalize = (value: string): string => {
    if (value.includes('\0') || !path.isAbsolute(value)) throw new Error('Storage root must be an absolute directory')
    return path.resolve(value)
  }
  const root = normalize(candidates[0] ?? getDefaultEchoFlowConfigDir(options))
  if (candidates.some(candidate => normalize(candidate) !== root)) throw new Error('Conflicting storage root selections')
  return Object.freeze({ root, internalDir: path.join(root, ECHOFLOW_INTERNAL_DIR), selection: candidates.length ? 'explicit' : 'default' })
}

/** Call only after migration/validation, before importing any business writer. */
export function bindStorageRoot(binding: StorageBinding): void {
  const resolved = resolveStorageBinding({ env: {}, roots: [binding.root] })
  if (resolved.internalDir !== binding.internalDir) throw new Error('Invalid storage binding')
  if (boundRoot && boundRoot.root !== binding.root) throw new Error('Storage root is already bound; restart before changing it')
  const selected = process.env[ECHOFLOW_DATA_ENV]
  if (selected && path.resolve(selected) !== binding.root) throw new Error('Storage binding conflicts with launch environment')
  boundRoot = Object.freeze({ ...binding })
  process.env[ECHOFLOW_DATA_ENV] = binding.root
}

export function getEchoFlowConfigDir(options: ResolveOptions = {}): string {
  if (boundRoot && !options.env && !options.platform && !options.homeDir) {
    if (process.env[ECHOFLOW_DATA_ENV] !== boundRoot.root) throw new Error('Storage root changed after binding')
    return boundRoot.root
  }
  return resolveStorageBinding(options).root
}

export function getEchoFlowInternalDir(configDir = getEchoFlowConfigDir()): string {
  return path.join(configDir, ECHOFLOW_INTERNAL_DIR)
}

export function getEchoFlowMarkerPath(configDir = getEchoFlowConfigDir()): string {
  return path.join(configDir, ECHOFLOW_MARKER_FILE)
}

export function buildEchoFlowOwnershipMarker(): EchoFlowOwnershipMarker {
  return {
    owner: ECHOFLOW_APP_NAME,
    appId: ECHOFLOW_APP_ID,
    schemaVersion: 1,
  }
}

export async function ensureEchoFlowConfigRoot(configDir = getEchoFlowConfigDir()): Promise<void> {
  await fs.mkdir(configDir, { recursive: true })
  const markerPath = getEchoFlowMarkerPath(configDir)
  const marker = buildEchoFlowOwnershipMarker()
  try {
    const raw = await fs.readFile(markerPath, 'utf-8')
    const parsed = JSON.parse(raw) as unknown
    if (!isEchoFlowOwnershipMarker(parsed, configDir)) {
      throw new Error('Storage ownership marker is foreign, invalid, or from a future version')
    }
    const existing = parsed
    const next = { ...existing, ...marker }
    if (JSON.stringify(existing) === JSON.stringify(next)) return
    await fs.writeFile(markerPath, JSON.stringify(next, null, 2) + '\n', 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    await fs.writeFile(markerPath, JSON.stringify(marker, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  }
}
