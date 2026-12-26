import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs/promises'
import * as os from 'node:os'
import { join } from 'node:path'
import { migrateLocalIndexDatabase } from '../server/services/localIndex/migrations'
import { migrateScheduledRunIndexDatabase } from '../server/services/localIndex/scheduledRunMigrations'
import { migrateSearchContentDatabase } from '../server/services/localIndex/searchContentMigrations'
import { LEGACY_INTERNAL_DIRNAMES, LEGACY_SESSION_PARTITIONS } from '../shared/brandCompatibility'
import { PRODUCT_IDENTITY } from '../utils/productIdentity.generated'
import { buildEchoFlowOwnershipMarker, resolveStorageBinding } from '../utils/echoFlowConfigRoot'
import { completeStorageMigration, executeStorageMigration, prepareStorageMigration } from './storageMigration'
import { validateStorageSQLite } from './storageMigrationValidation'
import { discoverHeadlessStorageSources } from './storageStartup'

let home: string
let restoreHome: { mockRestore(): void }
const hooks = { platform: 'linux' as const, assertQuiescent: async () => {}, validateSQLite: validateStorageSQLite }
const settings = '{"foreign":{"unknown":true}}\n'

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(join(os.tmpdir(), 'published-storage-')))
  restoreHome = spyOn(os, 'homedir').mockReturnValue(home)
})

afterEach(async () => {
  restoreHome.mockRestore()
  await fs.rm(home, { recursive: true, force: true })
})

async function fixture(parent = '.claude', name: string = LEGACY_INTERNAL_DIRNAMES[0]) {
  const shared = join(home, parent)
  const directory = join(shared, name)
  const db = join(directory, 'db')
  await fs.mkdir(db, { recursive: true })
  await fs.mkdir(join(directory, 'diagnostics'))
  await fs.writeFile(join(directory, 'diagnostics', 'electron-host.log'), '[local-index] opened\n')
  await fs.writeFile(join(shared, 'settings.json'), settings)
  const index = join(db, 'index-v1.sqlite')
  const search = join(db, 'search-index-v1.sqlite')
  const local = new Database(index)
  try {
    // The published 0.7.7 database ends at migration 8.
    migrateLocalIndexDatabase({
      prepare: sql => local.prepare(sql),
      transaction: operation => local.transaction(operation),
      exec(sql) {
        if (local.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version < 8) local.exec(sql)
      },
    })
    local.exec("INSERT INTO schema_meta VALUES ('unknown-key', 'preserved')")
  } finally { local.close() }
  const content = new Database(search)
  try { migrateSearchContentDatabase(content) } finally { content.close() }
  const binding = resolveStorageBinding({ env: {}, roots: [join(home, 'current')] })
  const sources = [{ directory, markerRoot: shared, destination: 'echoflow-code', ownership: 'legacy-internal' as const }]
  return { shared, directory, index, search, binding, sources, hooks }
}

test.each(['absent', 'present'])('0.7.7 nested indexes prove the published subtree with device store %s', async savedDevices => {
  const f = await fixture()
  const sources = await discoverHeadlessStorageSources(f.binding)
  expect(sources).toEqual(f.sources)
  const files = ['db/index-v1.sqlite', 'db/search-index-v1.sqlite', 'diagnostics/electron-host.log']
  if (savedDevices === 'present') {
    files.push('public-access-devices.json')
    await fs.writeFile(join(f.directory, 'public-access-devices.json'), '{"version":1,"devices":[],"extra":true}')
  }
  const originals = await Promise.all(files.map(file => fs.readFile(join(f.directory, file))))
  expect((await prepareStorageMigration({ binding: f.binding, sources })).files).toBe(files.length)
  expect(await fs.exists(f.binding.root)).toBe(false)
  const result = await executeStorageMigration({ binding: f.binding, sources, hooks })
  expect(result.state, result.issues.join('\n')).toBe('validation-required')
  expect((await completeStorageMigration(f.binding, result.id!, hooks)).state).toBe('ready')
  for (const [i, file] of files.entries()) {
    expect(await fs.readFile(join(f.binding.internalDir, file))).toEqual(originals[i])
  }
  expect(await fs.readdir(f.shared)).toEqual(['settings.json'])
  expect(await fs.readFile(join(f.shared, 'settings.json'), 'utf8')).toBe(settings)
})

async function checkpointedPair(file: string) {
  const db = new Database(file)
  let wal: Buffer
  let shm: Buffer
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_checkpoint(TRUNCATE)')
    wal = await fs.readFile(file + '-wal')
    shm = await fs.readFile(file + '-shm')
  } finally { db.close() }
  expect(wal.length).toBe(0)
  expect(shm.length).toBe(32768)
  await fs.writeFile(file + '-wal', wal)
  await fs.writeFile(file + '-shm', shm)
}

