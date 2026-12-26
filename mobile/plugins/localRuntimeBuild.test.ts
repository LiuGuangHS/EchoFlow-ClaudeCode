import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import app from '../app.json'
import { withTestRuntime } from '../app.config'
import { installTestRuntime } from './withLocalRuntime'
import { androidBunSha256 } from './localRuntimeArtifact'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(arch = 183) {
  const dir = mkdtempSync(join(tmpdir(), 'mobile-build-'))
  roots.push(dir)
  const android = join(dir, 'android')
  const filename = 'libagentmates-sidecar.so'
  const dest = join(android, 'app/src/main/jniLibs/arm64-v8a', filename)
  const binary = Buffer.alloc(512)
  binary.set([0x7f, 0x45, 0x4c, 0x46, 2, 1])
  binary.writeUInt16LE(3, 16)
  binary.writeUInt16LE(arch, 18)
  binary.writeBigUInt64LE(256n, 24)
  binary.write('/system/bin/linker64\0', 128)
  const sha256 = createHash('sha256').update(binary).digest('hex')
  const manifest = {
    protocol: 1, target: 'bun-linux-arm64-android', bun: '1.4.3',
    inputSha256: androidBunSha256, sha256, size: binary.length,
  }
  writeFileSync(join(dir, filename), binary)
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  return { dir, android, dest, binary, filename }
}

test('prebuild validates the ARM64 binary, including the embedded application', () => {
  const { dir, android, dest, binary, filename } = fixture()
  installTestRuntime(android, dir)
  installTestRuntime(android, dir)
  expect(readFileSync(dest)).toEqual(binary)
  binary[binary.length - 1] = 1
  writeFileSync(join(dir, filename), binary)
  expect(() => installTestRuntime(android, dir)).toThrow('SHA-256')
  installTestRuntime(android, undefined)
  expect(existsSync(dest)).toBe(false)
})

test('prebuild rejects missing inputs, the host binary and a mismatched manifest', () => {
  const { dir, android, dest } = fixture(62)
  mkdirSync(android)
  expect(() => installTestRuntime(android, android)).toThrow()
  expect(() => installTestRuntime(android, dir)).toThrow('ARM64')
  const valid = fixture()
  const path = join(valid.dir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...manifest, inputSha256: 'different' }))
  expect(() => installTestRuntime(android, valid.dir)).toThrow('manifest')
  expect(existsSync(dest)).toBe(false)
})

test('only the isolated local build opts into native executable packaging', () => {
  const config = app.expo as never
  const enabled = { ECHOFLOW_MOBILE_TEST_RUNTIME_DIR: join(tmpdir(), 'input') }
  expect(withTestRuntime(config, {}).android?.package).toBe(app.expo.android.package)
  expect(() => withTestRuntime(config, { ...enabled, EAS_BUILD: 'true' })).toThrow()
  const testConfig = withTestRuntime(config, enabled)
  expect(withTestRuntime(testConfig, enabled)).toEqual(testConfig)
  expect(testConfig.android?.package).toBe(app.expo.android.package + '.localtest')
  expect(testConfig.plugins).toContainEqual(['expo-build-properties', expect.objectContaining({
    android: expect.objectContaining({
      usesCleartextTraffic: true,
      buildArchs: ['arm64-v8a'],
      useLegacyPackaging: true,
      packagingOptions: { doNotStrip: ['**/libagentmates-sidecar.so'] },
    }),
  })])
})
