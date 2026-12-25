#!/usr/bin/env bun

/**
 * Generates the product identity modules from `brand/product.json`.
 *
 * `brand/product.json` owns the generated constants. `--check` also verifies the
 * desktop and mobile packaging fields that must match this identity.
 *
 *   bun run scripts/generate-product-identity.ts            # write
 *   bun run scripts/generate-product-identity.ts --check    # verify only
 *   bun run scripts/generate-product-identity.ts <outDir>   # test fixture
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { LEGACY_SIDECAR_PREFIX } from '../src/shared/brandCompatibility'
import { LEGACY_ENV_NAMES } from '../src/shared/brandCompatibility'

export type ProductIdentity = {
  brandName: string
  shortName: string
  name: string
  slug: string
  mobileExpoSlug: string
  cliCommand: string
  npmScope: string
  packages: {
    root: string
    cli: string
    desktop: string
    mobile: string
    adapters: string
    site: string
  }
  storageName: string
  mobileArtifactPrefix: string
  appId: string
  mobilePackage: string
  mobileBundleId: string
  scheme: string
  protocol: string
  repoUrl: string
  repoSlug: string
  docsUrl: string
  legacyRepoUrls: string[]
  legacyDocsUrls: string[]
  legacyDesktopNames: string[]
  legacyDesktopPackageNames: string[]
  legacyMobileArtifactPrefixes: string[]
  legacyCliCommands: string[]
  envPrefix: string
  configDir: string
  adsPublisherId: string
  wordmark: {
    primary: string
    accent: string
  }
}

export const TARGETS = [
  'src/utils/productIdentity.generated.ts',
  'desktop/src/lib/productIdentity.generated.ts',
  'mobile/src/config/productIdentity.generated.ts',
  'src/shared/brandIdentity.generated.ts',
] as const

export const NSIS_TARGET = 'desktop/build/product-identity.generated.nsh'
export const PRODUCT_SOURCE = 'brand/product.json'

const HEADER = '// GENERATED FROM brand/product.json — do not edit. Run `bun run product:identity`.\n'
const escapeNsisValue = (value: string): string => value.replaceAll('"', '$\\"')

export function renderNsis(identity: ProductIdentity): string {
  const values = {
    ECHOFLOW_PRODUCT_NAME: identity.name,
    ECHOFLOW_PRODUCT_SLUG: identity.slug,
    ECHOFLOW_STORAGE_NAME: identity.storageName,
    ECHOFLOW_PRODUCT_CONFIG_DIR: identity.configDir,
    ECHOFLOW_LEGACY_DESKTOP_PACKAGE_NAME: identity.legacyDesktopPackageNames[0] ?? identity.slug,
    ECHOFLOW_LEGACY_PRODUCT_NAME: identity.legacyDesktopNames[0] ?? identity.name,
    ECHOFLOW_LEGACY_SLUG_PROFILE_NAME: identity.legacyDesktopNames.find(name => /^[a-z0-9][a-z0-9-]*$/.test(name)) ?? identity.configDir,
    ECHOFLOW_LEGACY_PORTABLE_ENV: LEGACY_ENV_NAMES.APP_PORTABLE_DIR,
    ECHOFLOW_LEGACY_PROCESS_CSV: 'agentmates-processes.csv',
    ECHOFLOW_LEGACY_SIDECAR_FINDSTR_ARGS: [
      `x86_64-pc-windows-msvc`,
      `aarch64-pc-windows-msvc`,
      '',
    ].map(suffix => `/C:"${LEGACY_SIDECAR_PREFIX}${suffix ? `-${suffix}` : ''}.exe"`).join(' '),
  }
  return '; GENERATED FROM brand/product.json — do not edit.\n' + Object.entries(values)
    .map(([key, value]) => `!define ${key} "${escapeNsisValue(value)}"\n`).join('')
}

export function render(identity: ProductIdentity): string {
  const entries = Object.entries(identity)
    .map(([key, value]) => `  ${key}: ${JSON.stringify(value)},`)
    .join('\n')
  return [
    HEADER,
    'export const PRODUCT_IDENTITY = {',
    entries,
    '} as const',
    '',
    'export type ProductIdentity = typeof PRODUCT_IDENTITY',
    '',
    'export const PRODUCT_NAME = PRODUCT_IDENTITY.name',
    'export const PRODUCT_SHORT_NAME = PRODUCT_IDENTITY.shortName',
    'export const PRODUCT_BRAND_NAME = PRODUCT_IDENTITY.brandName',
    'export const PRODUCT_SLUG = PRODUCT_IDENTITY.slug',
    'export const PRODUCT_CLI_COMMAND = PRODUCT_IDENTITY.cliCommand',
    'export const PRODUCT_APP_ID = PRODUCT_IDENTITY.appId',
    'export const PRODUCT_REPO_URL = PRODUCT_IDENTITY.repoUrl',
    'export const PRODUCT_ENV_PREFIX = PRODUCT_IDENTITY.envPrefix',
    'export const PRODUCT_CONFIG_DIR = PRODUCT_IDENTITY.configDir',
    'export const PRODUCT_ALLOWED_DOCS_URLS = [PRODUCT_IDENTITY.docsUrl, ...PRODUCT_IDENTITY.legacyDocsUrls] as const',
    '',
  ].join('\n')
}

export function readIdentity(root: string): ProductIdentity {
  const raw = JSON.parse(readFileSync(path.join(root, PRODUCT_SOURCE), 'utf8')) as ProductIdentity
  const required: Array<keyof ProductIdentity> = [
    'brandName', 'shortName', 'name', 'slug', 'mobileExpoSlug', 'cliCommand', 'npmScope', 'storageName',
    'appId', 'mobilePackage', 'mobileBundleId', 'scheme',
    'protocol', 'repoUrl', 'repoSlug', 'docsUrl', 'envPrefix',
    'configDir', 'adsPublisherId', 'mobileArtifactPrefix',
  ]
  const missing = required.filter(key => typeof raw[key] !== 'string' || (raw[key] as string).length === 0)
  if (missing.length > 0) {
    throw new Error(`${PRODUCT_SOURCE} is missing required string fields: ${missing.join(', ')}`)
  }
  for (const key of ['name', 'shortName', 'slug', 'mobileExpoSlug', 'cliCommand', 'storageName'] as const) {
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(raw[key] as string)) {
      throw new Error(`${PRODUCT_SOURCE}: ${key} is not a safe filesystem/installer name`)
    }
  }
  for (const key of ['legacyRepoUrls', 'legacyDocsUrls', 'legacyDesktopNames', 'legacyDesktopPackageNames', 'legacyMobileArtifactPrefixes', 'legacyCliCommands'] as const) {
    if (!Array.isArray(raw[key]) || raw[key].some(item => typeof item !== 'string' || item.length === 0)) {
      throw new Error(`${PRODUCT_SOURCE}: ${key} must be a string array`)
    }
  }
  if (!raw.packages || typeof raw.packages !== 'object') {
    throw new Error(`${PRODUCT_SOURCE}: packages is required`)
  }
  if (!raw.wordmark || typeof raw.wordmark !== 'object') {
    throw new Error(`${PRODUCT_SOURCE}: wordmark is required`)
  }
  return raw
}

function generatedFiles(identity: ProductIdentity): Record<string, string> {
  return {
    ...Object.fromEntries(TARGETS.map(target => [target, render(identity)])),
    [NSIS_TARGET]: renderNsis(identity),
  }
}

export function generate(root: string, outDir = root): string[] {
  return Object.entries(generatedFiles(readIdentity(root))).map(([target, content]) => {
    const file = path.join(outDir, target)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, content, 'utf8')
    return file
  })
}

export function check(root: string, outDir = root): string[] {
  const identity = readIdentity(root)
  const errors: string[] = Object.entries(generatedFiles(identity)).filter(([target, expected]) => {
    try {
      return readFileSync(path.join(outDir, target), 'utf8') !== expected
    } catch {
      return true
    }
  }).map(([target]) => target)
  const packagingFields: Record<string, Record<string, string | string[]>> = {
    'package.json': {
      name: identity.packages.root,
    },
    'desktop/package.json': {
      name: identity.packages.desktop,
      productName: identity.name,
      'build.artifactName': `${identity.name.replaceAll(' ', '-')}-${'${version}'}-${'${os}'}-${'${arch}'}.${'${ext}'}`,
      'build.productName': identity.name,
      'build.appId': identity.appId,
      'build.protocols.schemes': [identity.protocol],
      'build.publish.0.repo': identity.repoSlug.split('/')[1]!,
    },
    'mobile/package.json': {
      name: identity.packages.mobile,
    },
    'adapters/package.json': {
      name: identity.packages.adapters,
    },
    'site/package.json': {
      name: identity.packages.site,
    },
    'desktop/src-tauri/tauri.conf.json': {
      productName: identity.name,
      identifier: identity.appId,
      'app.windows.0.title': identity.name,
    },
    'mobile/app.json': {
      'expo.name': identity.name,
      'expo.slug': identity.mobileExpoSlug,
      'expo.scheme': identity.scheme,
      'expo.ios.bundleIdentifier': identity.mobileBundleId,
      'expo.android.package': identity.mobilePackage,
    },
  }
  for (const [file, fields] of Object.entries(packagingFields)) {
    try {
      const config = JSON.parse(readFileSync(path.join(root, file), 'utf8'))
      for (const [field, value] of Object.entries(fields)) {
        const actual = field.split('.').reduce((entry, key) => entry?.[key], config)
        if (JSON.stringify(actual) !== JSON.stringify(value)) {
          errors.push(`${file}: ${field} does not match ${PRODUCT_SOURCE}`)
        }
      }
    } catch (error) {
      errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  try {
    const cargo = Bun.TOML.parse(readFileSync(path.join(root, 'desktop/src-tauri/Cargo.toml'), 'utf8')) as { package: { name: string }, lib: { name: string } }
    if (cargo.package.name !== identity.slug) errors.push(`desktop/src-tauri/Cargo.toml: package.name does not match ${PRODUCT_SOURCE}`)
    if (cargo.lib.name !== `${identity.slug.replaceAll('-', '_')}_lib`) errors.push(`desktop/src-tauri/Cargo.toml: lib.name does not match ${PRODUCT_SOURCE}`)
  } catch (error) {
    errors.push(`desktop/src-tauri/Cargo.toml: ${error instanceof Error ? error.message : String(error)}`)
  }
  return errors
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const root = path.resolve(import.meta.dir, '..')
  if (args.includes('--check')) {
    const stale = check(root, args.find(arg => !arg.startsWith('--')))
    if (stale.length > 0) {
      console.error(`[product-identity] identity inconsistencies:\n${stale.map(file => `- ${file}`).join('\n')}`)
      process.exit(1)
    }
    console.log('[product-identity] generated files match brand/product.json')
  } else {
    const outDir = args.find(arg => !arg.startsWith('--'))
    for (const file of generate(root, outDir)) console.log(`[product-identity] wrote ${file}`)
  }
}
