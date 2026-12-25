/**
 * Legacy compatibility only — scheduled for future removal.
 *
 * This is the ONLY source file where retired product identifiers from
 * cc-haha / Claude Code Haha releases are defined. Current code imports the
 * semantic constants or helpers below; it must never spell the literals out.
 *
 * Pure data and pure functions only: React Native Metro, Electron main/preload
 * and Node services all import this file, so Node built-ins are forbidden here.
 */

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_ENV_PREFIXES = ['CC_HAHA_'] as const
// Additional non-cc-haha prefixes recognised during intermediate renames.
export const INTERMEDIATE_ENV_PREFIXES = ['AGENTMATES_'] as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_ENV_NAMES = {
  SIGN_IDENTITY: 'CC_HAHA_SIGN_IDENTITY',
  LOCAL_UNSIGNED_BUILD: 'CC_HAHA_LOCAL_UNSIGNED_BUILD',
  CURSOR_FEEDBACK: 'CC_HAHA_CURSOR_FEEDBACK',
  COMPUTE_USE_INPUT_TAG: 'CC_HAHA_COMPUTER_USE_INPUT_TAG',
  TERMINAL_ENV_START: '__CC_HAHA_TERMINAL_ENV_START__',
  WINDOW_CC_HAHA: 'CC_HAHA_',
  APP_PORTABLE_DIR: 'CC_HAHA_APP_PORTABLE_DIR',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_INTERNAL_DIRNAMES = ['cc-haha'] as const
export const LEGACY_INTERNAL_PATHS = [
  'cc-haha',
  'cc-haha/db/',
  'cc-haha/settings.json',
  'cc-haha/providers.json',
  'cc-haha/generated-images',
] as const
export const LEGACY_MIGRATION_STAGING_PREFIX = '.cc-haha-migration-'

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_STORAGE_KEYS = [
  'cc-haha-open-tabs',
  'cc-haha-session-runtime',
  'cc-haha-theme',
  'cc-haha-follow-system-theme',
  'cc-haha-light-theme',
  'cc-haha-dark-theme',
  'cc-haha-locale',
  'cc-haha-active-settings-tab',
  'cc-haha-sidebar-width',
  'cc-haha-app-zoom',
  'cc-haha-ui-zoom',
  'cc-haha-chat-appearance',
  'cc-haha-open-target-preferences',
  'cc-haha-prevent-sleep-while-running',
  'cc-haha-tab-behavior',
  'cc-haha-recent-skills',
  'cc-haha-agent-teams-notice',
  'cc-haha-voice-input-device',
  'cc-haha-voice-input-shortcut',
  'cc-haha-trajectory-detail-width',
  'cc-haha-magpie-banner-dismissed',
  'cc-haha-selection-menu-placement',
  'cc-haha-dismissed-update-version',
  'cc-haha-market-disclaimer-dismissed',
  'cc-haha-sidebar-project-order',
  'cc-haha-sidebar-pinned-projects',
  'cc-haha-sidebar-hidden-projects',
  'cc-haha-sidebar-collapsed-projects',
  'cc-haha-sidebar-project-organization',
  'cc-haha-sidebar-project-sort',
  'cc-haha.notifiedDesktopTaskRuns.v1',
  'cc-haha.scheduledTaskNotificationScan.v1',
  'cc-haha.persistence.schemaVersion',
  'cc-haha-h5-server-url',
  'cc-haha-h5-token',
  'cc-haha-mobile-h5-handoff',
  'cc-haha-storage-probe',
  'cc-haha-theme-preferences',
] as const

export const LEGACY_STORAGE_KEY_MAP = {
  openTabs: 'cc-haha-open-tabs',
  sessionRuntime: 'cc-haha-session-runtime',
  theme: 'cc-haha-theme',
  followSystemTheme: 'cc-haha-follow-system-theme',
  lightTheme: 'cc-haha-light-theme',
  darkTheme: 'cc-haha-dark-theme',
  locale: 'cc-haha-locale',
  activeSettingsTab: 'cc-haha-active-settings-tab',
  sidebarWidth: 'cc-haha-sidebar-width',
  appZoom: 'cc-haha-app-zoom',
  uiZoom: 'cc-haha-ui-zoom',
  chatAppearance: 'cc-haha-chat-appearance',
  openTargetPreferences: 'cc-haha-open-target-preferences',
  preventSleep: 'cc-haha-prevent-sleep-while-running',
  persistenceVersion: 'cc-haha.persistence.schemaVersion',
  persistenceLegacyCopiedPrefix: 'cc-haha.persistence.legacyCopied.',
  h5ServerUrl: 'cc-haha-h5-server-url',
  h5Token: 'cc-haha-h5-token',
  mobileH5Handoff: 'cc-haha-mobile-h5-handoff',
} as const

// Legacy compatibility only — scheduled for future removal.
// Intermediate `echoflow-code-*` keys written before the AgentMates rename.
export const INTERMEDIATE_DESKTOP_STORAGE_KEYS = {
  openTabs: 'echoflow-code-open-tabs',
  sessionRuntime: 'echoflow-code-session-runtime',
  theme: 'echoflow-code-theme',
  followSystemTheme: 'echoflow-code-follow-system-theme',
  lightTheme: 'echoflow-code-light-theme',
  darkTheme: 'echoflow-code-dark-theme',
  themePreferences: 'echoflow-code-theme-preferences',
  locale: 'echoflow-code-locale',
  activeSettingsTab: 'echoflow-code-active-settings-tab',
  sidebarWidth: 'echoflow-code-sidebar-width',
  appZoom: 'echoflow-code-app-zoom',
  chatAppearance: 'echoflow-code-chat-appearance',
  openTargetPreferences: 'echoflow-code-open-target-preferences',
  workspace: 'echoflow-code.workspace',
} as const

export const INTERMEDIATE_DESKTOP_STORAGE_KEY_LIST = Object.values(INTERMEDIATE_DESKTOP_STORAGE_KEYS)

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_DESKTOP_STORAGE_KEYS = LEGACY_STORAGE_KEYS

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_MOBILE_STORAGE_KEYS = {
  hosts: 'cc-haha.hosts',
  hostCredentialPrefix: 'cc-haha.host.',
  hostCredential: (id: string): string => `cc-haha.host.${id}`,
  preferences: 'cc-haha.mobile.preferences',
  recentSkills: 'cc-haha.mobile.recent-skills',
  pushProofPrefix: 'cc-haha.push.',
  pushProof: (hostId: string): string => `cc-haha.push.${hostId}`,
  pushPullTokenPrefix: 'cc-haha.pushPullToken.',
  pushPullToken: (hostId: string): string => `cc-haha.pushPullToken.${hostId}`,
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_SESSION_PARTITIONS = {
  workspaceBrowser: 'persist:cc-haha-browser-app',
  workspaceBrowserIntermediate: 'persist:echoflow-code-browser-app',
  previewPrefix: 'cc-haha-preview-',
  pet: 'cc-haha-pet',
  p2p: 'cc-haha-p2p',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_NOTIFICATION_CHANNELS = {
  default: 'cc-haha',
  decisions: 'cc-haha-decisions',
  completed: 'cc-haha-completed',
  errors: 'cc-haha-errors',
  duty: 'cc-haha-duty',
} as const
export const LEGACY_NOTIFICATION_CHANNEL_LIST = Object.values(LEGACY_NOTIFICATION_CHANNELS)

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_PERSISTED_TAGS = {
  threadIdNamespace: 'cc-haha',
  taskNotificationEntry: 'cc-haha-task-notification',
  taskNotificationEntryPrevious: 'echoflow-code-task-notification',
  providerSource: 'cc-haha-provider',
  geminiThoughtSignaturePrefix: 'cc-haha:gemini-thought-signature:v1:',
  openaiReasoningEnvelopePrefix: 'cc-haha:openai-reasoning:v1:',
  fingerprintTagPrefix: 'cc-haha:',
  mobileArtifactMarker: 'cc-haha-mobile',
  pushCategoryTool: 'cchahaTool',
  pushCategoryDecision: 'cchahaDecision',
  pushCategoryResult: 'cchahaResult',
  taskActivityName: 'CCHahaTaskActivity',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_TASK_NOTIFICATION_ENTRY_TYPES = [
  LEGACY_PERSISTED_TAGS.taskNotificationEntry,
  LEGACY_PERSISTED_TAGS.taskNotificationEntryPrevious,
] as const
export const LEGACY_PROVIDER_SOURCE_TAGS = [LEGACY_PERSISTED_TAGS.providerSource] as const
export const LEGACY_GEMINI_THOUGHT_SIGNATURE_PREFIXES = [LEGACY_PERSISTED_TAGS.geminiThoughtSignaturePrefix] as const
export const LEGACY_OPENAI_REASONING_ENVELOPE_PREFIXES = [
  LEGACY_PERSISTED_TAGS.openaiReasoningEnvelopePrefix,
  'echoflow-code:openai-reasoning:v1:',
] as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_SIDECAR_NAMES = [
  'claude-sidecar',
  'claude-sidecar.exe',
] as const
export const LEGACY_SIDECAR_PREFIX = 'claude-sidecar'
export function legacySidecarFileNames(targetTriple?: string): string[] {
  return targetTriple
    ? [`claude-sidecar-${targetTriple}`, `claude-sidecar-${targetTriple}.exe`]
    : [...LEGACY_SIDECAR_NAMES]
}
// Legacy compatibility only — scheduled for future removal.
export const LEGACY_CLI_BINARIES = ['claude-haha', 'claude-haha.exe', 'claude-haha.cmd', 'bin/claude-haha'] as const
export const LEGACY_LAUNCHER_NAMES = ['claude-haha', 'claude-haha.exe'] as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_COMPUTER_USE_APP_NAMES = ['cc-haha-computer-use.app'] as const
export const LEGACY_COMPUTER_USE_EXECUTABLE_NAMES = ['cc-haha-computer-use'] as const
export const LEGACY_COMPUTER_USE_BUNDLE_NAMES = ['cu-helper_cc-haha-computer-use.bundle'] as const
export function legacyComputerUseHelperRelPaths(): string[] {
  return ['cc-haha-computer-use.app/Contents/MacOS/cc-haha-computer-use']
}

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_UPSTREAM = {
  repoSlug: 'NanmiCoder/cc-haha',
  repoUrl: 'https://github.com/NanmiCoder/cc-haha',
  repoContentsUrl: 'https://github.com/NanmiCoder/cc-haha/blob/main/src/app.ts',
  repoIssue1145Url: 'https://github.com/NanmiCoder/cc-haha/issues/1145',
  repoIssue1146Ref: 'NanmiCoder/cc-haha#1146',
  brandSlug: 'cc-haha',
  brandName: 'Claude Code Haha',
  brandAppDirName: 'Claude Code Haha.app',
  brandPackageName: 'claude-code-haha',
  brandEnvPrefix: 'CC_HAHA_',
  brandDomain: 'cchaha.ai',
  legacyDesktopDefaults: {
    displayName: 'cc-haha',
    subtitle: 'github.com/NanmiCoder/cc-haha',
  },
  legacyDesktopLabel: 'cc-haha desktop UI preferences',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_GLOBAL_NAMES = {
  memoryStorage: '__CC_HAHA_MEMORY_STORAGE__',
  bootstrapped: '__CC_HAHA_BOOTSTRAPPED__',
  showStartupError: '__CC_HAHA_SHOW_STARTUP_ERROR__',
  terminalEnvStart: '__CC_HAHA_TERMINAL_ENV_START__',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_CU_HELPER_IDENTIFIERS = {
  helperBundleId: 'dev.cchaha.cu-helper',
  sidecarSigningId: 'com.claude-code-haha.desktop.sidecar',
  hostBundleId: 'com.claude-code-haha.desktop',
} as const

export const CURRENT_CU_HELPER_IDENTIFIERS = {
  helperBundleId: 'com.echoflow.agentmates.computer-use',
  sidecarSigningId: 'com.echoflow.agentmates.sidecar',
  hostBundleId: 'com.echoflow.agentmates.desktop',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_ANDROID_DUTY = {
  moduleName: 'CCHahaDuty',
  packageName: 'app.cchaha.duty',
  prefsName: 'cchaha_duty',
  keyAlias: 'cchaha_duty_config',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_MISCELLANEOUS_LITERALS = {
  whatsappBrowserTuple: ['cc-haha', 'desktop', '1.0'] as const,
  installerProcessCsv: 'cc-haha-processes.csv',
  nodePtyManifest: '.cc-haha-node-pty-manifest.json',
  mobileCacheExportDir: 'cc-haha-exports',
} as const

/**
 * Read a product-prefixed environment variable by suffix.
 * Precedence: ECHOFLOW_* (current write target) -> AGENTMATES_* -> CC_HAHA_*.
 * An explicit empty value is skipped so an empty legacy export cannot mask a set value.
 */
export function readLegacyProductEnv(
  suffix: string,
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {},
  currentPrefix = 'ECHOFLOW_',
): string | undefined {
  for (const prefix of [currentPrefix, ...INTERMEDIATE_ENV_PREFIXES, ...LEGACY_ENV_PREFIXES]) {
    const value = env[`${prefix}${suffix}`]
    if (value !== undefined && value !== '') return value
  }
  return undefined
}

/** Alias used by non-Node callers (Electron smoke scripts, shell wrappers, tests). */
export const readLegacyEnv = readLegacyProductEnv

/** Return the legacy env name for a suffix, e.g. `legacyEnvName('LOCAL_INDEX')`. */
export function legacyEnvName(suffix: string): string {
  return `${LEGACY_ENV_PREFIXES[0]}${suffix}`
}

export function currentEnvName(suffix: string, currentPrefix = 'ECHOFLOW_'): string {
  return `${currentPrefix}${suffix}`
}

/** All accepted names for a suffix (current first, then intermediate and legacy) for strip/scrub lists. */
export function envNamesWithLegacy(suffix: string, currentPrefix = 'ECHOFLOW_'): string[] {
  return [currentPrefix, ...INTERMEDIATE_ENV_PREFIXES, ...LEGACY_ENV_PREFIXES].map(prefix => `${prefix}${suffix}`)
}

/** Read a suffixed env var from any env-like map with current + legacy fallback. */
export function readEnvWithLegacy(
  env: Record<string, string | undefined>,
  suffix: string,
  currentPrefix = 'ECHOFLOW_',
): string | undefined {
  return readLegacyProductEnv(suffix, env, currentPrefix)
}

/** Set a suffixed env var on a mutable env object under the current name and clear legacy duplicates. */
export function setEnvWithLegacyCleanup(
  env: Record<string, string | undefined>,
  suffix: string,
  value: string,
  currentPrefix = 'ECHOFLOW_',
): void {
  env[`${currentPrefix}${suffix}`] = value
  for (const prefix of [...INTERMEDIATE_ENV_PREFIXES, ...LEGACY_ENV_PREFIXES]) {
    delete env[`${prefix}${suffix}`]
  }
}

/** Delete a suffixed env var under current and all legacy prefixes. */
export function deleteEnvWithLegacy(
  env: Record<string, string | undefined>,
  suffix: string,
  currentPrefix = 'ECHOFLOW_',
): void {
  for (const prefix of [currentPrefix, ...INTERMEDIATE_ENV_PREFIXES, ...LEGACY_ENV_PREFIXES]) {
    delete env[`${prefix}${suffix}`]
  }
}

/** Build an env fragment for child processes using the current prefix only. */
export function envWithCurrentPrefix(suffix: string, value: string | undefined, currentPrefix = 'ECHOFLOW_'): Record<string, string> {
  return value === undefined ? {} : { [`${currentPrefix}${suffix}`]: value }
}

/** Prefix match helper for iterating over env objects without embedding `CC_HAHA_`. */
export function isLegacyEnvKey(key: string): boolean {
  return LEGACY_ENV_PREFIXES.some(prefix => key.startsWith(prefix))
}

/** Replace legacy env keys with their current `ECHOFLOW_` equivalents in a plain map (no overwrite of existing keys). */
export function migrateLegacyEnvRecord(
  env: Record<string, string | undefined>,
  currentPrefix = 'ECHOFLOW_',
): Record<string, string | undefined> {
  const next = { ...env }
  for (const key of Object.keys(next)) {
    const legacyPrefix = LEGACY_ENV_PREFIXES.find(prefix => key.startsWith(prefix))
    if (!legacyPrefix) continue
    const suffix = key.slice(legacyPrefix.length)
    const currentKey = `${currentPrefix}${suffix}`
    if (next[currentKey] === undefined || next[currentKey] === '') {
      const value = next[key]
      if (value !== undefined) next[currentKey] = value
    }
    delete next[key]
  }
  return next
}

/** Copy a legacy storage key into the current key only when the current key is absent. Returns true when copied. */
export function copyLegacyStorageValue(
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void },
  legacyKey: string,
  currentKey: string,
): boolean {
  try {
    if (storage.getItem(currentKey) !== null) return false
    const value = storage.getItem(legacyKey)
    if (value === null) return false
    storage.setItem(currentKey, value)
    return true
  } catch {
    return false
  }
}

/** Legacy key candidates for a current desktop storage key, ordered newest-first. */
export function getLegacyDesktopStorageKeys(currentKey: string): string[] {
  return [...(LEGACY_DESKTOP_STORAGE_SOURCE_MAP[currentKey] ?? [])]
}

/** Type-level legacy env name for `${string}` suffixes (does not embed the literal prefix in TS source). */
export type LegacyEnvName<S extends string = string> = `CC_HAHA_${S}`

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_FINGERPRINT_PREFIXES = {
  scheduledRun: 'cc-haha-scheduled-run-fingerprint:v1:',
  source: 'cc-haha-source-fingerprint:v2:',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_INTERNAL_HEADERS = {
  outputBudgetSource: 'x-cc-haha-output-budget-source',
  openaiCodexStream: 'x-cc-haha-openai-codex-stream',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_GOAL_HOOK_MARKERS = ['<cc-haha-goal-hook>', '<echoflow-code-goal-hook>'] as const
export const CURRENT_GOAL_HOOK_MARKER = '<agentmates-goal-hook>'

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_CU_PROTOCOL_VERSIONS = ['CCHahaComputerUseIPC-2'] as const
export const LEGACY_CU_INPUT_TAG_HEX_FALLBACK = 0x43434841

export const LEGACY_IM_OAUTH_SOURCES = {
  default: 'claude-code-haha',
  wechatPrefix: 'claude-code-haha-wechat',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_QR_SOURCES = ['claude-code-haha'] as const
export const LEGACY_WHATSAPP_BROWSER = ['cc-haha', 'desktop', '1.0'] as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_MIGRATION_PROCESS_PATTERNS = [
  'cc-haha',
  'claude-haha',
  'claude-sidecar',
  'com.claude-code-haha',
] as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_STORAGE_KEY_PREFIXES = {
  mobileHostCredential: 'cc-haha.host.',
  mobilePushProof: 'cc-haha.push.',
  mobilePushPullToken: 'cc-haha.pushPullToken.',
} as const

// Legacy compatibility only — scheduled for future removal.
export const CURRENT_NOTIFICATION_CHANNELS = {
  decisions: 'agentmates-decisions',
  completed: 'agentmates-completed',
  errors: 'agentmates-errors',
  duty: 'agentmates-duty',
} as const

// Legacy compatibility only — scheduled for future removal.
export const CURRENT_PUSH_CATEGORIES = {
  tool: 'agentmatesTool',
  decision: 'agentmatesDecision',
  result: 'agentmatesResult',
} as const
export const LEGACY_PUSH_CATEGORY_ALIASES: Record<string, string> = {
  [LEGACY_PERSISTED_TAGS.pushCategoryTool]: CURRENT_PUSH_CATEGORIES.tool,
  [LEGACY_PERSISTED_TAGS.pushCategoryDecision]: CURRENT_PUSH_CATEGORIES.decision,
  [LEGACY_PERSISTED_TAGS.pushCategoryResult]: CURRENT_PUSH_CATEGORIES.result,
}

// Legacy compatibility only — scheduled for future removal.
export const CURRENT_TASK_ACTIVITY_NAME = 'AgentMatesTaskActivity'

// Legacy compatibility only — scheduled for future removal.
export const CURRENT_DESKTOP_PERSISTENCE = {
  versionKey: 'agentmates.persistence.schemaVersion',
  legacyCopiedPrefix: 'agentmates.persistence.legacyCopied.',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_DESKTOP_STORAGE_SOURCE_MAP: Record<string, readonly string[]> = {
  'agentmates-open-tabs': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.openTabs, LEGACY_STORAGE_KEY_MAP.openTabs],
  'agentmates-session-runtime': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.sessionRuntime, LEGACY_STORAGE_KEY_MAP.sessionRuntime],
  'agentmates-theme': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.theme, LEGACY_STORAGE_KEY_MAP.theme],
  'agentmates-follow-system-theme': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.followSystemTheme, LEGACY_STORAGE_KEY_MAP.followSystemTheme],
  'agentmates-light-theme': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.lightTheme, LEGACY_STORAGE_KEY_MAP.lightTheme],
  'agentmates-dark-theme': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.darkTheme, LEGACY_STORAGE_KEY_MAP.darkTheme],
  'agentmates-theme-preferences': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.themePreferences, 'cc-haha-theme-preferences'],
  'agentmates-locale': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.locale, LEGACY_STORAGE_KEY_MAP.locale],
  'agentmates-active-settings-tab': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.activeSettingsTab, LEGACY_STORAGE_KEY_MAP.activeSettingsTab],
  'agentmates-sidebar-width': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.sidebarWidth, LEGACY_STORAGE_KEY_MAP.sidebarWidth],
  'agentmates-app-zoom': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.appZoom, LEGACY_STORAGE_KEY_MAP.appZoom],
  'agentmates-ui-zoom': [LEGACY_STORAGE_KEY_MAP.uiZoom],
  'agentmates-chat-appearance': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.chatAppearance, LEGACY_STORAGE_KEY_MAP.chatAppearance],
  'agentmates-open-target-preferences': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.openTargetPreferences, LEGACY_STORAGE_KEY_MAP.openTargetPreferences],
  'agentmates-prevent-sleep-while-running': [LEGACY_STORAGE_KEY_MAP.preventSleep],
  'agentmates-tab-behavior': ['cc-haha-tab-behavior'],
  'agentmates-recent-skills': ['cc-haha-recent-skills'],
  'agentmates-agent-teams-notice': ['cc-haha-agent-teams-notice'],
  'agentmates-voice-input-device': ['cc-haha-voice-input-device'],
  'agentmates-voice-input-shortcut': ['cc-haha-voice-input-shortcut'],
  'agentmates-trajectory-detail-width': ['cc-haha-trajectory-detail-width'],
  'agentmates-magpie-banner-dismissed': ['cc-haha-magpie-banner-dismissed'],
  'agentmates-selection-menu-placement': ['cc-haha-selection-menu-placement'],
  'agentmates-dismissed-update-version': ['cc-haha-dismissed-update-version'],
  'agentmates-market-disclaimer-dismissed': ['cc-haha-market-disclaimer-dismissed'],
  'agentmates-sidebar-project-order': ['cc-haha-sidebar-project-order'],
  'agentmates-sidebar-pinned-projects': ['cc-haha-sidebar-pinned-projects'],
  'agentmates-sidebar-hidden-projects': ['cc-haha-sidebar-hidden-projects'],
  'agentmates-sidebar-collapsed-projects': ['cc-haha-sidebar-collapsed-projects'],
  'agentmates-sidebar-project-organization': ['cc-haha-sidebar-project-organization'],
  'agentmates-sidebar-project-sort': ['cc-haha-sidebar-project-sort'],
  'agentmates.notifiedDesktopTaskRuns.v1': ['cc-haha.notifiedDesktopTaskRuns.v1'],
  'agentmates.scheduledTaskNotificationScan.v1': ['cc-haha.scheduledTaskNotificationScan.v1'],
  'agentmates-h5-server-url': [LEGACY_STORAGE_KEY_MAP.h5ServerUrl],
  'agentmates-h5-token': [LEGACY_STORAGE_KEY_MAP.h5Token],
  'agentmates.workspace': [INTERMEDIATE_DESKTOP_STORAGE_KEYS.workspace, 'cc-haha.workspace'],
}

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_PERSISTENCE_VERSION_KEYS = [LEGACY_STORAGE_KEY_MAP.persistenceVersion] as const
export const LEGACY_H5_MARKER_APPS = ['cc-haha-mobile'] as const
export const LEGACY_MOBILE_H5_STORAGE = {
  handoff: 'cc-haha-mobile-h5-handoff',
} as const

