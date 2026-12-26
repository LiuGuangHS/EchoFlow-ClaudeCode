import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../scripts/pr/test-environment'

function run(args: string[]) {
  const home = mkdtempSync(join(tmpdir(), 'echoflow-local-runtime-'))
  try {
    const result = Bun.spawnSync([process.execPath, '--no-env-file', '--no-install', ...args], {
      cwd: resolve(import.meta.dir, '../..'),
      env: createSandboxedTestEnvironment(home),
      timeout: 10_000,
    })
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    return result.stdout.toString()
  } finally {
    removeTestSandbox(home, 'local runtime')
  }
}

test('Expo discovers the Android runtime in the local module source set', () => {
  const { modules } = JSON.parse(run([
    'node_modules/expo-modules-autolinking/bin/expo-modules-autolinking.js',
    'resolve', '--platform', 'android', '--json',
  ]))
  const local = modules.find((item: { packageName: string }) => item.packageName === 'echoflow-local-runtime')
  expect(local?.projects).toMatchObject([{
    sourceDir: join(import.meta.dir, 'android'),
    modules: [{ classifier: 'com.echoflow.code.localruntime.LocalRuntimeModule' }],
  }])
})

test('optional loading distinguishes missing native support from an Android build without a sidecar', () => {
  run(['-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let native = null
    mock.module('expo', () => ({
      requireOptionalNativeModule: name => name === 'EchoFlowLocalRuntime' ? native : null,
    }))
    const absent = await import('./modules/echoflow-local-runtime/index.ts?absent')
    assert.equal(absent.localRuntime, null)
    native = { available: false }
    const android = await import('./modules/echoflow-local-runtime/index.ts?android')
    assert.equal(android.localRuntime, native)
    assert.equal(android.localRuntime.available, false)
  `])
})
