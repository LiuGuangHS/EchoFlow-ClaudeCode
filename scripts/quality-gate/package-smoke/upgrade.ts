#!/usr/bin/env bun

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { LEGACY_ENV_PREFIXES, LEGACY_INTERNAL_DIRNAMES } from '../../../src/shared/brandCompatibility'
import { getDefaultEchoFlowConfigDir } from '../../../src/utils/echoFlowConfigRoot'
import { PRODUCT_IDENTITY } from '../../../src/utils/productIdentity.generated'
import { createOfflineTestEnvironment } from '../../pr/test-environment'
import { buildSandboxLaneEnv, fingerprintUserState } from '../sandbox'

export function installDmg(file: string, directory: string, version: string, run: (tool: string, args: string[]) => string) {
  const mount = join(directory, 'volume')
  mkdirSync(mount)
  const device = statSync(mount).dev
  const mounted = () => (statSync(mount, { throwIfNoEntry: false })?.dev ?? device) !== device
  const hdiutil = '/usr/bin/hdiutil'
  run(hdiutil, ['verify', file])
  let attached = false
  let app: string
  try {
    run(hdiutil, ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, file])
    attached = true
    const apps = readdirSync(mount, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name.endsWith('.app'))
    assert.equal(apps.length, 1, `Expected one application in ${basename(file)}`)
    app = join(directory, apps[0].name)
    run('/usr/bin/ditto', [join(mount, apps[0].name), app])
  } finally {
    // A timed-out attach can already have mounted the volume.
    if (attached || mounted()) {
      try {
        run(hdiutil, ['detach', mount])
      } catch (error) {
        if (!mounted()) throw error
        run(hdiutil, ['detach', '-force', mount])
      }
      assert(!mounted(), `DMG still mounted at ${mount}`)
    }
  }
  const contents = join(app, 'Contents')
  const plist = (key: string) => run('/usr/bin/plutil', ['-extract', key, 'raw', join(contents, 'Info.plist')])
  assert.equal(plist('CFBundleShortVersionString'), version, 'Unexpected DMG version')
  const executable = plist('CFBundleExecutable')
  assert(executable && basename(executable) === executable, 'Invalid bundle executable')
  const binary = join(contents, 'MacOS', executable)
  run('/usr/bin/lipo', [binary, '-verify_arch', process.arch === 'x64' ? 'x86_64' : 'arm64'])
  return [binary, '--use-mock-keychain']
}

function install(file: string, directory: string, env: NodeJS.ProcessEnv, version: string) {
  mkdirSync(directory)
  if (process.platform === 'linux') {
    const image = join(directory, 'desktop.AppImage')
    copyFileSync(file, image)
    chmodSync(image, 0o700)
    const command = [image, '--no-sandbox', '--password-store=basic']
    return env.DISPLAY ? command : ['xvfb-run', '-a', ...command]
  }

  return installDmg(file, directory, version, (tool, args) =>
    execFileSync(tool, args, { cwd: directory, env, encoding: 'utf8', timeout: 120_000 }).trim())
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

// Storage validation starts a separate group. Match only its leader and the private request path.
function validationGroups(root: string) {
  const requests = join(root, PRODUCT_IDENTITY.configDir, 'migrations')
  const rows = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,pgid=,command='], {
    encoding: 'utf8', timeout: 5000, maxBuffer: 8 * 1024 * 1024,
  })
  const groups = []
  for (const row of rows.split('\n')) {
    const match = row.match(/^\s*(\d+)\s+(\d+)\s+/)
    if (!match || match[1] !== match[2]) continue
    if (row.includes(` --echoflow-storage-validation-request=${requests}/`) && row.includes('/native-validation-')) {
      groups.push(Number(match[1]))
    }
  }
  return groups
}