// Additional legacy env suffixes referenced by smoke/launcher callers via legacyEnvName.
export const LEGACY_ENV_SUFFIXES = {
  LOCAL_ACCESS_TOKEN: 'LOCAL_ACCESS_TOKEN',
  LOCAL_INDEX: 'LOCAL_INDEX',
} as const

// Legacy compatibility only — scheduled for future removal.
export const LEGACY_DESKTOP_KEYS_BY_SUFFIX: Record<string, string> = {
  'open-tabs': LEGACY_STORAGE_KEY_MAP.openTabs,
  'session-runtime': LEGACY_STORAGE_KEY_MAP.sessionRuntime,
  'theme': LEGACY_STORAGE_KEY_MAP.theme,
  'follow-system-theme': LEGACY_STORAGE_KEY_MAP.followSystemTheme,
  'light-theme': LEGACY_STORAGE_KEY_MAP.lightTheme,
  'dark-theme': LEGACY_STORAGE_KEY_MAP.darkTheme,
  'theme-preferences': 'cc-haha-theme-preferences',
  'locale': LEGACY_STORAGE_KEY_MAP.locale,
  'sidebar-width': LEGACY_STORAGE_KEY_MAP.sidebarWidth,
  'app-zoom': LEGACY_STORAGE_KEY_MAP.appZoom,
  'ui-zoom': LEGACY_STORAGE_KEY_MAP.uiZoom,
  'chat-appearance': LEGACY_STORAGE_KEY_MAP.chatAppearance,
  'open-target-preferences': LEGACY_STORAGE_KEY_MAP.openTargetPreferences,
  'prevent-sleep-while-running': LEGACY_STORAGE_KEY_MAP.preventSleep,
  'tab-behavior': 'cc-haha-tab-behavior',
  'workspace': 'cc-haha.workspace',
}
