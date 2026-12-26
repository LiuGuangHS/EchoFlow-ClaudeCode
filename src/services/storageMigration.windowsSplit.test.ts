import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs/promises'
import * as os from 'node:os'
import { join } from 'node:path'
import { original, seedWindowsSplitProfile, session, transcript } from '../../scripts/quality-gate/package-smoke/windowsSplit'
import { upgradePersistentStorageValue } from '../server/services/persistentStorageMigrations'
import { buildEchoFlowOwnershipMarker, resolveStorageBinding } from '../utils/echoFlowConfigRoot'
import { PRODUCT_IDENTITY } from '../utils/productIdentity.generated'
import { acquireStorageWriter, migrateStartupStorage, prepareStorageMigration, type StorageMigrationHooks } from './storageMigration'
import { validateStorageSQLite } from './storageMigrationValidation'
import { discoverHeadlessStorageSources } from './storageStartup'

let home: string
let restoreHome: { mockRestore(): void }
const previousLocal = process.env.LOCALAPPDATA
const hooks: StorageMigrationHooks = {
  platform: 'win32',
  assertQuiescent: async () => { throw new Error('full Windows move unavailable') },
  permissions: { preflight: async () => {}, preserve: async () => {}, restrictStaging: async () => {} },
  validateSQLite: validateStorageSQLite, upgradeJson: upgradePersistentStorageValue,
}

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(join(os.tmpdir(), 'win-split-')))
  restoreHome = spyOn(os, 'homedir').mockReturnValue(home)
  process.env.LOCALAPPDATA = join(home, 'Local')
})

afterEach(async () => {
  restoreHome.mockRestore()
  if (previousLocal === undefined) delete process.env.LOCALAPPDATA
  else process.env.LOCALAPPDATA = previousLocal
  await fs.rm(home, { recursive: true, force: true })
})

async function fixture(historical = true) {
  const root = join(process.env.LOCALAPPDATA!, PRODUCT_IDENTITY.storageName)
  const binding = resolveStorageBinding({ roots: [root], env: {} })
  const local = binding.internalDir
  await fs.mkdir(local, { recursive: true })
  await fs.writeFile(join(root, 'app.json'), JSON.stringify(buildEchoFlowOwnershipMarker()))
  const { old, sibling, shared } = await seedWindowsSplitProfile(home, local, historical)
  const sources = await discoverHeadlessStorageSources(binding)
  return { root, local, old, sibling, shared, binding, sources }
}

test('recognizes the nested product index using a private WAL snapshot', async () => {
  const f = await fixture(false)
  const wal = join(f.sibling, 'db', 'index-v1.sqlite-wal')
  const before = await fs.readFile(wal)
  expect((await prepareStorageMigration(f)).files).toBeGreaterThan(6)
  expect(await fs.readFile(wal)).toEqual(before)
})

test('Windows imports indexed sessions once, keeps the selected provider and preserves the original namespaces', async () => {
  const f = await fixture()
  const run = () => migrateStartupStorage({ ...f, hooks })
  const writer = await acquireStorageWriter(f.binding)
  await expect(run()).rejects.toThrow('Active storage writer')
  await writer.release()
  const wal = join(f.sibling, 'db', 'index-v1.sqlite-wal')
  const before = await fs.readFile(wal)
  const result = await run()
  expect(result.state).toBe('ready')
  const providers = JSON.parse(await fs.readFile(join(f.local, 'providers.json'), 'utf8'))
  expect(providers.activeId).toBe('active')
  const runs = new Database(join(f.local, 'db', 'scheduled-runs-v1.sqlite'), { readonly: true })
  try { expect(runs.query('SELECT status FROM scheduled_runs').get()).toEqual({ status: 'completed' }) } finally { runs.close() }
  expect(providers.providers.map((p: { id: string }) => p.id)).toEqual(['active', 'older'])
  expect(providers.providers[1].extension).toBe(42)
  expect(await fs.readFile(join(f.local, 'settings.json'), 'utf8')).toBe('{"env":{"choice":"local"}}')
  expect(await fs.readFile(join(f.shared, 'settings.json'), 'utf8')).toBe('{"foreign":true}')
  expect(await fs.readFile(join(f.root, transcript), 'utf8')).toBe(original)
  expect(await fs.readFile(join(f.shared, transcript), 'utf8')).toBe(original)
  expect(await fs.readFile(join(f.root, 'projects', 'example', session, 'subagents', 'agent-1.jsonl'), 'utf8')).toBe('child')
  expect(await fs.exists(join(f.root, 'projects', 'example', 'unrelated.jsonl'))).toBe(false)
  expect(await fs.readFile(wal)).toEqual(before)
  expect(await fs.exists(join(f.shared, 'app.json'))).toBe(false)
  expect(await fs.exists(join(f.root, 'window-state.json'))).toBe(true)
  await fs.unlink(join(f.root, transcript))
  await fs.writeFile(join(f.local, 'providers.json'), '{"activeId":null,"providers":[]}')
  const host = await acquireStorageWriter(f.binding)
  try { expect((await run()).state).toBe('ready') } finally { await host.release() }
  expect(await fs.exists(join(f.root, transcript))).toBe(false)
  expect(JSON.parse(await fs.readFile(join(f.local, 'providers.json'), 'utf8')).providers).toEqual([])
  await fs.appendFile(join(f.old, 'settings.json'), ' ')
  await expect(run()).rejects.toThrow(/changed/)
})

