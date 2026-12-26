import { Database } from 'bun:sqlite'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { LEGACY_INTERNAL_DIRNAMES } from '../../../src/shared/brandCompatibility'
import { PRODUCT_IDENTITY } from '../../../src/utils/productIdentity.generated'
import { migrateLocalIndexDatabase } from '../../../src/server/services/localIndex/migrations'
import { migrateScheduledRunIndexDatabase } from '../../../src/server/services/localIndex/scheduledRunMigrations'

export const session = '0ba36d9b-19a8-423c-b659-3b83e9ed92c1'
export const transcript = join('projects', 'example', session + '.jsonl')
export const original = '{"type":"user","sessionId":"' + session + '","message":{"role":"user","content":"offline"}}\n'

// Two historical branches assigned existing schema numbers to different DDL.
// Keep the fixture independent from the current session projection.
function historicalIndex(db: Database, version: number) {
  migrateLocalIndexDatabase({
    prepare: sql => db.prepare(sql),
    transaction: operation => db.transaction(operation),
    exec(sql) {
      if (db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version < Math.min(version, 8)) db.exec(sql)
    },
  })
  if (version === 6) {
    db.exec(`ALTER TABLE sessions ADD COLUMN model_config_id TEXT;
      ALTER TABLE sessions ADD COLUMN model_config_json TEXT;
      ALTER TABLE sessions ADD COLUMN runtime_instance_id TEXT;`)
  } else {
    db.exec(`CREATE TABLE activity_usage_records (
  transcript_path TEXT NOT NULL REFERENCES activity_sources(path) ON DELETE CASCADE,
  usage_key TEXT NOT NULL,
  is_keyed INTEGER NOT NULL CHECK (is_keyed IN (0, 1)),
  date TEXT NOT NULL,
  model TEXT NOT NULL,
  speed TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
  web_search_requests INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (transcript_path, is_keyed, usage_key)
);
CREATE INDEX activity_usage_records_date_idx
  ON activity_usage_records(is_keyed, date, transcript_path);
PRAGMA user_version=9;`)
  }
}

export async function seedWindowsSplitProfile(home: string, local: string, historical = true) {
  const shared = join(home, '.claude')
  const old = join(shared, LEGACY_INTERNAL_DIRNAMES[0])
  const sibling = join(shared, PRODUCT_IDENTITY.configDir)
  const provider = (id: string) => JSON.stringify({
    schemaVersion: 10, providers: [{ id, presetId: 'custom', name: id, apiKey: 'fake', baseUrl: 'http://127.0.0.1',
      models: { main: id, haiku: id, sonnet: id, opus: id }, extension: 42 }], activeId: id,
  })
  await fs.mkdir(shared)
  await fs.writeFile(join(local, 'providers.json'), provider('active'), { flag: 'wx' })
  await fs.writeFile(join(local, 'settings.json'), '{"env":{"choice":"local"}}', { flag: 'wx' })
  await fs.mkdir(join(shared, 'projects', 'example', session, 'subagents'), { recursive: true })
  await fs.writeFile(join(shared, transcript), original)
  await fs.writeFile(join(shared, 'projects', 'example', session, 'subagents', 'agent-1.jsonl'), 'child')
  await fs.writeFile(join(shared, 'projects', 'example', 'unrelated.jsonl'), 'foreign')
  await fs.writeFile(join(shared, 'settings.json'), '{"foreign":true}')
  await fs.writeFile(join(shared, 'window-state.json'), '{"x":0,"y":0,"width":640,"height":480,"maximized":false}')
  for (const [dir, version] of [[old, 9], [sibling, 6]] as const) {
    await fs.mkdir(join(dir, 'db'), { recursive: true })
    const file = join(dir, 'db', 'index-v1.sqlite')
    const db = new Database(file)
    try {
      if (historical) historicalIndex(db, version)
      else migrateLocalIndexDatabase(db)
      const source = join(shared, transcript)
      db.exec('PRAGMA journal_mode=WAL')
      db.run("INSERT INTO source_files (path, kind, size_bytes, mtime_ms, prefix_hash, parser_version, state, updated_at_ms) VALUES (?, 'transcript', ?, 1, '', 1, 'ready', 1)", source, original.length)
      db.run("INSERT INTO sessions (transcript_path, session_id, project_path, title, created_at, modified_at, modified_at_ms, message_count) VALUES (?, ?, 'example', 'saved', '', '', 1, 1)", source, session)
      for (const suffix of ['', '-wal', '-shm']) await fs.copyFile(file + suffix, file + '.saved' + suffix)
    } finally { db.close() }
    for (const suffix of ['', '-wal', '-shm']) await fs.rename(file + '.saved' + suffix, file + suffix)
  }
  const runs = new Database(join(old, 'db', 'scheduled-runs-v1.sqlite'))
  try {
    migrateScheduledRunIndexDatabase(runs)
    runs.exec(`INSERT INTO scheduled_runs (run_id, task_id, started_at, started_at_ms, status, has_output, has_error, source_ordinal, revision)
      VALUES ('run-77', 'task-77', '2026-01-01T00:00:00Z', 1767225600000, 'completed', 1, 0, 0, 1)`)
  } finally { runs.close() }
  await fs.writeFile(join(old, 'providers.json'), provider('older'))
  await fs.writeFile(join(old, 'settings.json'), '{"env":{"choice":"other"}}')
  return { old, sibling, shared }
}

if (import.meta.main) {
  const root = process.argv[2]
  if (process.env.CI !== 'true' || !root || !/agentmates-installer-smoke-[a-f0-9]{32}[\\/]previous-version$/i.test(root)) {
    throw new Error('Expected the disposable Windows installer fixture')
  }
  await seedWindowsSplitProfile(join(root, 'Home'), join(root, 'Local', PRODUCT_IDENTITY.storageName, PRODUCT_IDENTITY.configDir))
}
