#!/usr/bin/env bun

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { LEGACY_ENV_PREFIXES } from '../../../src/shared/brandCompatibility'
import { getDefaultEchoFlowConfigDir } from '../../../src/utils/echoFlowConfigRoot'
import { createOfflineTestEnvironment } from '../../pr/test-environment'
import { buildSandboxLaneEnv, fingerprintUserState } from '../sandbox'

function install(file: string, directory: string, env: NodeJS.ProcessEnv) {
  mkdirSync(directory)
  if (process.platform === 'linux') {
    const image = join(directory, 'desktop.AppImage')
    copyFileSync(file, image)
    chmodSync(image, 0o700)
    const command = [image, '--no-sandbox', '--password-store=basic']
    return env.DISPLAY ? command : ['xvfb-run', '-a', ...command]
  }

  const run = (tool: string, args: string[]) =>
    execFileSync(tool, args, { cwd: directory, env, encoding: 'utf8', timeout: 120_000 }).trim()
  run('/usr/bin/ditto', ['-x', '-k', file, directory])
  const apps = readdirSync(directory).filter(name => name.endsWith('.app'))
  assert.equal(apps.length, 1, 'Expected one macOS application')
  const contents = join(directory, apps[0], 'Contents')
  const executable = run('/usr/bin/plutil', ['-extract', 'CFBundleExecutable', 'raw', join(contents, 'Info.plist')])
  return [join(contents, 'MacOS', executable), '--use-mock-keychain']
}

export async function checkReady(log: string, state: string) {
  const snapshots = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert(snapshots.some(s => s.reason === 'after-final-show' && s.visible === true && s.destroyed === false),
    'Waiting for visible Electron window')
  const { lastPort } = JSON.parse(readFileSync(state, 'utf8'))
  assert(Number.isInteger(lastPort) && lastPort > 0 && lastPort <= 65535, 'Invalid server port')
  const request = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${lastPort}${path}`, {
      redirect: 'error', signal: AbortSignal.timeout(2000),
    })
    assert.equal(response.status, 200, `${path} returned HTTP ${response.status}`)
    return response.text()
  }
  assert.equal(JSON.parse(await request('/health')).status, 'ok')
  assert.match(await request('/'), /<html\b/i)
  return lastPort
}

// Each detached launch owns a separate Unix process group, including its sidecar.
function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
  try {
    process.kill(-pid, signal)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

async function stopGroup(pid: number) {
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    if (!signalGroup(pid, signal)) return
    for (let i = 0; i < 50; i++) {
      await Bun.sleep(100)
      if (!signalGroup(pid, 0)) return
    }
  }
  throw new Error(`Process group ${pid} survived cleanup`)
}

async function launch(command: string[], stage: string, env: Record<string, string>, signal: AbortSignal) {
  signal.throwIfAborted()
  const previous = stage === '0.7.7'
  const root = previous ? join(env.HOME, '.claude') : getDefaultEchoFlowConfigDir({ homeDir: env.HOME, env })
  const state = join(root, 'desktop-server-state.json')
  const log = join(env.HOME, `${stage}.jsonl`)
  const prefix = previous ? LEGACY_ENV_PREFIXES[0] : 'ECHOFLOW_'
  rmSync(state, { force: true })
  const [executable, ...args] = command
  const child = spawn(executable, args, {
    cwd: env.HOME, detached: true, stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...env, [`${prefix}ELECTRON_WINDOW_SMOKE_LOG`]: log },
  })
  let failure: Error | undefined
  child.on('error', error => { failure = error })
  const deadline = Date.now() + 90_000
  try {
    while (true) {
      signal.throwIfAborted()
      if (failure) throw failure
      assert(child.exitCode === null && child.signalCode === null, `${stage} exited early: ${child.exitCode ?? child.signalCode}`)
      try {
        const port = await checkReady(log, state)
        if (child.exitCode !== null || child.signalCode !== null) continue
        console.log(`[upgrade] ${stage} window, /health and HTML passed on port ${port}`)
        return
      } catch (error) {
        if (Date.now() >= deadline) throw new Error(`${stage} readiness timed out`, { cause: error })
        await Bun.sleep(250)
      }
    }
  } finally {
    if (child.pid) await stopGroup(child.pid)
  }
}

async function main(args: string[]) {
  assert(process.env.CI === 'true', 'Upgrade smoke requires CI')
  const [previous, candidate, arch] = args
  assert(args.length === 3 && (arch === 'arm64' || arch === 'x64') && arch === process.arch, 'Expected previousFile candidateFile nativeArch')
  assert(process.platform === 'darwin' || process.platform === 'linux', 'Expected macOS or Linux')
  const extension = process.platform === 'linux' ? '.AppImage' : '.zip'
  assert(previous.endsWith(extension) && candidate.endsWith(extension), `Expected ${extension} files`)
  assert(realpathSync(previous) !== realpathSync(candidate), 'Expected distinct packages')

  const protectedRoots = [join(homedir(), '.claude'), getDefaultEchoFlowConfigDir()]
  const snapshot = () => protectedRoots.map(root => fingerprintUserState(root))
  const before = snapshot()
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-upgrade-')))
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const signal of signals) process.on(signal, cancel)
  try {
    const env = buildSandboxLaneEnv(home, { CFFIXED_USER_HOME: home, NO_PROXY: '127.0.0.1,localhost' }, createOfflineTestEnvironment({}))
    delete env.CLAUDE_CONFIG_DIR
    delete env.CI
    delete env.GITHUB_ACTIONS
    if (process.platform === 'linux' && process.env.DISPLAY) {
      env.DISPLAY = process.env.DISPLAY
      if (process.env.XAUTHORITY) env.XAUTHORITY = process.env.XAUTHORITY
    }

    const shared = join(home, '.claude')
    mkdirSync(shared)
    const settings = join(shared, 'settings.json')
    const sentinel = { id: crypto.randomUUID(), values: [true, 42] }
    writeFileSync(settings, JSON.stringify({ upgradeUnknown: sentinel }), { flag: 'wx', mode: 0o600 })
    const checkSettings = () => assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')).upgradeUnknown, sentinel)
    const old = install(resolve(previous), join(home, 'previous'), env)
    await launch(old, '0.7.7', env, controller.signal)
    checkSettings()
    controller.signal.throwIfAborted()
    const next = install(resolve(candidate), join(home, 'candidate'), env)
    for (const stage of ['0.8.0', '0.8.0-relaunch']) {
      await launch(next, stage, env, controller.signal)
      checkSettings()
      controller.signal.throwIfAborted()
    }
  } finally {
    for (const signal of signals) process.off(signal, cancel)
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    assert.deepEqual(snapshot(), before, 'Real user state changed')
  }
  console.log('[upgrade] Shared settings preserved across upgrade and relaunch')
}

if (import.meta.main) await main(process.argv.slice(2))