test.each(['provider', 'transcript', 'future', 'link', 'other root', 'extra source'])('Windows split snapshot refuses %s conflicts', async conflict => {
  const f = await fixture(conflict !== 'other root' && conflict !== 'extra source')
  if (conflict === 'provider') {
    const file = join(f.old, 'providers.json')
    const provider = JSON.parse(await fs.readFile(file, 'utf8'))
    provider.providers[0].id = 'active'
    await fs.writeFile(file, JSON.stringify(provider))
  }
  if (conflict === 'transcript') {
    await fs.mkdir(join(f.root, 'projects', 'example'), { recursive: true })
    await fs.writeFile(join(f.root, transcript), 'different')
  }
  if (conflict === 'future') await fs.writeFile(join(f.old, 'settings.json'), '{"schemaVersion":999}')
  if (conflict === 'link') {
    await fs.rename(join(f.sibling, 'db'), join(home, 'renamed'))
    await fs.symlink(join(home, 'renamed'), join(f.sibling, 'db'), 'junction')
  }
  if (conflict === 'other root') process.env.LOCALAPPDATA = join(home, 'other')
  if (conflict === 'extra source') {
    const directory = join(home, 'extra')
    await fs.mkdir(directory)
    await fs.writeFile(join(directory, 'app.json'), JSON.stringify(buildEchoFlowOwnershipMarker()))
    f.sources.push({ directory, markerRoot: directory })
  }
  const originalProvider = await fs.readFile(join(f.local, 'providers.json'))
  const run = () => migrateStartupStorage({ ...f, hooks })
  if (conflict === 'other root' || conflict === 'extra source') expect((await run()).issues).toContain('full Windows move unavailable')
  else await expect(run()).rejects.toThrow(/conflict|schema|link/i)
  expect(await fs.readFile(join(f.local, 'providers.json'))).toEqual(originalProvider)
  expect(await fs.readFile(join(f.shared, transcript), 'utf8')).toBe(original)
  if (conflict === 'transcript') expect(await fs.readFile(join(f.root, transcript), 'utf8')).toBe('different')
})

test('Windows resumes a stopped snapshot without granting a writer or replaying an accepted import', async () => {
  const f = await fixture()
  const permissions = { ...hooks.permissions!, preserve: async () => { throw new Error('copy interrupted') } }
  await expect(migrateStartupStorage({ ...f, hooks: { ...hooks, permissions } })).rejects.toThrow('copy interrupted')
  await expect(acquireStorageWriter(f.binding)).rejects.toThrow('pending')
  expect(await fs.exists(join(f.root, transcript))).toBe(false)
  expect((await migrateStartupStorage({ ...f, hooks })).state).toBe('ready')
  expect(await fs.readFile(join(f.root, transcript), 'utf8')).toBe(original)
})

test('Windows rejects a similar historical database with extra columns and retains all originals', async () => {
  const f = await fixture()
  const database = new Database(join(f.old, 'db', 'index-v1.sqlite'))
  try { database.exec('ALTER TABLE sessions ADD COLUMN unknown_extension TEXT') } finally { database.close() }
  await expect(migrateStartupStorage({ ...f, hooks })).rejects.toThrow(/database schema/)
  expect(await fs.exists(join(f.root, transcript))).toBe(false)
  expect(await fs.readFile(join(f.shared, transcript), 'utf8')).toBe(original)
})

test('Windows does not combine a scheduled history database with an unrelated target WAL', async () => {
  const f = await fixture()
  await fs.mkdir(join(f.local, 'db'))
  const wal = join(f.local, 'db', 'scheduled-runs-v1.sqlite-wal')
  await fs.writeFile(wal, 'target')
  await expect(migrateStartupStorage({ ...f, hooks })).rejects.toThrow(/task history sidecar/)
  expect(await fs.readFile(wal, 'utf8')).toBe('target')
  expect(await fs.exists(join(f.root, transcript))).toBe(false)
})