test('macOS 0.7.7 checkpointed sidecars survive ownership preview, migration and cleanup', async () => {
  const f = await fixture()
  await checkpointedPair(f.index)
  await checkpointedPair(f.search)
  const names = await fs.readdir(join(f.directory, 'db'))
  const originals = await Promise.all(names.map(name => fs.readFile(join(f.directory, 'db', name))))
  expect((await prepareStorageMigration(f)).files).toBe(7)
  const result = await executeStorageMigration(f)
  expect(result.state, result.issues.join('\n')).toBe('validation-required')
  expect((await completeStorageMigration(f.binding, result.id!, hooks)).state).toBe('ready')
  for (const [i, name] of names.entries()) {
    expect(await fs.readFile(join(f.binding.internalDir, 'db', name))).toEqual(originals[i])
  }
  expect(await fs.readdir(f.shared)).toEqual(['settings.json'])
})

test.each(['checkpointed', 'foreign table', 'future version', 'unknown export'])('macOS 0.7.7 scheduled history and diagnostics with %s', async kind => {
  const f = await fixture()
  const scheduled = join(f.directory, 'db', 'scheduled-runs-v1.sqlite')
  const db = new Database(scheduled)
  try {
    migrateScheduledRunIndexDatabase(db)
    db.exec(`INSERT INTO scheduled_runs (run_id, task_id, started_at, started_at_ms, status, has_output, has_error, source_ordinal, revision)
      VALUES ('run-77', 'task-77', '2026-01-01T00:00:00Z', 1767225600000, 'completed', 1, 0, 0, 1)`)
    if (kind === 'foreign table') db.exec('CREATE TABLE unrelated (value TEXT)')
    if (kind === 'future version') db.exec('PRAGMA user_version = 3')
  } finally { db.close() }
  const diagnostics = join(f.directory, 'diagnostics')
  await fs.mkdir(join(diagnostics, 'exports'))
  await fs.writeFile(join(diagnostics, 'runtime-errors.log'), 'fixture error\n')
  await fs.writeFile(join(diagnostics, 'diagnostics.jsonl'), '{"fixture":true}\n')
  if (kind === 'unknown export') await fs.writeFile(join(diagnostics, 'exports', 'other'), 'foreign')
  for (const file of [f.index, f.search, scheduled]) await checkpointedPair(file)
  const original = await fs.readFile(scheduled)
  if (kind !== 'checkpointed') {
    await expect(prepareStorageMigration(f)).rejects.toThrow('Unproven legacy product')
    expect(await fs.readFile(scheduled)).toEqual(original)
    expect(await fs.exists(f.binding.root)).toBe(false)
    return
  }
  expect((await prepareStorageMigration(f)).files).toBe(12)
  const result = await executeStorageMigration(f)
  expect(result.state, result.issues.join('\n')).toBe('validation-required')
  expect((await completeStorageMigration(f.binding, result.id!, hooks)).state).toBe('ready')
  const target = join(f.binding.internalDir, 'db', 'scheduled-runs-v1.sqlite')
  expect(await fs.readFile(target)).toEqual(original)
  const history = new Database(target, { readonly: true })
  try {
    expect(history.query('SELECT task_id, status FROM scheduled_runs').get()).toEqual({ task_id: 'task-77', status: 'completed' })
  } finally { history.close() }
  expect(await fs.readFile(join(f.binding.internalDir, 'diagnostics', 'diagnostics.jsonl'), 'utf8')).toBe('{"fixture":true}\n')
  expect(await fs.readdir(f.shared)).toEqual(['settings.json'])
})

test.each(['missing-wal', 'missing-shm', 'nonempty-wal', 'short-shm', 'journal'])('rejects %s in the unmarked 0.7.7 layout', async kind => {
  const f = await fixture()
  await checkpointedPair(f.search)
  if (kind === 'missing-wal') await fs.unlink(f.search + '-wal')
  if (kind === 'missing-shm') await fs.unlink(f.search + '-shm')
  if (kind === 'nonempty-wal') await fs.writeFile(f.search + '-wal', 'pending')
  if (kind === 'short-shm') await fs.truncate(f.search + '-shm', 42)
  if (kind === 'journal') await fs.writeFile(f.search + '-journal', '')
  await expect(prepareStorageMigration(f)).rejects.toThrow('Unproven legacy product subtree')
  expect(await fs.exists(f.binding.root)).toBe(false)
})

