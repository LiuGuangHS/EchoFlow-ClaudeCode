import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { checkReady } from './upgrade'
import { sha256File, upgradePackages } from './previous'
import { buildSandboxLaneEnv } from '../sandbox'
import { createOfflineTestEnvironment } from '../../pr/test-environment'
import { getDefaultEchoFlowConfigDir } from '../../../src/utils/echoFlowConfigRoot'
import { PRODUCT_IDENTITY } from '../../../src/utils/productIdentity.generated'
import { LEGACY_ENV_PREFIXES } from '../../../src/shared/brandCompatibility'

assert.equal(process.platform, 'linux')
assert.equal(process.arch, 'x64')
assert.equal(process.env.CI, 'true')
assert.equal(process.env.RELEASE_TAG, 'v0.8.0')
assert(process.getuid!() !== 0 && process.env.HOME && /^\/tmp\/upgrade\.[A-Za-z0-9]+\/home$/.test(process.env.HOME))
const [previous, expected] = process.argv.slice(2)
assert.match(expected, /^[a-f0-9]{64}$/)
assert.equal(await sha256File(previous), upgradePackages('linux', 'x64').sha256)
const home = mkdtempSync(join(process.env.HOME, 'post-release-'))
const feed = PRODUCT_IDENTITY.docsUrl + '/update/'
const oldLog = join(home, 'previous.jsonl')
const nextLog = join(home, 'current.jsonl')
const env = buildSandboxLaneEnv(home, {
  DISPLAY: process.env.DISPLAY!, XAUTHORITY: process.env.XAUTHORITY!, NO_PROXY: 'localhost,127.0.0.1',
  ECHOFLOW_UPDATE_FEED_URL: feed,
  [`${LEGACY_ENV_PREFIXES[0]}ELECTRON_WINDOW_SMOKE_LOG`]: oldLog,
  ECHOFLOW_ELECTRON_WINDOW_SMOKE_LOG: nextLog,
}, createOfflineTestEnvironment({}))
delete env.CI
delete env.GITHUB_ACTIONS
assert.equal(env.ECHOFLOW_UPDATE_FEED_URL, feed)
const root = getDefaultEchoFlowConfigDir({ env, homeDir: home })
assert(root.startsWith(home + '/'))
env.CLAUDE_CONFIG_DIR = root
const project = join(home, 'project')
mkdirSync(project)
const session = randomUUID()
const id = randomUUID()
const projectData = 'projects/' + project.replace(/[^a-zA-Z0-9]/g, '-')
const transcript = projectData + '/' + session + '.jsonl'
const provider = { id, name: 'Upgrade fixture', presetId: 'custom', apiKey: 'fixture-only', baseUrl: 'http://127.0.0.1:1',
  models: { main: 'fixture', haiku: 'fixture', sonnet: 'fixture', opus: 'fixture' } }
const task = { id, name: 'Fixture', cron: '0 0 1 1 *', prompt: 'offline', enabled: false, createdAt: 1767225600000,
  revision: 1, scheduleState: 'completed', completedAt: '2026-01-01T00:00:02Z' }
const history = { id: randomUUID(), taskId: id, sessionId: session, taskName: 'Fixture', prompt: 'offline',
  startedAt: '2026-01-01T00:00:01Z', completedAt: task.completedAt, status: 'completed', output: id, exitCode: 0 }
const json = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8'))
const digest = (name: string) => createHash('sha256').update(readFileSync(join(root, name))).digest('hex')
function put(name: string, value: unknown) {
  const file = join(root, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600, flag: 'wx' })
}
const providers = 'echoflow-code/providers.json'
put(providers, { schemaVersion: 5, activeId: null, providers: [provider], providerOrder: [id], fixture: id })
put('settings.json', { upgradeUnknown: { id } })
put('scheduled_tasks.json', { schemaVersion: 1, tasks: [task] })
put('scheduled_tasks_log.json', { runs: [history] })
put(transcript, JSON.stringify({ type: 'user', sessionId: session, uuid: randomUUID(), parentUuid: null,
  timestamp: history.startedAt, cwd: project, version: '0.7.7', isSidechain: false, userType: 'external',
  message: { role: 'user', content: id } }) + '\n')
