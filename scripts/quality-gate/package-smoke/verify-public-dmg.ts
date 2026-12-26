import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { checkReady, installDmg, stopGroup } from './upgrade'
import { sha256File, upgradePackages } from './previous'
import { buildSandboxLaneEnv } from '../sandbox'
import { createOfflineTestEnvironment } from '../../pr/test-environment'
import { getDefaultEchoFlowConfigDir } from '../../../src/utils/echoFlowConfigRoot'
import { PRODUCT_IDENTITY } from '../../../src/utils/productIdentity.generated'
import { LEGACY_ENV_PREFIXES, LEGACY_INTERNAL_DIRNAMES } from '../../../src/shared/brandCompatibility'

assert.equal(process.platform, 'darwin')
assert.equal(process.arch, 'arm64')
assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RELEASE_TAG, 'v0.8.0')
const [previous, candidate] = process.argv.slice(2)
const previousDigest = upgradePackages('darwin', 'arm64').sha256
const publishedDigest = '4e6a5ea02364172679cbe82e9e953e6cb97ec8b167227175735d70dcc91f5a88'
assert.equal(await sha256File(previous), previousDigest)
assert.equal(await sha256File(candidate), publishedDigest)
console.log('Verified previous and published DMGs', previousDigest, publishedDigest)
const home = realpathSync(mkdtempSync(join(process.env.RUNNER_TEMP!, 'published-dmg-')))
const root = join(home, 'Library', 'Application Support', PRODUCT_IDENTITY.storageName)
const env = buildSandboxLaneEnv(home, { CFFIXED_USER_HOME: home, NO_PROXY: '127.0.0.1,localhost' }, createOfflineTestEnvironment({}))
delete env.CI
delete env.GITHUB_ACTIONS
delete env.CLAUDE_CONFIG_DIR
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
const providers = LEGACY_INTERNAL_DIRNAMES[0] + '/providers.json'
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
  const saved = json(stage === '0.7.7' ? providers : PRODUCT_IDENTITY.configDir + '/providers.json').providers.find((item: {id: string}) => item.id === id)
  for (const [key, value] of Object.entries(provider)) assert.deepEqual(saved[key], value)
  assert.equal(json('settings.json').upgradeUnknown.id, id)
  const stored = json('scheduled_tasks.json').tasks.find((item: {id: string}) => item.id === id)
  assert.equal(stored.enabled, false)
  assert.equal(stored.scheduleState, 'completed')
  assert.deepEqual(json('scheduled_tasks_log.json').runs, [history])
  console.log(stage, 'session, provider, agent, skill, memory, custom file, settings, disabled execution and completed history verified', baseline)
}

put('app.json', { owner: PRODUCT_IDENTITY.storageName, appId: 'com.echoflow.code.desktop', schemaVersion: 1 })

function install(file: string, version: string) {
  const directory = join(home, version)
  mkdirSync(directory)
  return installDmg(file, directory, version, (tool, args) =>
    execFileSync(tool, args, { cwd: directory, env, encoding: 'utf8', timeout: 120_000 }).trim())
}

async function launch([binary, ...args]: string[], stage: string) {
  const old = stage === '0.7.7'
  const log = join(home, stage + '.jsonl')
  const prefix = old ? LEGACY_ENV_PREFIXES[0] : 'ECHOFLOW_'
  const state = join(root, 'desktop-server-state.json')
  rmSync(state, { force: true })
  if (!old) assert.equal(getDefaultEchoFlowConfigDir({ homeDir: home, env }), root)
  const child = spawn(binary, [...args, '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE localhost,EXCLUDE 127.0.0.1'], {
    cwd: home, detached: true, stdio: 'ignore',
    env: { ...env, [prefix + 'ELECTRON_WINDOW_SMOKE_LOG']: log, ...(old ? { CLAUDE_CONFIG_DIR: root } : {}) },
  })
  assert(child.pid)
  const until = Date.now() + 100000
  try {
    for (;;) {
      try {
        const port = await checkReady(log, state)
        console.log(stage, 'visible window, local service, HTML', port)
        break
      } catch (error) {
        if (Date.now() > until || child.exitCode !== null || child.signalCode !== null) {
          console.error(readFileSync(log, 'utf8').slice(-800).replaceAll(home, '[fixture]'))
          throw error
        }
        await Bun.sleep(300)
      }
    }
    if (!old) assert.equal(json('app.json').appId, PRODUCT_IDENTITY.appId)
    verify(stage)
  } finally {
    await stopGroup(child.pid)
  }
  verify(stage)
}

const oldApp = install(previous, '0.7.7')
await launch(oldApp, '0.7.7')
const newApp = install(candidate, '0.8.0')
await launch(newApp, '0.8.0')
await launch(newApp, '0.8.0-relaunch')
rmSync(home, { recursive: true, force: true })
