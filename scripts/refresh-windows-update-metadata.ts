#!/usr/bin/env bun

import { createHash } from 'node:crypto'
import { createReadStream, existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parse, stringify } from 'yaml'

type UpdateFileMetadata = {
  url?: string
  sha512?: string
  sha2?: string
  size?: number
  [key: string]: unknown
}

type UpdateMetadata = {
  files?: UpdateFileMetadata[]
  path?: string
  sha512?: string
  sha2?: string
  [key: string]: unknown
}

export type RefreshWindowsUpdateMetadataOptions = {
  installerPath: string
  metadataPath: string
  appUpdatePath?: string
  mode?: 'refresh' | 'rebuild' | 'verify'
}

export type RefreshWindowsUpdateMetadataResult = {
  installerName: string
  sha512: string
  size: number
}

type AppBuilderModule = {
  executeAppBuilderAsJson(args: string[]): Promise<{ sha512: string; size: number }>
}

function usage() {
  return 'Usage: bun run scripts/refresh-windows-update-metadata.ts --installer <path> --metadata <path> [--verify-only] [--app-update <path>]'
}

function readArgValue(argv: string[], index: number, flag: string) {
  const value = argv[index + 1]
  if (!value || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}\n${usage()}`)
  }
  return value
}

function parseArgs(argv: string[]): RefreshWindowsUpdateMetadataOptions {
  let installerPath: string | undefined
  let metadataPath: string | undefined
  let appUpdatePath: string | undefined
  let mode: 'rebuild' | 'verify' = 'rebuild'

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--installer') {
      installerPath = readArgValue(argv, index, arg)
      index += 1
      continue
    }
    if (arg === '--metadata') {
      metadataPath = readArgValue(argv, index, arg)
      index += 1
      continue
    }
    if (arg === '--app-update') {
      appUpdatePath = readArgValue(argv, index, arg)
      index += 1
      continue
    }
    if (arg === '--verify-only') {
      mode = 'verify'
      continue
    }
    throw new Error(usage())
  }

  if (!installerPath || !metadataPath) {
    throw new Error(usage())
  }

  return { installerPath, metadataPath, appUpdatePath, mode }
}

export async function sha512File(filePath: string) {
  const hash = createHash('sha512')
  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(filePath)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', resolvePromise)
  })
  return hash.digest('base64')
}

export async function rebuildWindowsInstallerBlockmap(installerPath: string, outputPath = `${installerPath}.blockmap`) {
  const resolvedInstallerPath = resolve(installerPath)
  const moduleCandidates = [
    resolve('desktop/node_modules/app-builder-lib/out/util/appBuilder.js'),
    resolve('node_modules/app-builder-lib/out/util/appBuilder.js'),
  ]
  const modulePath = moduleCandidates.find(existsSync)
  if (!modulePath) {
    throw new Error('Cannot find app-builder-lib; install desktop dependencies before rebuilding the blockmap')
  }

  const require = createRequire(import.meta.url)
  const { executeAppBuilderAsJson } = require(modulePath) as AppBuilderModule
  return executeAppBuilderAsJson([
    'blockmap',
    '--input',
    resolvedInstallerPath,
    '--output',
    resolve(outputPath),
  ])
}

function readMetadata(filePath: string): UpdateMetadata {
  const parsed = parse(readFileSync(filePath, 'utf8')) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Update metadata must be a YAML object: ${filePath}`)
  }
  return parsed as UpdateMetadata
}

