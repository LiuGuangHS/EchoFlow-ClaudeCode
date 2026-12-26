// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { buildEchoFlowOwnershipMarker, resolveStorageBinding } from '../../../src/utils/echoFlowConfigRoot'
import { completeStorageMigration, executeStorageMigration } from '../../../src/services/storageMigration'
import * as inventory from '../../../src/server/migrationInventory'
import { createStorageMigrationHooks } from '../../../src/services/storageMigrationValidation'
import { CURRENT_PROVIDER_INDEX_SCHEMA_VERSION } from '../../../src/server/services/persistentStorageMigrations'
import { APP_ZOOM_STORAGE_KEY, LEGACY_UI_ZOOM_STORAGE_KEY } from '../../src/lib/appZoom'
import { CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION, DESKTOP_PERSISTENCE_VERSION_KEY, runDesktopPersistenceMigrations } from '../../src/lib/persistenceMigrations'
import { WORKSPACE_STORAGE_KEY, WORKSPACE_STORAGE_VERSION } from '../../src/lib/workspace/storageKey'
import { assertDesktopStoragePreserved, createDesktopStorageHooks, runRestrictedStorageChild, validateDesktopSQLite, validateDesktopStorageSnapshot, validateRestrictedDesktopStorage, type NativeStorageSnapshot } from './desktopStorageValidation'

const directories: string[] = []
afterEach(async () => { for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true }) })
async function fixture(): Promise<string> {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-native-validation-')))
  directories.push(directory)
  return directory
}
function snapshot(localStorage: Record<string, string> = {}): NativeStorageSnapshot { return { localStorage, indexedDB: [] } }
async function digest(file: string) { return createHash('sha256').update(await fs.readFile(file)).digest('hex') }