export function hasLiveGroup(pid: number, listing: string) {
  for (const row of listing.trim().split('\n')) {
    const match = /^\s*(\d+)\s+(\S+)\s*$/.exec(row)
    assert(match, 'Incomplete process group evidence')
    if (Number(match[1]) === pid && !match[2].startsWith('Z')) return true
  }
  return false
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
  assert(Number.isSafeInteger(pid) && pid > 1, 'Invalid process group')
  try {
    process.kill(-pid, signal)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    // Darwin may return EPERM during teardown. Verify group membership
    // independently before considering the detached Electron process gone.
    if (process.platform === 'darwin' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      const listing = execFileSync('/bin/ps', ['-ax', '-o', 'pgid=,stat='], { encoding: 'utf8', timeout: 5000 })
      if (!hasLiveGroup(pid, listing)) return false
      if (signal === 0) return true
    }
    throw error
  }
}

export async function stopGroup(pid: number) {
  // Electron handles SIGINT as a clean quit and releases its profile locks.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGKILL'] as const) {
    if (!signalGroup(pid, signal)) return
    for (let i = 0; i < 50; i++) {
      await Bun.sleep(100)
      if (!signalGroup(pid, 0)) return
    }
  }
  throw new Error(`Process group ${pid} survived cleanup`)
}

function diagnostics(stage: string, root: string, log: string, home: string) {
  const internal = stage === '0.7.7' ? LEGACY_INTERNAL_DIRNAMES[0] : PRODUCT_IDENTITY.configDir
  const host = join(root, internal, 'diagnostics', 'electron-host.log')
  const tail = (file: string) => {
    try {
      return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-4).join('\n').slice(-1500).replaceAll(home, '[HOME]')
    } catch {
      return '(unavailable)'
    }
  }
  const markers = new Set([getDefaultEchoFlowConfigDir({ homeDir: home, env: {} })])
  if (process.platform === 'darwin') markers.add(join(home, 'Library', 'Application Support', PRODUCT_IDENTITY.storageName))
  for (const directory of markers) {
    try {
      const { owner, appId, schemaVersion } = JSON.parse(readFileSync(join(directory, 'app.json'), 'utf8'))
      console.error('[upgrade] Storage marker', basename(directory), JSON.stringify({ owner, appId, schemaVersion }))
    } catch {
      console.error('[upgrade] Missing or unreadable storage marker', basename(directory))
    }
  }
  console.error(`[upgrade] ${stage} window log: ${tail(log)}\nHost diagnostics: ${tail(host)}`)
}

function reportFixture(home: string) {
  const parent = process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : join(home, '.config')
  const profiles = new Set([getDefaultEchoFlowConfigDir({ homeDir: home, env: {} }), join(parent, PRODUCT_IDENTITY.storageName), join(parent, PRODUCT_IDENTITY.name)])
  for (const profile of profiles) {
    if (!statSync(profile, { throwIfNoEntry: false })) continue
    console.log('[fixture root]', basename(profile), readdirSync(profile).sort().join(', '))
    const partitions = join(profile, 'Partitions')
    if (!statSync(partitions, { throwIfNoEntry: false })) continue
    for (const name of readdirSync(partitions).filter(name => name.endsWith('-login'))) {
      const database = join(partitions, name, 'Local Storage', 'leveldb')
      if (!statSync(database, { throwIfNoEntry: false })) continue
      for (const file of readdirSync(database)) {
        const bytes = readFileSync(join(database, file))
        console.log('[fixture login]', name, file, bytes.length)
        if (!/^\d+\.log$/.test(file)) continue
        for (let offset = 0; offset + 19 <= bytes.length;) {
          const size = bytes.readUInt16LE(offset + 4)
          const payload = bytes.subarray(offset + 19, offset + 7 + size)
          console.log('[fixture batch]', size, bytes.readUInt32LE(offset + 15), payload.includes('VERSION'), payload.includes('META:'), payload.includes('METAACCESS:'), payload.includes('_https:'))
          offset += size + 7
        }
      }
    }
    for (const name of readdirSync(partitions).filter(name => name.endsWith('browser-app'))) {
      const dir = join(partitions, name)
      for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
        if (file.includes('Cache/')) continue
        const entry = statSync(join(dir, file))
        if (entry.isFile()) console.log('[fixture browser]', name, file, entry.size)
      }
    }
  }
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
  const closed = new Promise<void>(resolve => {
    child.once('close', () => resolve())
    child.once('error', error => { failure = error })
  })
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
  } catch (error) {
    diagnostics(stage, root, log, env.HOME)
    throw error
  } finally {
    if (child.pid) {
      try {
        await stopGroup(child.pid)
        await closed
      } finally {
        if (!previous) {
          for (const group of validationGroups(root)) await stopGroup(group)
        }
      }
    }
  }
}

