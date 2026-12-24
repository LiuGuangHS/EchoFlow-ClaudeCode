import { doctorApi, type DoctorReport } from '../api/doctor'
import {
  FOLLOW_SYSTEM_THEME_STORAGE_KEY,
  LIGHT_THEME_STORAGE_KEY,
  DARK_THEME_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from '../theme/systemAppearance'
import { APP_ZOOM_STORAGE_KEY, LEGACY_UI_ZOOM_STORAGE_KEY } from './appZoom'
import { DESKTOP_PERSISTENCE_VERSION_KEY } from './persistenceMigrations'
import { WORKSPACE_STORAGE_KEY } from './workspace/storageKey'
import {
  getLegacyDesktopStorageKeys,
  INTERMEDIATE_DESKTOP_STORAGE_KEYS,
  LEGACY_STORAGE_KEY_MAP,
} from '../../../src/shared/brandCompatibility'

const CURRENT_SAFE_DOCTOR_STORAGE_KEYS = [
  'agentmates-open-tabs',
  'agentmates-session-runtime',
  THEME_STORAGE_KEY,
  FOLLOW_SYSTEM_THEME_STORAGE_KEY,
  LIGHT_THEME_STORAGE_KEY,
  DARK_THEME_STORAGE_KEY,
  INTERMEDIATE_DESKTOP_STORAGE_KEYS.theme,
  INTERMEDIATE_DESKTOP_STORAGE_KEYS.followSystemTheme,
  INTERMEDIATE_DESKTOP_STORAGE_KEYS.lightTheme,
  INTERMEDIATE_DESKTOP_STORAGE_KEYS.darkTheme,
  LEGACY_STORAGE_KEY_MAP.theme,
  LEGACY_STORAGE_KEY_MAP.followSystemTheme,
  LEGACY_STORAGE_KEY_MAP.lightTheme,
  LEGACY_STORAGE_KEY_MAP.darkTheme,
  LEGACY_STORAGE_KEY_MAP.locale,
  APP_ZOOM_STORAGE_KEY,
  LEGACY_UI_ZOOM_STORAGE_KEY,
  WORKSPACE_STORAGE_KEY,
] as const

export const SAFE_DOCTOR_STORAGE_KEYS = [
  ...new Set<string>([
    ...CURRENT_SAFE_DOCTOR_STORAGE_KEYS,
    ...CURRENT_SAFE_DOCTOR_STORAGE_KEYS.flatMap(key => getLegacyDesktopStorageKeys(key)),
    'agentmates-theme-preferences',
    'agentmates-locale',
    'echoflow-code-locale',
    ...getLegacyDesktopStorageKeys('agentmates-locale'),
    DESKTOP_PERSISTENCE_VERSION_KEY,
  ]),
]

type DoctorStorage = Pick<Storage, 'getItem' | 'removeItem'>

export type LocalDoctorRepairResult = {
  removedKeys: string[]
  missingKeys: string[]
  failedKeys: string[]
}

function getDefaultDoctorStorage(): DoctorStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function runLocalDoctorRepair(storage: DoctorStorage | null = getDefaultDoctorStorage()): LocalDoctorRepairResult {
  if (!storage) {
    return {
      removedKeys: [],
      missingKeys: [...SAFE_DOCTOR_STORAGE_KEYS],
      failedKeys: [],
    }
  }

  const removedKeys: string[] = []
  const missingKeys: string[] = []
  const failedKeys: string[] = []

  for (const key of SAFE_DOCTOR_STORAGE_KEYS) {
    try {
      if (storage.getItem(key) === null) {
        missingKeys.push(key)
        continue
      }
      storage.removeItem(key)
      removedKeys.push(key)
    } catch {
      failedKeys.push(key)
    }
  }

  return { removedKeys, missingKeys, failedKeys }
}

export async function runDoctorCheck(options: { cwd?: string } = {}): Promise<DoctorReport> {
  const { report } = await doctorApi.report(options.cwd)
  return report
}