function readBlockmap(blockmapPath: string) {
  if (!lstatSync(blockmapPath).isFile()) throw new Error(`Invalid Windows installer blockmap: ${blockmapPath}`)
  let blockmap: unknown
  try {
    blockmap = JSON.parse(gunzipSync(readFileSync(blockmapPath)).toString('utf8'))
  } catch (error) {
    throw new Error(`Cannot parse Windows installer blockmap ${blockmapPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!blockmap || typeof blockmap !== 'object' || Array.isArray(blockmap)) {
    throw new Error(`Windows installer blockmap must be an object: ${blockmapPath}`)
  }

  const files = (blockmap as { version?: unknown, files?: unknown }).files
  const version = (blockmap as { version?: unknown }).version
  if ((version !== '1' && version !== '2') || !Array.isArray(files) || files.length !== 1) {
    throw new Error(`Windows installer blockmap must contain one supported file entry: ${blockmapPath}`)
  }
  const entry = files[0]
  // At an exact chunk boundary app-builder emits a final empty v2 block.
  const allowsEmptyTail = version === '2' && entry?.name === 'file'
  if (!entry || entry.offset !== 0
    || !Array.isArray(entry.sizes)
    || !Array.isArray(entry.checksums)
    || entry.sizes.length === 0
    || entry.sizes.length !== entry.checksums.length
    || entry.sizes.some((size: number, index: number) => !Number.isSafeInteger(size) || size < 0
      || (size === 0 && !(allowsEmptyTail && index === entry.sizes.length - 1)))
    || entry.checksums.some((checksum: unknown) => typeof checksum !== 'string' || !checksum)) {
    throw new Error(`Invalid Windows installer blockmap entry: ${blockmapPath}`)
  }
  return { version, entry: entry as { name: string; sizes: number[]; checksums: string[] } }
}

async function verifyLegacyBlocks(installerPath: string, entry: ReturnType<typeof readBlockmap>['entry']) {
  let offset = 0
  for (const [index, size] of entry.sizes.entries()) {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(installerPath, { start: offset, end: offset + size - 1 })) hash.update(chunk)
    if (hash.digest('hex') !== entry.checksums[index]!.toLowerCase()) throw new Error('Windows installer blockmap checksum mismatch')
    offset += size
  }
}

async function verifyBlockmap(installerPath: string, size: number, sha512: string, staging: string, rebuild: boolean) {
  const generated = join(staging, 'installer.blockmap')
  const installed = `${installerPath}.blockmap`
  const current = rebuild ? undefined : readBlockmap(installed)
  if (current?.entry.name === basename(installerPath)) {
    if (current.entry.sizes.reduce((sum, block) => sum + block, 0) !== size) throw new Error('Windows installer blockmap size mismatch')
    await verifyLegacyBlocks(installerPath, current.entry)
    return
  }
  // app-builder v2 uses the logical name "file" and its own chunk hashes.
  // Reproduce that map with the locked builder, including the chunk boundaries.
  if (current && current.entry.name !== 'file') throw new Error('Windows installer blockmap filename mismatch')
  const info = await rebuildWindowsInstallerBlockmap(installerPath, generated)
  const reference = readBlockmap(generated)
  if (info.size !== size || info.sha512 !== sha512 || reference.entry.name !== 'file'
    || reference.entry.sizes.reduce((sum, block) => sum + block, 0) !== size
    || (current && !isDeepStrictEqual(current, reference))) {
    throw new Error(`Windows installer blockmap does not match ${basename(installerPath)}`)
  }
  if (rebuild) renameSync(generated, installed)
}

export async function refreshWindowsUpdateMetadata(
  options: RefreshWindowsUpdateMetadataOptions,
): Promise<RefreshWindowsUpdateMetadataResult> {
  const installerPath = resolve(options.installerPath)
  const metadataPath = resolve(options.metadataPath)
  const installerName = basename(installerPath)
  if (options.appUpdatePath) {
    const config = readMetadata(options.appUpdatePath)
    const desktop = JSON.parse(readFileSync(resolve(import.meta.dir, '../desktop/package.json'), 'utf8'))
    const publish = desktop.build.publish[0]
    if (config.provider !== publish.provider || config.owner !== publish.owner || config.repo !== publish.repo ||
        config.publisherName != null || config.verifyUpdateCodeSignature === true) {
      throw new Error('Windows app-update.yml must match the desktop release source and accept unsigned updates')
    }
  }
  const metadata = readMetadata(metadataPath)
  const matchingFiles = Array.isArray(metadata.files)
    ? metadata.files.filter(file => file?.url === installerName)
    : []

  if (!Array.isArray(metadata.files) || metadata.files.length !== 1 || matchingFiles.length !== 1) {
    throw new Error(
      `Expected exactly one update file for ${installerName} in ${metadataPath}, found ${matchingFiles.length}`,
    )
  }
  if (metadata.path !== installerName) {
    throw new Error(`Primary update path does not reference ${installerName} in ${metadataPath}`)
  }

  if (typeof metadata.version !== 'string' || !['x64', 'arm64'].some(arch => installerName.endsWith(`-${metadata.version}-win-${arch}.exe`))) {
    throw new Error(`Windows update version or architecture does not match ${installerName}`)
  }
  const stat = lstatSync(installerPath)
  if (!stat.isFile() || !stat.size) throw new Error(`Invalid Windows installer: ${installerPath}`)
  const size = stat.size
  const sha512 = await sha512File(installerPath)
  const file = matchingFiles[0]!
  const rebuild = options.mode === 'rebuild'
  const staging = mkdtempSync(join(rebuild ? dirname(installerPath) : tmpdir(), 'windows-blockmap-'))
  try {
    await verifyBlockmap(installerPath, size, sha512, staging, rebuild)
    if (options.mode === 'verify') {
      if (file.sha512 !== sha512 || file.size !== size || metadata.sha512 !== sha512) {
        throw new Error(`Windows update checksum or size does not match ${installerName}`)
      }
    } else {
      file.sha512 = sha512
      file.size = size
      delete file.sha2
      metadata.sha512 = sha512
      delete metadata.sha2
      writeFileSync(metadataPath, stringify(metadata))
    }
    return { installerName, sha512, size }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const result = await refreshWindowsUpdateMetadata(options)
    console.log(
      `[refresh-windows-update-metadata] ${options.mode === 'verify' ? 'verified' : 'updated'} ${relative(process.cwd(), resolve(options.metadataPath))} for ${result.installerName} (${result.size} bytes)`,
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(message)
    process.exit(1)
  }
}
