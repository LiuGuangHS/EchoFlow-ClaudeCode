import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  TARGETS,
  NSIS_TARGET,
  check,
  generate,
  readIdentity,
} from './generate-product-identity'
import { readProductEnv, writeProductEnvName } from '../src/utils/productEnv'

const ROOT = path.resolve(import.meta.dir, '..')
const SCRIPT = path.join(ROOT, 'scripts', 'generate-product-identity.ts')
const identity = readIdentity(ROOT)

let outDir: string | undefined

function makeOutDir(): string {
  outDir = mkdtempSync(path.join(tmpdir(), 'product-identity-'))
  return outDir
}

afterEach(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true })
  outDir = undefined
})

describe('product identity generator', () => {
  test('reads the real identity from brand/product.json', () => {
    expect(identity.name).toBe('EchoFlow AgentMates')
    expect(identity.slug).toBe('agentmates')
    expect(identity.mobileExpoSlug).toBe('echoflow-code')
    expect(identity.appId).toBe('com.echoflow.agentmates.desktop')
    expect(identity.mobilePackage).toBe('com.echoflow.agentmates.mobile')
    expect(identity.mobileBundleId).toBe('com.echoflow.agentmates.mobile')
    expect(identity.scheme).toBe('codemobile')
    expect(identity.protocol).toBe('echoflowcode')
    expect(identity.envPrefix).toBe('ECHOFLOW_')
    expect(identity.npmScope).toBe('@echoflow')
    expect(identity.configDir).toBe('echoflow-code')
    expect(identity.adsPublisherId).toBe('pub-1962125033823297')
  })

  test('writes the same generated module to all targets', () => {
    const dir = makeOutDir()
    const files = generate(ROOT, dir)

    expect(files).toEqual([...TARGETS, NSIS_TARGET].map(target => path.join(dir, target)))
    const nsis = readFileSync(path.join(dir, NSIS_TARGET), 'utf8')
    expect(nsis).toContain(`!define ECHOFLOW_PRODUCT_SLUG "${identity.slug}"`)
    expect(nsis).toContain(`!define ECHOFLOW_LEGACY_DESKTOP_PACKAGE_NAME "${identity.legacyDesktopPackageNames[0]}"`)
    expect(nsis).toContain(`!define ECHOFLOW_PRODUCT_CONFIG_DIR "${identity.configDir}"`)
    expect(nsis).toContain('!define ECHOFLOW_LEGACY_SIDECAR_FINDSTR_ARGS "/C:$\\"claude-sidecar-x86_64-pc-windows-msvc.exe$\\"')

    const contents = TARGETS.map(target =>
      readFileSync(path.join(dir, target), 'utf8'),
    )
    expect(new Set(contents).size).toBe(1)

    const content = contents[0]
    expect(content.startsWith('// GENERATED FROM brand/product.json')).toBe(true)
    expect(content).toContain('as const')
    expect(content).toContain('export type ProductIdentity')
    for (const value of Object.values(identity)) {
      expect(content).toContain(JSON.stringify(value))
    }
  })

  test('check passes on fresh output and fails when a file is tampered with', () => {
    const dir = makeOutDir()
    generate(ROOT, dir)
    expect(check(ROOT, dir)).toEqual([])

    const target = path.join(dir, TARGETS[0])
    writeFileSync(target, readFileSync(target, 'utf8').replace('EchoFlow AgentMates', 'Tampered'))

    expect(check(ROOT, dir)).toEqual([TARGETS[0]])
  })

  test('checks actual packaging fields even when generated modules are fresh', () => {
    const root = makeOutDir()
    mkdirSync(path.join(root, 'brand'), { recursive: true })
    writeFileSync(path.join(root, 'brand', 'product.json'), JSON.stringify(identity))
    for (const file of ['package.json', 'desktop/package.json', 'mobile/package.json', 'mobile/app.json', 'adapters/package.json', 'site/package.json', 'desktop/src-tauri/tauri.conf.json', 'desktop/src-tauri/Cargo.toml']) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      writeFileSync(path.join(root, file), readFileSync(path.join(ROOT, file)))
    }
    generate(root)
    expect(check(root)).toEqual([])

    for (const [file, fields] of [
      ['desktop/package.json', ['name', 'productName', 'build.productName', 'build.appId', 'build.protocols.schemes', 'build.artifactName']],
      ['mobile/app.json', ['expo.name', 'expo.slug', 'expo.scheme', 'expo.ios.bundleIdentifier', 'expo.android.package']],
      ['desktop/src-tauri/tauri.conf.json', ['productName', 'identifier', 'app.windows.0.title']],
    ] as const) {
      const original = readFileSync(path.join(root, file), 'utf8')
      for (const field of fields) {
        const config = JSON.parse(original)
        const parts = field.split('.')
        const parent = parts.slice(0, -1).reduce((value, part) => value[part], config)
        parent[parts.at(-1)!] = field.endsWith('schemes') ? ['wrong'] : 'wrong'
        writeFileSync(path.join(root, file), JSON.stringify(config))
        expect(check(root)).toContain(`${file}: ${field} does not match brand/product.json`)
        writeFileSync(path.join(root, file), original)
      }
      writeFileSync(path.join(root, file), '{invalid')
      expect(check(root).some(error => error.startsWith(`${file}:`))).toBe(true)
      writeFileSync(path.join(root, file), '{}')
      expect(check(root).some(error => error.startsWith(`${file}:`))).toBe(true)
      rmSync(path.join(root, file))
      expect(check(root).some(error => error.startsWith(`${file}:`))).toBe(true)
      writeFileSync(path.join(root, file), original)
    }
  })

  test('rejects installer directive injection in identity names', () => {
    const root = makeOutDir()
    mkdirSync(path.join(root, 'brand'), { recursive: true })
    for (const key of ['name', 'slug', 'storageName'] as const) {
      writeFileSync(path.join(root, 'brand', 'product.json'), JSON.stringify({ ...identity, [key]: 'bad"\n!include evil' }))
      expect(() => generate(root)).toThrow('not a safe filesystem/installer name')
    }
  })

  test('detects installer constants drifting from the central identity', () => {
    const dir = makeOutDir()
    generate(ROOT, dir)
    writeFileSync(path.join(dir, NSIS_TARGET), '; stale')
    expect(check(ROOT, dir)).toEqual([NSIS_TARGET])
  })

  test('check exits 0 for fresh output and 1 for stale output', () => {
    const dir = makeOutDir()
    generate(ROOT, dir)

    const fresh = spawnSync(process.execPath, [SCRIPT, '--check', dir], { encoding: 'utf8' })
    expect(fresh.status).toBe(0)

    const stale = path.join(dir, TARGETS[1])
    writeFileSync(stale, '// stale\n')

    const tampered = spawnSync(process.execPath, [SCRIPT, '--check', dir], { encoding: 'utf8' })
    expect(tampered.status).toBe(1)
    expect(tampered.stderr).toContain(TARGETS[1])
  })
})

describe('readProductEnv', () => {
  test('prefers the current prefix', () => {
    const env = { ECHOFLOW_FOO: 'current', CC_HAHA_FOO: 'legacy' }
    expect(readProductEnv('FOO', env)).toBe('current')
  })

  test('falls back to the legacy prefix', () => {
    expect(readProductEnv('FOO', { CC_HAHA_FOO: 'legacy' })).toBe('legacy')
  })

  test('returns undefined when neither prefix is set', () => {
    expect(readProductEnv('FOO', {})).toBeUndefined()
  })

  test('only writes the current prefix', () => {
    expect(writeProductEnvName('FOO')).toBe('ECHOFLOW_FOO')
  })
})