test.skipIf(process.platform !== 'linux')('0.7.7 Linux splits Chromium and product data between the two XDG directories', async () => {
  const oldConfig = process.env.XDG_CONFIG_HOME
  const oldData = process.env.XDG_DATA_HOME
  process.env.XDG_CONFIG_HOME = join(home, 'config')
  process.env.XDG_DATA_HOME = join(home, 'data')
  try {
    const binding = resolveStorageBinding({ env: { XDG_DATA_HOME: process.env.XDG_DATA_HOME } })
    const profile = join(process.env.XDG_CONFIG_HOME, PRODUCT_IDENTITY.storageName)
    const marker = join(binding.root, 'app.json')
    const previous = { owner: PRODUCT_IDENTITY.storageName, appId: 'com.echoflow.code.desktop', schemaVersion: 1, extra: 77 }
    await fs.mkdir(binding.root, { recursive: true })
    await fs.writeFile(marker, JSON.stringify(previous))
    await fs.mkdir(profile, { recursive: true })
    await fs.writeFile(join(profile, 'Preferences'), '{}')
    const sources = await discoverHeadlessStorageSources(binding)
    expect(sources).toEqual([{ directory: profile, markerRoot: profile }])
    const plan = { binding, sources }
    await expect(prepareStorageMigration(plan)).rejects.toThrow('ownership')
    for (const name of [LEGACY_SESSION_PARTITIONS.workspaceBrowser.slice(8), 'echoflow-site-login', 'echoflow-dedicated-login']) {
      await fs.mkdir(join(profile, 'Partitions', name), { recursive: true })
    }
    await fs.writeFile(join(profile, 'app.json'), JSON.stringify({ ...previous, schemaVersion: 2 }))
    await expect(prepareStorageMigration(plan)).rejects.toThrow('ownership')
    await fs.unlink(join(profile, 'app.json'))
    expect((await prepareStorageMigration(plan)).files).toBe(1)
    expect(await fs.readFile(marker, 'utf8')).toBe(JSON.stringify(previous))
    const result = await executeStorageMigration({ ...plan, hooks })
    expect(result.state, result.issues.join('\n')).toBe('validation-required')
    const completed = await completeStorageMigration(binding, result.id!, hooks, async () => {})
    expect(completed.state, completed.issues.join('\n')).toBe('ready')
    expect(JSON.parse(await fs.readFile(marker, 'utf8'))).toEqual({ ...buildEchoFlowOwnershipMarker(), extra: 77 })
    expect(await fs.readFile(join(binding.root, 'Preferences'), 'utf8')).toBe('{}')
    expect(await discoverHeadlessStorageSources(binding)).toEqual([])
  } finally {
    if (oldConfig === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = oldConfig
    if (oldData === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = oldData
  }
})

test('rejects a replaced search index between collection and private inspection', async () => {
  const f = await fixture()
  const original = await fs.readFile(f.search)
  const copyFile = fs.copyFile
  const replace = spyOn(fs, 'copyFile').mockImplementation(async (source, target, flags) => {
    await copyFile(source, target, flags)
    if (source === f.index) {
      await fs.rename(f.search, join(home, 'retained.sqlite'))
      await fs.writeFile(f.search, original)
    }
  })
  try {
    await expect(prepareStorageMigration(f)).rejects.toThrow('Legacy database changed during ownership inspection')
  } finally { replace.mockRestore() }
  expect(await fs.readFile(f.search)).toEqual(original)
  expect(await fs.exists(f.binding.root)).toBe(false)
})

for (const kind of ['wrong-parent', 'wrong-name', 'omitted-sibling', 'flat', 'foreign', 'older', 'future', 'foreign-search',
  'future-search', 'future-devices', 'extra-file', 'extra-directory', 'missing-log', 'linked-db'] as const) {
  test(`rejects ${kind} evidence without claiming any shared data`, async () => {
    const f = await fixture(kind === 'wrong-parent' ? 'other' : '.claude', kind === 'wrong-name' ? 'echoflow-code' : undefined)
    const db = join(f.directory, 'db')
    if (kind === 'omitted-sibling') await fs.mkdir(join(f.shared, 'echoflow-code'))
    if (kind === 'flat') await fs.rename(f.index, join(f.directory, 'index-v1.sqlite'))
    if (kind === 'extra-file') await fs.writeFile(join(db, 'unknown.json'), settings)
    if (kind === 'future-devices') await fs.writeFile(join(f.directory, 'public-access-devices.json'), '{"version":2,"devices":[]}')
    if (kind === 'extra-directory') await fs.mkdir(join(f.directory, 'foreign'))
    if (kind === 'missing-log') await fs.unlink(join(f.directory, 'diagnostics/electron-host.log'))
    if (kind === 'linked-db') {
      const outside = join(home, 'outside')
      await fs.rename(db, outside)
      await fs.symlink(outside, db, 'junction')
    }
    const changes: Partial<Record<typeof kind, string>> = {
      foreign: 'DROP TABLE sessions', older: 'PRAGMA user_version = 7', future: 'PRAGMA user_version = 9',
      'foreign-search': 'DROP TRIGGER search_documents_after_delete', 'future-search': 'PRAGMA user_version = 2',
    }
    const sql = changes[kind]
    if (sql) {
      const database = new Database(kind.endsWith('-search') ? f.search : f.index)
      try { database.exec(sql) } finally { database.close() }
    }
    const original = await fs.readFile(f.search)
    await expect(prepareStorageMigration(f)).rejects.toThrow()
    expect((await executeStorageMigration(f)).state).toBe('blocked')
    expect(await fs.readFile(f.search)).toEqual(original)
    expect(await fs.readFile(join(f.shared, 'settings.json'), 'utf8')).toBe(settings)
    expect(await fs.exists(join(f.shared, 'app.json'))).toBe(false)
    expect(await fs.exists(join(f.binding.internalDir, 'db'))).toBe(false)
  })
}