put('agents/fixture.md', '---\nname: fixture\ndescription: Offline agent\n---\n' + id)
put('skills/fixture/SKILL.md', '---\nname: fixture\ndescription: Offline skill\n---\n' + id)
put(projectData + '/memory/MEMORY.md', '# Fixture\n' + id)
put('custom/fixture.txt', id)
const preserved = [transcript, 'agents/fixture.md', 'skills/fixture/SKILL.md', projectData + '/memory/MEMORY.md', 'custom/fixture.txt']
const baseline = preserved.map(digest)
function verify(stage: string) {
  assert.deepEqual(preserved.map(digest), baseline)
  const saved = json(providers).providers.find((item: {id: string}) => item.id === id)
  for (const [key, value] of Object.entries(provider)) assert.deepEqual(saved[key], value)
  assert.equal(json('settings.json').upgradeUnknown.id, id)
  const stored = json('scheduled_tasks.json').tasks.find((item: {id: string}) => item.id === id)
  assert.equal(stored.enabled, false)
  assert.equal(stored.scheduleState, 'completed')
  assert.deepEqual(json('scheduled_tasks_log.json').runs, [history])
  console.log(stage, 'session, provider, agent, skill, memory, custom file, settings, disabled execution and completed history verified', baseline)
}
async function waitFor<T>(label: string, probe: () => Promise<T>, ms = 180000) {
  const until = Date.now() + ms
  for (;;) {
    try { return await probe() } catch (error) {
      if (label.startsWith('0.8.0') && error instanceof Error && error.message.includes('Waiting for visible Electron window')) {
        const records = readFileSync(nextLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
        const blocked = records.find(row => row.missingWindow && row.reason.startsWith('storage-bootstrap:'))
        if (blocked) throw new Error(blocked.reason.replaceAll(home, '[fixture]'))
      }
      if (Date.now() > until) throw new Error('Timed out: ' + label, { cause: error })
      await Bun.sleep(500)
    }
  }
}
const image = join(home, 'desktop.AppImage')
copyFileSync(previous, image)
chmodSync(image, 0o700)
const child = spawn(image, ['--password-store=basic', '--remote-debugging-port=0'], {
  cwd: home, env, detached: true, stdio: 'ignore',
})
const state = join(root, 'desktop-server-state.json')
const initial = await waitFor('0.7.7 visible window and health', () => checkReady(oldLog, state))
const chromiumDir = join(env.XDG_CONFIG_HOME!, PRODUCT_IDENTITY.storageName)
const port = Number(readFileSync(join(chromiumDir, 'DevToolsActivePort'), 'utf8').split('\n')[0])
assert(Number.isInteger(port) && port > 0 && port <= 65535)
const socket = await waitFor('local app renderer', async () => {
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
  const page = pages.find((p: {type: string; url: string}) => p.type === 'page' && p.url.startsWith('file:') && p.url.includes('index.html'))
  assert(page?.webSocketDebuggerUrl.startsWith('ws://127.0.0.1:' + port + '/devtools/page/'))
  return new WebSocket(page.webSocketDebuggerUrl)
})
await new Promise<void>((resolve, reject) => {
  socket.onopen = () => resolve()
  socket.onerror = () => reject(new Error('Renderer connection failed'))
})
let sequence = 0
async function evaluate(expression: string) {
  const id = ++sequence
  return new Promise<unknown>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Renderer operation timed out')), 360000)
    socket.onmessage = event => {
      const reply = JSON.parse(String(event.data))
      if (reply.id !== id) return
      clearTimeout(timeout)
      if (reply.error || reply.result.exceptionDetails) reject(new Error('Update step ' + id + ' failed: ' + (reply.result?.exceptionDetails?.exception?.description ?? reply.error?.message)))
      else resolve(reply.result.result.value)
    }
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
  })
}
assert.equal(await evaluate('window.desktopHost.app.getVersion()'), '0.7.7')
verify('0.7.7')
const fixtureProcesses = () => execFileSync('/bin/ps', ['-u', String(process.getuid!()), '-o', 'pid,ppid,comm'], { encoding: 'utf8' })
console.log('Previous desktop PID', child.pid, fixtureProcesses())
console.log('Old app ready', initial, feed)
assert.equal(await evaluate('(async () => { window.testUpdate = await window.desktopHost.updates.check(); return window.testUpdate?.version })()'), '0.8.0')
await evaluate('window.testUpdate.download()')
await evaluate('window.desktopHost.updates.prepareInstall()')
await evaluate('window.testUpdate.install()')
console.log('App update downloaded and staged for relaunch')
socket.send(JSON.stringify({ id: ++sequence, method: 'Runtime.evaluate', params: { expression: 'window.desktopHost.updates.relaunch()' } }))
await waitFor('AppImage replacement', async () => {
  assert.notEqual(child.exitCode ?? child.signalCode, null)
  assert.equal(await sha256File(image), expected)
})
console.log('Installed AppImage SHA-256 verified', expected)
const updated = await waitFor('0.8.0 visible window and health', () => checkReady(nextLog, state)).catch(error => {
  console.error('Fixture processes at failure', fixtureProcesses())
  const snapshots = readFileSync(nextLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  for (const snapshot of snapshots) {
    console.error('Window state', String(snapshot.reason).replaceAll(home, '[fixture]').slice(0, 500), snapshot.visible)
  }
  throw error
})
assert.equal(json('app.json').appId, PRODUCT_IDENTITY.appId)
verify('0.8.0')
console.log('AppImage updated via the 0.7.7 updater, verified new window, HTML and server', updated, expected)
socket.close()
