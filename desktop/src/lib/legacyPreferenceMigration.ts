import { CURRENT_DESKTOP_PERSISTENCE, LEGACY_PERSISTENCE_VERSION_KEYS, getLegacyDesktopStorageKeys } from '../../../src/shared/brandCompatibility'

export const CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION = 9
export const DESKTOP_PERSISTENCE_VERSION_KEY = CURRENT_DESKTOP_PERSISTENCE.versionKey

type CopyStorage = Pick<Storage, 'getItem' | 'setItem'>

export class LegacyCopyBlockedError extends Error {}

export function readDesktopPersistenceVersion(storage: Pick<Storage, 'getItem'>): string | null {
  const current = storage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY)
  if (current !== null) return current
  for (const legacyKey of LEGACY_PERSISTENCE_VERSION_KEYS) {
    const value = storage.getItem(legacyKey)
    if (value !== null) return value
  }
  return null
}

/**
 * Idempotent prefix-rename copy (legacy storage keys -> agentmates-*).
 * Independent of the schema-version gate so already-upgraded schema-9 installs
 * still receive renamed preferences; never overwrites an existing current
 * value and keeps legacy keys intact for downgrade. A completion marker stops
 * a later user clear from resurrecting the legacy value.
 */
export function migrateRenamedStorageKey(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  targetKey: string,
  sourceKeys: readonly string[] = getLegacyDesktopStorageKeys(targetKey),
  options: { removeSourceKeys?: readonly string[] } = {},
): boolean {
  try {
    if (storage.getItem(targetKey) !== null) return false
    const completionKey = CURRENT_DESKTOP_PERSISTENCE.legacyCopiedPrefix + targetKey
    if (storage.getItem(completionKey) === '1') return false
    let legacy: string | null = null
    for (const sourceKey of sourceKeys) {
      const value = storage.getItem(sourceKey)
      if (value !== null) {
        legacy = value
        break
      }
    }
    if (legacy === null) {
      storage.setItem(completionKey, '1')
      return false
    }
    storage.setItem(targetKey, legacy)
    for (const removeKey of options.removeSourceKeys ?? []) {
      if ('removeItem' in storage && typeof (storage as Pick<Storage, 'removeItem'>).removeItem === 'function') {
        try { (storage as Pick<Storage, 'removeItem'>).removeItem(removeKey) } catch { /* keep legacy key */ }
      }
    }
    storage.setItem(completionKey, '1')
    return true
  } catch {
    return false
  }
}

/** Shared by startup and eager locale/sidebar imports, without importing their consumers. */
export function copyLegacyPreference(
  storage: CopyStorage,
  targetKey: string,
  readLegacy: (schemaVersion: number) => string | null,
): boolean {
  const version = Number(readDesktopPersistenceVersion(storage) ?? 0)
  if (version > CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION) return false
  const completionKey = `${CURRENT_DESKTOP_PERSISTENCE.legacyCopiedPrefix}${targetKey}`
  const completion = storage.getItem(completionKey)
  if (completion === '1') return false
  if (completion !== null && completion !== 'pending' && completion !== 'retry') {
    throw new LegacyCopyBlockedError(`Unsupported completion state for ${targetKey}`)
  }
  const mark = (value: string) => {
    try {
      storage.setItem(completionKey, value)
    } catch {
      throw new LegacyCopyBlockedError(`Completion unavailable for ${targetKey}`)
    }
  }
  const current = storage.getItem(targetKey)
  if (completion === 'pending' && current === null) {
    // A crash or failed completion write followed by a user clear is indistinguishable.
    throw new LegacyCopyBlockedError(`Uncertain legacy copy for ${targetKey}`)
  }
  // A confirmed failed copy remains eligible even if another startup advanced the schema.
  const legacy = current === null ? readLegacy(completion === 'retry' ? 0 : version) : null
  if (legacy === null) {
    mark('1')
    return false
  }
  mark('pending')
  try {
    storage.setItem(targetKey, legacy)
  } catch (error) {
    // Only a confirmed absent target is safe to retry; otherwise retain the intent.
    if (storage.getItem(targetKey) === null) mark('retry')
    throw error
  }
  mark('1')
  return true
}