async function main(args: string[], inventoryOnly = false) {
  assert(process.env.CI === 'true', 'Upgrade smoke requires CI')
  const [previous, candidate, arch] = args
  assert(args.length === 3 && (arch === 'arm64' || arch === 'x64') && arch === process.arch, 'Expected previousFile candidateFile nativeArch')
  assert(process.platform === 'darwin' || process.platform === 'linux', 'Expected macOS or Linux')
  const extension = process.platform === 'linux' ? '.AppImage' : '.dmg'
  assert(previous.endsWith(extension) && candidate.endsWith(extension), `Expected ${extension} files`)
  assert(realpathSync(previous) !== realpathSync(candidate), 'Expected distinct packages')

  const profiles = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  const protectedRoots = [join(homedir(), '.claude'), getDefaultEchoFlowConfigDir(),
    ...PRODUCT_IDENTITY.legacyDesktopNames.map(name => join(profiles, name))]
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
    const checkSettings = (stage: string) => assert.deepEqual(
      JSON.parse(readFileSync(settings, 'utf8')).upgradeUnknown, sentinel, `${stage} changed shared settings`)
    const old = install(resolve(previous), join(home, 'previous'), env, '0.7.7')
    await launch(old, '0.7.7', env, controller.signal)
    if (inventoryOnly) {
      const directory = join(home, 'Library', 'Application Support')
      for (const profile of readdirSync(directory)) {
        const partitions = join(directory, profile, 'Partitions')
        if (!statSync(partitions, { throwIfNoEntry: false })) continue
        for (const name of readdirSync(partitions).filter(name => name.endsWith('-login'))) {
          const partition = join(partitions, name)
          for (const entry of readdirSync(partition, { withFileTypes: true })) {
            const file = join(partition, entry.name)
            const size = entry.isFile() ? statSync(file).size : 'dir'
            console.log('[login inventory]', name, entry.name, size)
          }
        }
      }
      checkSettings('0.7.7')
      return
    }
    const legacy = join(shared, LEGACY_INTERNAL_DIRNAMES[0])
    for (const entry of statSync(legacy, { throwIfNoEntry: false }) ? readdirSync(legacy, { recursive: true, withFileTypes: true }) : []) {
      console.log('[legacy fixture]', entry.name, entry.isDirectory() ? 'directory' : statSync(join(entry.parentPath, entry.name)).size)
    }
    checkSettings('0.7.7')
    controller.signal.throwIfAborted()
    const next = install(resolve(candidate), join(home, 'candidate'), env, '0.8.0')
    for (const stage of ['0.8.0', '0.8.0-relaunch']) {
      reportFixture(home)
      await launch(next, stage, env, controller.signal)
      checkSettings(stage)
      controller.signal.throwIfAborted()
    }
  } finally {
    for (const signal of signals) process.off(signal, cancel)
    for (const stage of ['previous', 'candidate']) {
      const mount = join(home, stage, 'volume')
      const volume = statSync(mount, { throwIfNoEntry: false })
      assert(!volume || volume.dev === statSync(home).dev, `Cannot clean up a mounted DMG: ${mount}`)
    }
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    assert.deepEqual(snapshot(), before, 'Real user state changed')
  }
  console.log('[upgrade] Shared settings preserved across upgrade and relaunch')
}

if (import.meta.main) {
  if (process.env.GITHUB_REF === 'refs/heads/fix/diagnose-unix-080' && process.platform === 'darwin' && process.arch === 'x64') {
    for (let i = 0; i < 8; i++) await main(process.argv.slice(2), true)
  }
  await main(process.argv.slice(2))
}
