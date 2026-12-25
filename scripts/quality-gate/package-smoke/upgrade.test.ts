import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LEGACY_ENV_PREFIXES } from '../../../src/shared/brandCompatibility'
import { checkReady } from './upgrade'
import { sha256File, upgradePackages } from './previous'

const script = join(import.meta.dir, 'upgrade.ts')

test('all six upgrade targets bind unique original digests and the correct candidate architecture', async () => {
  const digests = new Set<string>()
  for (const arch of ['arm64', 'x64']) {
    for (const [platform, suffix] of [
      ['darwin', `mac-${arch}.zip`],
      ['linux', `linux-${arch === 'x64' ? 'x86_64' : arch}.AppImage`],
      ['win32', `win-${arch}.exe`],
    ]) {
      const pkg = upgradePackages(platform, arch)
      expect(pkg.previous.endsWith(`-0.7.7-${suffix}`)).toBe(true)
      expect(pkg.candidate).toBe(`EchoFlow-AgentMates-0.8.0-${suffix}`)
      expect(pkg.sha256).toMatch(/^[a-f0-9]{64}$/)
      digests.add(pkg.sha256)
    }
  }
  expect(digests.size).toBe(6)
  expect(() => upgradePackages('linux', 'ia32')).toThrow('architecture')
  expect(() => upgradePackages('freebsd', 'arm64')).toThrow('platform')
  const { createHash } = await import('node:crypto')
  const bytes = await Bun.file(script).arrayBuffer()
  expect(await sha256File(script)).toBe(createHash('sha256').update(new Uint8Array(bytes)).digest('hex'))
})

test('rejects non-CI execution before inspecting packages', () => {
  const result = Bun.spawnSync([process.execPath, 'run', script], { env: { CI: 'false' } })
  expect(result.exitCode).not.toBe(0)
  expect(result.stderr.toString()).toContain('requires CI')
})

test('requires a visible window, healthy sidecar and HTML from the recorded port', async () => {
  let status = 'starting'
  let page = 'starting'
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: req => new URL(req.url).pathname === '/health' ? Response.json({ status }) : new Response(page),
  })
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-probe-'))
  const log = join(dir, 'window')
  const state = join(dir, 'state')
  try {
    writeFileSync(state, JSON.stringify({ lastPort: server.port }))
    const show = (visible: boolean) => writeFileSync(log, JSON.stringify({ reason: 'after-final-show', visible, destroyed: false }))
    show(false)
    await expect(checkReady(log, state)).rejects.toThrow('visible')
    show(true)
    await expect(checkReady(log, state)).rejects.toThrow()
    status = 'ok'
    await expect(checkReady(log, state)).rejects.toThrow()
    page = '<html></html>'
    expect(await checkReady(log, state)).toBe(server.port)
  } finally {
    server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== 'linux')('CLI runs both generations in one isolated home and detects relaunch data loss', () => {
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-cli-'))
  const temp = join(dir, 'tmp')
  const previous = join(dir, 'previous.AppImage')
  const candidate = join(dir, 'candidate.AppImage')
  const run = () => Bun.spawnSync([process.execPath, 'run', script, previous, candidate, process.arch], {
    env: { CI: 'true', HOME: dir, TMPDIR: temp, DISPLAY: ':fixture', PATH: process.env.PATH, CLAUDE_CONFIG_DIR: dir },
    timeout: 15_000,
  })
  function fixture(file: string, loseSettings = false) {
    const old = file === previous
    const prefix = old ? LEGACY_ENV_PREFIXES[0] : 'ECHOFLOW_'
    writeFileSync(file, `#!/bin/sh
exec bun -e '
const fs = require("node:fs")
const env = process.env
const home = env.HOME
const log = env.${prefix}ELECTRON_WINDOW_SMOKE_LOG
if (env.CI || env.CLAUDE_CONFIG_DIR || !log || home !== process.cwd()) process.exit(2)
const shared = home + "/.claude"
const root = ${old ? 'shared' : 'env.XDG_DATA_HOME + "/echoflow-code"'}
fs.mkdirSync(root, { recursive: true })
const state = root + "/desktop-server-state.json"
if (fs.existsSync(state) || fs.existsSync(log)) process.exit(3)
const marker = home + "/launches"
const count = fs.existsSync(marker) ? Number(fs.readFileSync(marker)) : 0
if ((count === 0) !== ${old}) process.exit(4)
fs.writeFileSync(marker, String(count + 1))
if (count === 2 && ${loseSettings}) fs.writeFileSync(shared + "/settings.json", "{}")
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req =>
  req.url.endsWith("/health") ? Response.json({status:"ok"}) : new Response("<html>") })
fs.writeFileSync(state, JSON.stringify({ lastPort: server.port }))
fs.writeFileSync(log, JSON.stringify({ reason: "after-final-show", visible: true, destroyed: false }))
'
`)
  }
  try {
    mkdirSync(temp)
    fixture(previous)
    fixture(candidate)
    const result = run()
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    expect(result.stdout.toString()).toContain('0.8.0-relaunch')
    fixture(candidate, true)
    const failed = run()
    expect(failed.exitCode).not.toBe(0)
    expect(failed.stdout.toString()).toContain('0.8.0-relaunch')
    expect(readdirSync(temp)).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 35_000)