describe('production desktop storage validators', () => {
  it.skipIf(process.platform !== 'linux')('only desktop bootstrap requests zygote inspection with the current host PID', async () => {
    const binding = resolveStorageBinding({ env: {}, roots: [await fixture()] })
    const check = vi.spyOn(inventory, 'assertMigrationQuiescent').mockRejectedValue(new Error('occupied'))
    try {
      const roots = [binding.root, path.join(binding.root, 'source')]
      await expect(createDesktopStorageHooks(binding).assertQuiescent(roots)).rejects.toThrow('occupied')
      expect(check).toHaveBeenLastCalledWith(roots, [process.pid], undefined, 'desktop-bootstrap')
      await expect(createStorageMigrationHooks(binding).assertQuiescent(roots)).rejects.toThrow('occupied')
      expect(check).toHaveBeenLastCalledWith(roots, [process.pid])
    } finally { check.mockRestore() }
  })

  it('wires the production JSON schema owner and rejects a future provider schema', async () => {
    const binding = resolveStorageBinding({ env: {}, roots: [await fixture()] })
    const hooks = createDesktopStorageHooks(binding)
    const upgraded = hooks.upgradeJson!('echoflow-code/providers.json', { schemaVersion: 1, providers: [], activeId: null, unknown: { preserved: true } }) as Record<string, unknown>
    expect(upgraded.schemaVersion).toBe(CURRENT_PROVIDER_INDEX_SCHEMA_VERSION)
    expect(upgraded.unknown).toEqual({ preserved: true })
    expect(() => hooks.upgradeJson!('echoflow-code/providers.json', { schemaVersion: 999, providers: [] })).toThrow(/schema/)
    expect(hooks.permissions?.preflight).toBeTypeOf('function')
    if (process.platform !== 'darwin') expect(hooks.prepareResources).toBeUndefined()
  })

  it('validates real SQLite WAL records without changing any frozen bytes', async () => {
    const directory = await fixture()
    const database = path.join(directory, 'saved.sqlite')
    const writer = new DatabaseSync(database)
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE saved (value TEXT); INSERT INTO saved VALUES ('retained')")
    const frozen = path.join(directory, 'frozen')
    await fs.mkdir(frozen)
    for (const suffix of ['', '-wal', '-shm']) await fs.copyFile(database + suffix, path.join(frozen, 'saved.sqlite') + suffix)
    writer.close()
    const files = await fs.readdir(frozen)
    const before = await Promise.all(files.map(name => digest(path.join(frozen, name))))
    await validateDesktopSQLite(path.join(frozen, 'saved.sqlite'), copy => {
      expect(copy).not.toBe(path.join(frozen, 'saved.sqlite'))
      const consumer = new DatabaseSync(copy, { readOnly: true })
      try { expect(consumer.prepare('SELECT value FROM saved').get()).toEqual({ value: 'retained' }) } finally { consumer.close() }
    })
    await expect(validateDesktopSQLite(path.join(frozen, 'saved.sqlite'), () => { throw new Error('consumer rejected snapshot') })).rejects.toThrow('consumer rejected snapshot')
    expect(await fs.readdir(frozen)).toEqual(files)
    expect(await Promise.all(files.map(name => digest(path.join(frozen, name))))).toEqual(before)
    const reader = new DatabaseSync(path.join(frozen, 'saved.sqlite'), { readOnly: true })
    try { expect(reader.prepare('SELECT value FROM saved').get()).toEqual({ value: 'retained' }) } finally { reader.close() }
  })

  it.each(['wal', 'wal and shm', 'orphan', 'unknown', 'invalid database', 'directory'])('checks a 0.7.7 login DIPS database with %s', async variant => {
    const home = await fixture()
    const source = path.join(home, 'source')
    const binding = resolveStorageBinding({ env: {}, roots: [path.join(home, 'target')] })
    const relative = path.join('Partitions', 'echoflow-dedicated-login', 'DIPS')
    const database = path.join(source, relative)
    await fs.mkdir(path.dirname(database), { recursive: true })
    await fs.writeFile(path.join(source, 'app.json'), JSON.stringify(buildEchoFlowOwnershipMarker()))
    const writer = new DatabaseSync(path.join(home, 'live'))
    const suffixes = variant === 'wal and shm' ? ['', '-wal', '-shm'] : ['', '-wal']
    try {
      writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE bounces(site TEXT); INSERT INTO bounces VALUES ('fixture')")
      for (const suffix of suffixes) await fs.copyFile(path.join(home, 'live') + suffix, database + suffix)
    } finally { writer.close() }
    expect((await fs.stat(database + '-wal')).size).toBeGreaterThan(0)
    const hooks = { ...createDesktopStorageHooks(binding), platform: 'linux' as const, assertQuiescent: async () => {} }
    const migration = await executeStorageMigration({ binding, sources: [{ directory: source, markerRoot: source }], hooks })
    expect(migration.state, migration.issues.join('\n')).toBe('validation-required')
    const published = path.join(binding.root, relative)
    if (variant === 'orphan') await fs.unlink(published)
    if (variant === 'unknown') await fs.writeFile(published + '-other', 'unrecognized')
    if (variant === 'invalid database') await fs.writeFile(published, 'invalid')
    if (variant === 'directory') await fs.mkdir(published + '-shm')
    const childEntry = path.join(home, 'reader.cjs')
    // Only the empty renderer and login responses are simulated. SQLite and migration use real files.
    await fs.writeFile(childEntry, `
      const { login } = JSON.parse(require('node:fs').readFileSync('request.json', 'utf8'))
      const result = { localStorage: {}, indexedDB: [] }
      if (login) result.login = {
        cookieCount: 0, localCount: 0, indexedCount: 0, cookieDigest: 'empty', storageDigest: 'empty',
        cookieExpiryDigest: require('node:crypto').createHmac('sha256', Buffer.from(login.proofKey, 'hex')).update('[]').digest('hex')
      }
      require('node:fs').writeFileSync('result.json', JSON.stringify(result))
    `)
    const validation = validateRestrictedDesktopStorage(binding, { executable: process.execPath, childEntry })
    if (variant !== 'wal' && variant !== 'wal and shm') {
      await expect(validation).rejects.toThrow(/login partition|DIPS|Invalid Chromium SQLite/)
      return
    }
    await validation
    for (const suffix of suffixes) expect(await digest(published + suffix)).toBe(await digest(database + suffix))
    await validateDesktopSQLite(published, copy => {
      const db = new DatabaseSync(copy, { readOnly: true })
      try { expect(db.prepare('SELECT site FROM bounces').get()?.site).toBe('fixture') } finally { db.close() }
    })
  })

  it('rejects corrupt SQLite and removes its disposable snapshot', async () => {
    const directory = await fixture()
    const file = path.join(directory, 'broken.sqlite')
    await fs.writeFile(file, Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(1024, 0xff)]))
    await expect(validateDesktopSQLite(file)).rejects.toThrow()
    expect(await fs.readdir(directory)).toEqual(['broken.sqlite'])
  })

  it('rejects linked SQLite inputs without following them', async () => {
    const directory = await fixture()
    const original = path.join(directory, 'original')
    await fs.writeFile(original, 'not a database')
    const linked = path.join(directory, 'linked')
    await fs.symlink(original, linked)
    await expect(validateDesktopSQLite(linked)).rejects.toThrow(/independent/)
    expect(await fs.readFile(original, 'utf8')).toBe('not a database')
  })

  it('consumes saved current-schema values while retaining unknown fields and input bytes', () => {
    const stored = snapshot({ [DESKTOP_PERSISTENCE_VERSION_KEY]: String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION),
      [WORKSPACE_STORAGE_KEY]: JSON.stringify({ version: WORKSPACE_STORAGE_VERSION, sessions: { saved: { tabs: [{ id: 'file', kind: 'file', path: '/fixture', unknown: true }] } }, unknown: { keep: [1, 2] } }),
      'cc-haha-open-target-preferences': '{"editor":"vscode","unknown":{"keep":true}}',
      'third-party-key': '{"unknown":true}', 'opaque-value': 'retained',
    })
    const before = JSON.stringify(stored)
    validateDesktopStorageSnapshot(stored)
    expect(JSON.stringify(stored)).toBe(before)
  })

  it('allows the workspace owner to advance v1 metadata while retaining saved tabs and unknown fields', () => {
    const workspace = { version: 1, unknown: { keep: true }, sessions: { saved: { unknown: 'kept', tabs: [
      { id: 'file', kind: 'file', path: '/fixture', unknown: { preserved: true } },
      { id: 'review', kind: 'review', unknown: [1, 2] },
    ] } } }
    const stored = snapshot({ [WORKSPACE_STORAGE_KEY]: JSON.stringify(workspace) })
    const before = JSON.stringify(stored)
    expect(() => validateDesktopStorageSnapshot(stored)).not.toThrow()
    expect(JSON.stringify(stored)).toBe(before)
    const stale = { ...workspace, sessions: { saved: { tabs: [...workspace.sessions.saved.tabs, { id: 'stale', kind: 'terminal', runtimeId: 'not-live', unknown: true }] } } }
    expect(() => validateDesktopStorageSnapshot(snapshot({ [WORKSPACE_STORAGE_KEY]: JSON.stringify(stale) }))).toThrow(/discard/)
  })

  it('allows legacy UI zoom retirement only when its value survives in canonical app zoom', () => {
    const stored = snapshot({ [LEGACY_UI_ZOOM_STORAGE_KEY]: '1.25' })
    expect(() => validateDesktopStorageSnapshot(stored)).not.toThrow()
    expect(stored.localStorage).toEqual({ [LEGACY_UI_ZOOM_STORAGE_KEY]: '1.25' })

    const values = new Map(Object.entries(stored.localStorage))
    const report = runDesktopPersistenceMigrations({
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value) },
      removeItem: key => { values.delete(key) },
    })
    expect(report.status).toBe('completed')
    expect(values.get(APP_ZOOM_STORAGE_KEY)).toBe('1.25')
    expect(values.has(LEGACY_UI_ZOOM_STORAGE_KEY)).toBe(false)
    expect(() => validateDesktopStorageSnapshot(snapshot({ ...stored.localStorage, 'agentmates-open-tabs': '{broken' }))).toThrow(/discard/)
    expect(() => validateDesktopStorageSnapshot(snapshot({ [LEGACY_UI_ZOOM_STORAGE_KEY]: '4' }))).toThrow(/discard/)
    expect(() => validateDesktopStorageSnapshot(snapshot({ [LEGACY_UI_ZOOM_STORAGE_KEY]: '1.25', [APP_ZOOM_STORAGE_KEY]: '1.5' }))).toThrow(/discard/)
    expect(() => validateDesktopStorageSnapshot(snapshot({ [LEGACY_UI_ZOOM_STORAGE_KEY]: '1.251', [APP_ZOOM_STORAGE_KEY]: '1.25' }))).not.toThrow()
  })

  it.each(['999', '-1', 'corrupt'])('blocks unsupported desktop schema %s rather than pretending the getter succeeded', version => {
    expect(() => validateDesktopStorageSnapshot(snapshot({ [DESKTOP_PERSISTENCE_VERSION_KEY]: version }))).toThrow(/schema/)
  })

  it('rejects a pending preference copy whose destination is missing without changing the snapshot', () => {
    const stored = snapshot({
      'echoflow-code-app-zoom': '1.25',
      [`agentmates.persistence.legacyCopied.${APP_ZOOM_STORAGE_KEY}`]: 'pending',
    })
    const before = JSON.stringify(stored)
    expect(() => validateDesktopStorageSnapshot(stored)).toThrow(/persistence migration.*blocked/)
    expect(JSON.stringify(stored)).toBe(before)
  })

  it('blocks corrupt saved JSON, destructive normalization and future workspace versions', () => {
    expect(() => validateDesktopStorageSnapshot(snapshot({ 'agentmates-open-tabs': '{broken' }))).toThrow(/discard/)
    expect(() => validateDesktopStorageSnapshot(snapshot({ 'agentmates-session-runtime': '{"saved":{"modelId":"a","providerId":null,"unknown":true},"broken":{}}' }))).toThrow(/discard/)
    expect(() => validateDesktopStorageSnapshot(snapshot({ [WORKSPACE_STORAGE_KEY]: '{"version":999,"sessions":{}}' }))).toThrow(/schema/)
  })

  it('requires every original localStorage value and IDB schema, record and count', () => {
    const source: NativeStorageSnapshot = { localStorage: { saved: 'value' }, indexedDB: [{ name: 'saved', version: 2, stores: [{ name: 'records', keyPath: 'id', autoIncrement: false, indexes: [], records: [{ id: 1, unknown: 'kept' }] }] }] }
    const target = structuredClone(source)
    target.localStorage.extra = 'allowed'
    expect(() => assertDesktopStoragePreserved(source, target)).not.toThrow()
    target.indexedDB[0]!.stores[0]!.records = []
    expect(() => assertDesktopStoragePreserved(source, target)).toThrow(/IndexedDB/)
    expect(() => assertDesktopStoragePreserved(source, snapshot())).toThrow(/localStorage/)
  })

  it('never opens selective shared parents or archived roots as complete Chromium profiles', async () => {
    const home = await fixture()
    const root = path.join(home, 'selected')
    const shared = path.join(home, '.claude')
    const old = path.join(home, 'obsolete-root')
    const binding = resolveStorageBinding({ env: {}, roots: [root] })
    const resident = path.join(root, 'Partitions', 'echoflow-code-browser-app', 'Preferences')
    await fs.mkdir(path.dirname(resident), { recursive: true })
    await fs.writeFile(resident, '{"fixture":"resident browser state"}')
    for (const directory of [shared, old]) {
      await fs.mkdir(path.join(directory, 'Partitions'), { recursive: true })
      await fs.writeFile(path.join(directory, 'Partitions/foreign'), 'foreign partition, never opened')
    }
    await fs.writeFile(path.join(old, 'app.json'), JSON.stringify(buildEchoFlowOwnershipMarker()))
    await fs.writeFile(path.join(shared, 'terminal-config.json'), '{"bash_path":null,"future":7}')
    await fs.writeFile(path.join(root, 'app.json'), JSON.stringify(buildEchoFlowOwnershipMarker()))
    await fs.writeFile(path.join(root, '.config.json'), '{"future":7}')
    const receiptFile = path.join(shared, 'data-migration-v1.json')
    await fs.writeFile(receiptFile, '{"version":1,"unknown":7}')
    const stat = await fs.lstat(receiptFile, { bigint: true })
    const hooks = { platform: 'linux' as const, assertQuiescent: async () => {} }
    const result = await executeStorageMigration({ binding, sources: [
      { directory: root, markerRoot: root, layout: 'root-config' },
      { directory: shared, markerRoot: shared, layout: 'desktop-state' },
      { directory: shared, markerRoot: shared, layout: 'legacy-controls', controls: { 'data-migration-v1.json': { digest: await digest(receiptFile), dev: String(stat.dev), ino: String(stat.ino) } } },
      { directory: old, markerRoot: old, archive: true },
    ], hooks })
    expect(result.state).toBe('validation-required')
    const childEntry = path.join(home, 'app/electron/storage-validation.cjs')
    await fs.mkdir(path.dirname(childEntry), { recursive: true })
    // Offline protocol fixture only; this is not evidence of a native Chromium read.
    await fs.writeFile(childEntry, `const fs = require('node:fs'); const path = require('node:path');
      const request = JSON.parse(fs.readFileSync(process.argv.find(arg => arg.startsWith('--echoflow-storage-validation-request=')).split('=').slice(1).join('='), 'utf8'));
      fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify(request.profile) + '\\n');
      fs.writeFileSync(path.join(request.directory, 'result.json'), JSON.stringify({ localStorage: {}, indexedDB: [] }));`)
    const malformed = path.join(root, 'Partitions', 'cc-haha-browser-app')
    await fs.writeFile(malformed, 'fixture file in place of a directory')
    await expect(validateRestrictedDesktopStorage(binding, { executable: process.execPath, childEntry })).rejects.toThrow('ordinary directories')
    await fs.unlink(malformed)
    await validateRestrictedDesktopStorage(binding, { executable: process.execPath, childEntry })
    const calls = (await fs.readFile(path.join(path.dirname(childEntry), 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain(`${path.sep}published${path.sep}profile`)
    expect((await completeStorageMigration(binding, result.id!, hooks)).state).toBe('ready')
    expect(await fs.readFile(resident, 'utf8')).toBe('{"fixture":"resident browser state"}')
    expect(await fs.readFile(path.join(shared, 'Partitions/foreign'), 'utf8')).toBe('foreign partition, never opened')
  })

  it.each(['empty', 'dictionary download', 'other host', 'extra network data', 'saved origin', 'saved token', 'saved dictionary', 'extra preference', 'unknown file'])('validates a 0.7.7 browser partition with %s', async variant => {
    const home = await fixture()
    const source = path.join(home, 'source')
    const binding = resolveStorageBinding({ env: {}, roots: [path.join(home, 'target')] })
    const relative = path.join('Partitions', 'cc-haha-browser-app')
    const browser = path.join(source, relative)
    const local = path.join(browser, 'Local Storage', 'leveldb')
    await fs.mkdir(local, { recursive: true })
    await fs.writeFile(path.join(source, 'app.json'), JSON.stringify(buildEchoFlowOwnershipMarker()))
    await fs.writeFile(path.join(local, 'CURRENT'), 'MANIFEST-000001\n')
    await fs.writeFile(path.join(local, 'MANIFEST-000001'), Buffer.from('957cb9c5220001011a6c6576656c64622e4279746577697365436f6d70617261746f72020003020400', 'hex'))
    await fs.writeFile(path.join(local, '000003.log'), Buffer.from('9a1bdc35170001010000000000000001000000010756455253494f4e0131', 'hex'))
    await fs.writeFile(path.join(local, 'LOG'), 'database opened')
    await fs.writeFile(path.join(local, 'LOCK'), '')
    if (variant === 'saved origin') await fs.appendFile(path.join(local, '000003.log'), 'site-data')
    await fs.writeFile(path.join(browser, 'Preferences'), JSON.stringify({
      spellcheck: { dictionaries: ['en-US'], dictionary: '' },
      ...(variant === 'extra preference' && { saved: true }),
    }))
    const downloaded = ['dictionary download', 'other host', 'extra network data'].includes(variant)
    const servers = [
      { anonymization: [], server: 'https://redirector.gvt1.com', supports_spdy: true },
      {
        server: variant === 'other host' ? 'https://gvt1.com.example.org' : 'https://rr3---sn-vgqskndz.gvt1.com',
        anonymization: [], network_stats: { srtt: 23262 },
        alternative_service: [{ advertised_alpns: ['h3'], expiration: '13445320530146869', port: 443, protocol_str: 'quic' }],
        ...(variant === 'extra network data' && { saved: true }),
      },
    ]
    const properties = downloaded
      ? { servers, supports_quic: { address: '192.0.2.1', used_quic: true }, version: 5 }
      : { servers: [], version: 5 }
    await fs.writeFile(path.join(browser, 'Network Persistent State'), JSON.stringify({
      net: { http_server_properties: properties, network_qualities: { fixture: '4G' } },
    }))
    if (variant === 'unknown file') await fs.writeFile(path.join(browser, 'unrecognized'), 'unknown')
    await fs.mkdir(path.join(browser, 'Shared Dictionary', 'cache'), { recursive: true })
    await fs.writeFile(path.join(browser, 'Shared Dictionary', 'cache', 'index'), 'cache')
    for (const [name, version, tables] of [
      ['Trust Tokens', 2, ['trust_tokens_issuer_config', 'trust_tokens_toplevel_config', 'trust_tokens_issuer_toplevel_pair_config']],
      ['Shared Dictionary/db', 4, ['dictionaries']],
    ] as const) {
      const file = path.join(browser, name)
      const db = new DatabaseSync(file)
      try {
        db.exec("CREATE TABLE meta(key TEXT, value TEXT)")
        db.prepare("INSERT INTO meta VALUES ('version', ?)").run(String(version))
        for (const table of tables) db.exec(`CREATE TABLE ${table} (value TEXT)`)
        if ((version === 2 && variant === 'saved token') || (version === 4 && variant === 'saved dictionary')) {
          db.exec(`INSERT INTO ${tables[0]} VALUES ('saved')`)
        }
      } finally { db.close() }
      await fs.writeFile(file + '-journal', '')
    }
    const hooks = { ...createDesktopStorageHooks(binding), assertQuiescent: async () => {} }
    const result = await executeStorageMigration({ binding, sources: [{ directory: source, markerRoot: source }], hooks })
    expect(result.state, result.issues.join('\n')).toBe('validation-required')
    const childEntry = path.join(home, 'reader.cjs')
    await fs.writeFile(childEntry, `require('node:fs').writeFileSync('result.json', '{"localStorage":{},"indexedDB":[]}')`)
    const validation = validateRestrictedDesktopStorage(binding, { executable: process.execPath, childEntry })
    if (variant !== 'empty' && variant !== 'dictionary download') {
      await expect(validation).rejects.toThrow(/browser partition/i)
      expect(await fs.readdir(local)).toContain('000003.log')
      return
    }
    await validation
    for (const file of await fs.readdir(browser, { recursive: true })) {
      if ((await fs.lstat(path.join(browser, file))).isFile()) {
        expect(await digest(path.join(binding.root, relative, file))).toBe(await digest(path.join(browser, file)))
      }
    }
    expect((await completeStorageMigration(binding, result.id!, hooks)).state).toBe('ready')
  })

  it.each(['unchanged', 'changed leaf', 'missing companion', 'missing empty directory', 'extra leaf', 'missing source leaf', 'saved cookie', 'saved site data', 'unknown partition'])('checks complete named browser partitions across roots: %s', async variant => {
    const home = await fixture()
    const source = path.join(home, 'source')
    const root = path.join(home, 'selected')
    const binding = resolveStorageBinding({ env: {}, roots: [root] })
    const legacy = path.join('Partitions', 'echoflow-code-browser-app')
    const current = path.join('Partitions', 'cc-haha-browser-app')
    const cookies = path.join(legacy, 'Network', 'Cookies')
    const empty = path.join(current, 'empty')
    const cache = path.join(current, 'Cache', 'fixture')
    await fs.mkdir(path.join(source, empty), { recursive: true })
    await fs.mkdir(path.dirname(path.join(source, cache)), { recursive: true })
    await fs.mkdir(path.dirname(path.join(source, cookies)), { recursive: true })
    await fs.writeFile(path.join(source, 'app.json'), JSON.stringify(buildEchoFlowOwnershipMarker()))
    await fs.writeFile(path.join(source, cache), 'regenerable cache')
    const live = path.join(home, 'sqlite')
    const writer = new DatabaseSync(live)
    try {
      writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE cookies (encrypted_value BLOB)')
      if (variant === 'saved cookie') writer.exec("INSERT INTO cookies VALUES (X'010203')")
      for (const suffix of ['', '-wal', '-shm']) await fs.copyFile(live + suffix, path.join(source, cookies) + suffix)
    } finally { writer.close() }
    if (variant === 'saved site data') await fs.writeFile(path.join(source, legacy, 'Preferences'), 'unvalidated persistent state')
    if (variant === 'unknown partition') await fs.writeFile(path.join(source, 'Partitions', 'unrecognized'), 'unvalidated partition')
    const hooks = { ...createDesktopStorageHooks(binding), platform: 'linux' as const, assertQuiescent: async () => {} }
    const migration = await executeStorageMigration({ binding, sources: [{ directory: source, markerRoot: source }], hooks })
    expect(migration.issues).toEqual([])
    expect(migration.state).toBe('validation-required')
    if (variant === 'changed leaf') await fs.writeFile(path.join(root, cache), 'different bytes')
    if (variant === 'missing companion') await fs.unlink(path.join(root, cookies) + '-shm')
    if (variant === 'missing empty directory') await fs.rmdir(path.join(root, empty))
    if (variant === 'extra leaf') await fs.writeFile(path.join(root, current, 'Cache', 'extra'), 'target-only cache')
    if (variant === 'missing source leaf') await fs.unlink(path.join(source, cache))
    const childEntry = path.join(home, 'empty-reader.cjs')
    // The default-renderer protocol is mocked. Browser partition checks use real files and SQLite.
    await fs.writeFile(childEntry, `require('node:fs').writeFileSync('result.json', '{"localStorage":{},"indexedDB":[]}');`)
    const validation = validateRestrictedDesktopStorage(binding, { executable: process.execPath, childEntry })
    if (variant === 'unchanged') {
      await validation
      for (const leaf of [cache, cookies, cookies + '-wal', cookies + '-shm']) {
        expect(await digest(path.join(root, leaf))).toBe(await digest(path.join(source, leaf)))
      }
      expect(await fs.readdir(path.join(root, empty))).toEqual([])
      expect((await completeStorageMigration(binding, migration.id!, hooks)).state).toBe('ready')
    } else {
      const expected = variant === 'saved cookie' ? /browser cookies.*consumer/i :
        variant === 'saved site data' ? /browser partition.*persistence owner/i :
        variant === 'unknown partition' ? /no lossless Partitions persistence owner/ : /browser partition.*(?:changed|missing)/i
      await expect(validation).rejects.toThrow(expected)
      expect((await fs.lstat(path.join(source, 'app.json'))).isFile()).toBe(true)
    }
  })

  it.skipIf(process.platform !== 'linux').each([undefined, '', 'session/Xauthority', '/fixture/alias/../Xauthority'])('keeps Linux display access under the isolated home with XAUTHORITY=%s', async authority => {
    const parentHome = await fixture()
    const directory = await fixture()
    const profile = path.join(directory, 'profile')
    await fs.mkdir(profile)
    const entry = path.join(directory, 'reader.cjs')
    await fs.writeFile(entry, `const { env } = process;
      require('node:fs').writeFileSync('result.json', JSON.stringify({ localStorage: {
        home: env.HOME, authority: env.XAUTHORITY, display: env.DISPLAY, privateValue: env.ECHOFLOW_VALIDATION_TEST_SECRET,
      }, indexedDB: [] }));`)
    const env = { HOME: parentHome, DISPLAY: ':123', XAUTHORITY: authority, ECHOFLOW_VALIDATION_TEST_SECRET: 'fixture-only' }
    const original = Object.keys(env).map(key => [key, process.env[key]] as const)
    try {
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      // Bun can cache the process home at startup, while Node uses the current HOME.
      const expected = authority === undefined ? path.join(os.homedir(), '.Xauthority') : authority === 'session/Xauthority' ? path.join(process.cwd(), authority) : authority
      await expect(runRestrictedStorageChild({ version: 1, directory, profile, url: 'file:///fixture.html' }, process.execPath, entry))
        .resolves.toEqual(snapshot({ home: path.join(directory, 'home'), authority: expected, display: ':123' }))
    } finally {
      for (const [key, value] of original) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('refuses to run a native reader outside an actual migration transaction', async () => {
    const root = await fixture()
    await expect(validateRestrictedDesktopStorage(resolveStorageBinding({ env: {}, roots: [root] }))).rejects.toThrow(/current published/)
    expect(await fs.readdir(root)).toEqual([])
  })
})
