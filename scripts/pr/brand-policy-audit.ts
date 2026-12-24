#!/usr/bin/env bun

/**
 * Unified brand regression gate for EchoFlow AgentMates.
 *
 * Source of truth: brand/product.json.
 * Legacy literals live in src/shared/brandCompatibility.ts; outside that module,
 * retired brand strings only exist in explicit, reasoned compatibility/test
 * inventories below. Any new literal or stale exemption fails CI.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LEGACY_ANDROID_DUTY,
  LEGACY_PERSISTED_TAGS,
} from '../../src/shared/brandCompatibility'
import {
  LEGACY_DESKTOP_PACKAGE_TEST_ALLOWLIST,
  LEGACY_DISPLAY_NAME_TEST_ALLOWLIST,
  RETIRED_BRAND_TEST_ALLOWLIST,
} from './brand-policy-allowlist'

export type BrandRuleId = 'retired-cc-haha' | 'legacy-desktop-package' | 'legacy-display-name'

export type BrandRule = {
  id: BrandRuleId
  pattern: RegExp
}

export const BRAND_RULES: BrandRule[] = [
  {
    id: 'retired-cc-haha',
    pattern: /cc[-_]haha|cchaha|claude(?:[ -]code)?[ -]haha|claude-sidecar/i,
  },
  {
    id: 'legacy-desktop-package',
    pattern: /claude-code-desktop|claude-code-local/i,
  },
  {
    id: 'legacy-display-name',
    pattern: /EchoFlow Code|EchoFlow-ClaudeCode/,
  },
]

/** The single TypeScript module that owns runtime legacy literals. */
export const COMPATIBILITY_MODULE = 'src/shared/brandCompatibility.ts'

export type PathAllowance = { path: string; reason: string }
export type SnippetAllowance = { path: string; rule: BrandRuleId; match: string; reason: string }

/** Generated from brand/product.json; only carry fields present in that source. */
const GENERATED_IDENTITY_PATHS = [
  'src/utils/productIdentity.generated.ts',
  'desktop/src/lib/productIdentity.generated.ts',
  'mobile/src/config/productIdentity.generated.ts',
  'src/shared/brandIdentity.generated.ts',
] as const

const GENERATED_SNIPPET_ALLOWLIST: SnippetAllowance[] = [
  { path: 'brand/product.json', rule: 'legacy-desktop-package', match: 'claude-code-desktop', reason: 'legacyDesktopPackageNames source field.' },
  { path: 'brand/product.json', rule: 'legacy-display-name', match: 'EchoFlow Code', reason: 'Frozen storageName / legacyDesktopNames source field.' },
  { path: 'brand/product.json', rule: 'legacy-display-name', match: 'EchoFlow-ClaudeCode', reason: 'legacyRepoUrls source field.' },
  { path: 'desktop/build/product-identity.generated.nsh', rule: 'retired-cc-haha', match: 'CC_HAHA_', reason: 'Generated from LEGACY_ENV_NAMES.' },
  { path: 'desktop/build/product-identity.generated.nsh', rule: 'retired-cc-haha', match: 'claude-sidecar', reason: 'Generated from LEGACY_SIDECAR_PREFIX.' },
  { path: 'desktop/build/product-identity.generated.nsh', rule: 'legacy-desktop-package', match: 'claude-code-desktop', reason: 'Generated from legacyDesktopPackageNames.' },
  { path: 'desktop/build/product-identity.generated.nsh', rule: 'legacy-display-name', match: 'EchoFlow Code', reason: 'Generated from storageName / legacyDesktopNames.' },
  ...GENERATED_IDENTITY_PATHS.filter(file => file.endsWith('productIdentity.generated.ts') || file.endsWith('brandIdentity.generated.ts')).flatMap(file => [
    { path: file, rule: 'legacy-desktop-package' as const, match: 'claude-code-desktop', reason: 'Generated from legacyDesktopPackageNames.' },
    { path: file, rule: 'legacy-display-name' as const, match: 'EchoFlow Code', reason: 'Generated from storageName / legacyDesktopNames.' },
    { path: file, rule: 'legacy-display-name' as const, match: 'EchoFlow-ClaudeCode', reason: 'Generated from legacyRepoUrls.' },
  ]),
]

/**
 * Non-test files that cannot import the TypeScript compatibility module
 * (native Swift/Rust/Kotlin/PS1, pre-bundle inline HTML) or policy definitions.
 * Reason is specific; native mirror values are cross-checked below.
 */
export const NON_TEST_COMPAT_ALLOWLIST: Readonly<Record<string, string>> = {
  'desktop/index.html':
    'Pre-bundle inline startup script cannot import TS ESM; legacy localStorage fallbacks are cross-checked against brandCompatibility.',
  'desktop/build/recover-legacy-install-data.ps1':
    'PowerShell recovery helper checks legacy profile directories, staging prefixes and CC_HAHA_APP_PORTABLE_DIR.',
  'desktop/scripts/windows-installer-smoke.ps1':
    'Installer smoke isolates legacy CC_HAHA_APP_PORTABLE_DIR so legacy state does not leak into fixtures.',
  'desktop/src-tauri/src/lib.rs': 'Rust launcher falls back to CC_HAHA_APP_PORTABLE_DIR.',
  'desktop/src-tauri/src/main.rs': 'Rust portable check falls back to legacy macOS bundle id container.',
  'native/cu-helper/Info.plist': 'Frozen macOS TCC helper bundle identifier (changing it drops Accessibility grants).',
  'native/cu-helper/build.sh': 'Frozen macOS TCC helper bundle identifier default (TCC identity).',
  'native/cu-helper/Sources/cu-helper/ClientAttestation.swift':
    'Frozen macOS TCC helper and sidecar code-signing identifiers.',
  'mobile/modules/agentmates-duty/android/src/main/java/app/agentmates/duty/DutyStore.kt':
    'Android Keystore EncryptedSharedPreferences names cannot change without losing saved host credentials.',
  'mobile/modules/agentmates-duty/android/src/main/java/app/agentmates/duty/DutyService.kt':
    'Foreground service accepts notification categories emitted by pre-AgentMates desktop builds.',
  'runtime/win_helper.py': 'Windows helper accepts legacy CC_HAHA_COMPUTER_USE_INPUT_TAG from older desktop hosts.',
  'runtime/win_cursor_badge.py': 'Windows cursor overlay accepts legacy CC_HAHA_COMPUTER_USE_INPUT_TAG from older desktop hosts.',
  'runtime/test_helpers.py': 'Python contract tests assert both current and legacy input-tag env names.',
  'scripts/harness-audit.js': 'Policy script defines the retired-brand residue regexes themselves.',
  'scripts/pr/release-surface-audit.ts': 'Release surface audit defines forbidden legacy release asset tokens.',
  'scripts/pr/upstream-content-audit.ts': 'Upstream content audit defines forbidden legacy identity regexes and URLs.',
}

const EXACT_SNIPPET_ALLOWLIST: SnippetAllowance[] = [
  ...GENERATED_SNIPPET_ALLOWLIST,
  {
    path: 'site/src/pages/home/HomePage.tsx',
    rule: 'retired-cc-haha',
    match: 'cdn.zizhi1.com/cc-haha/',
    reason: 'Real hosted Qiniu CDN path; renaming it without re-uploading breaks the product film.',
  },
  {
    path: 'site/src/pages/home/assets/WANDOR.md',
    rule: 'retired-cc-haha',
    match: '`cc-haha/site/`',
    reason: 'Documents the exact hosted Qiniu CDN object prefix for the film.',
  },
  {
    path: 'desktop/src-tauri/tauri.conf.json',
    rule: 'legacy-display-name',
    match: 'EchoFlow-ClaudeCode',
    reason: 'Tauri updater keeps legacy repo releases endpoint as a fallback for pre-rename clients.',
  },
  {
    path: 'docs/start/privacy.md',
    rule: 'retired-cc-haha',
    match: '`Claude Code Haha`',
    reason: 'Tells users upgrading from old releases which legacy data directory names to verify before deleting.',
  },
  {
    path: 'docs/en/start/privacy.md',
    rule: 'retired-cc-haha',
    match: '`Claude Code Haha`',
    reason: 'Tells users upgrading from old releases which legacy data directory names to verify before deleting.',
  },
  {
    path: 'docs/start/troubleshooting.md',
    rule: 'retired-cc-haha',
    match: '`Claude Code Haha`',
    reason: 'Tells users which legacy task-manager process name an older installed build may still show.',
  },
  {
    path: 'docs/en/start/troubleshooting.md',
    rule: 'retired-cc-haha',
    match: '`Claude Code Haha`',
    reason: 'Tells users which legacy task-manager process name an older installed build may still show.',
  },
  {
    path: 'scripts/generate-brand-assets.ts',
    rule: 'legacy-display-name',
    match: 'EchoFlow Code',
    reason: 'Regex matches and replaces legacy wordmark text in the source SVG.',
  },
  {
    path: 'src/services/connectors/fixtures/releasedConnector.ts',
    rule: 'legacy-display-name',
    match: "name: 'EchoFlow Code'",
    reason: 'Frozen pre-rename connector fixture verifies unknown/legacy fields survive round-trip.',
  },
  ...['docs/cli/env.md', 'docs/en/cli/env.md'].flatMap(file => [
    { path: file, rule: 'retired-cc-haha' as const, match: 'CC_HAHA_TRACE_DIR', reason: 'Documents legacy env alias still accepted by readLegacyProductEnv.' },
    ...(file.startsWith('docs/en/') ? [{ path: file, rule: 'retired-cc-haha' as const, match: '`cc-haha` paths', reason: 'Documents that legacy directory is a migration input only.' }] : [{ path: file, rule: 'retired-cc-haha' as const, match: '`cc-haha` 路径', reason: 'Documents that legacy directory is a migration input only.' }]),
  ]),
  ...['docs/desktop/settings.md', 'docs/en/desktop/settings.md'].flatMap(file => [
    { path: file, rule: 'retired-cc-haha' as const, match: 'CC_HAHA_TRACE_DIR', reason: 'Documents legacy env alias still accepted by readLegacyProductEnv.' },
    { path: file, rule: 'retired-cc-haha' as const, match: '`cc-haha/traces`', reason: 'Documents the pre-v0.8 trace directory for upgrade guidance.' },
  ]),
]

const TEST_ALLOWLISTS: Record<BrandRuleId, Readonly<Record<string, string>>> = {
  'retired-cc-haha': RETIRED_BRAND_TEST_ALLOWLIST,
  'legacy-desktop-package': LEGACY_DESKTOP_PACKAGE_TEST_ALLOWLIST,
  'legacy-display-name': LEGACY_DISPLAY_NAME_TEST_ALLOWLIST,
}

const EXCLUDED_DIRS = new Set([
  '.git',
  '.claude',
  'node_modules',
  'artifacts',
  'coverage',
  'dist',
  'target',
  'release-notes',
  '.agents',
])

const EXCLUDED_PREFIXES = [
  'native/agent-desktop/',
  'desktop/src-tauri/binaries/',
  'site/src/generated/',
  'docs/_internal/',
  'docs/en/_internal/',
]

const EXCLUDED_FILES = new Set([
  'LICENSE',
  'THIRD_PARTY_LICENSES.md',
  'bun.lock',
  'package-lock.json',
  'site/package-lock.json',
  COMPATIBILITY_MODULE,
  'scripts/pr/brand-policy-audit.ts',
  'scripts/pr/brand-policy-allowlist.ts',
  'scripts/pr/brand-policy-audit.test.ts',
])

const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.jsonc', '.md', '.mdx',
  '.yml', '.yaml', '.html', '.css', '.nsh', '.ps1', '.psm1', '.rs', '.toml', '.sh',
  '.bash', '.py', '.swift', '.kt', '.kts', '.java', '.xml', '.plist', '.conf', '.txt',
  '.svg', '.entitlements', '.cfg', '.ini',
])

export type BrandInputFile = { path: string; content: string }
export type BrandAuditResult = { errors: string[]; checkedFiles: number }

export function isTestPath(relativePath: string): boolean {
  return /(\.test\.[cm]?[jt]sx?$|\.spec\.[cm]?[jt]sx?$|\/__tests__\/|\/Tests\/)/.test(relativePath)
}

function isScannablePath(relativePath: string): boolean {
  if (EXCLUDED_FILES.has(relativePath)) return false
  if (EXCLUDED_PREFIXES.some(prefix => relativePath.startsWith(prefix))) return false
  if (relativePath.split('/').some(segment => EXCLUDED_DIRS.has(segment))) return false
  if (relativePath.endsWith('.lock') || relativePath.endsWith('.lockb')) return false
  const ext = path.posix.extname(relativePath).toLowerCase()
  return TEXT_EXTENSIONS.has(ext) || !ext
}

export function collectBrandFiles(root: string): BrandInputFile[] {
  const files: BrandInputFile[] = []
  const stack = [root]
  while (stack.length > 0) {
    const current = stack.pop()!
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      const relative = path.relative(root, full).split(path.sep).join('/')
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIRS.has(entry.name)) stack.push(full)
        continue
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue
      if (!isScannablePath(relative)) continue
      try {
        const stat = statSync(full)
        if (stat.size > 2 * 1024 * 1024) continue
        const content = readFileSync(full, 'utf8')
        if (content.includes('\u0000')) continue
        files.push({ path: relative, content })
      } catch {
        // Unreadable non-source artefacts (e.g. broken symlinks) are skipped.
      }
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

function checkPackageScopes(root: string): string[] {
  const errors: string[] = []
  let identity: { npmScope: string; packages: Record<string, string> }
  try {
    identity = JSON.parse(readFileSync(path.join(root, 'brand/product.json'), 'utf8'))
  } catch (error) {
    return [`brand/product.json: unable to read brand identity (${error instanceof Error ? error.message : String(error)})`]
  }
  const mapping: Array<[string, string]> = [
    ['package.json', 'root'],
    ['desktop/package.json', 'desktop'],
    ['mobile/package.json', 'mobile'],
    ['adapters/package.json', 'adapters'],
    ['site/package.json', 'site'],
  ]
  for (const [file, key] of mapping) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(root, file), 'utf8'))
      const expected = identity.packages[key]
      if (typeof pkg.name !== 'string' || !pkg.name.startsWith(`${identity.npmScope}/`)) {
        errors.push(`${file}: package name "${pkg.name}" must use scope ${identity.npmScope}`)
      } else if (pkg.name !== expected) {
        errors.push(`${file}: package name "${pkg.name}" does not match brand/product.json (${expected})`)
      }
    } catch (error) {
      errors.push(`${file}: unable to read package.json (${error instanceof Error ? error.message : String(error)})`)
    }
  }
  return errors
}

/**
 * Verify native files that cannot import brandCompatibility.ts stay byte-for-byte
 * aligned with the legacy constants they mirror.
 */
export function checkNativeCompatibilityMirrors(root: string): string[] {
  const errors: string[] = []
  const expectations: Array<{ file: string; tokens: string[] }> = [
    {
      file: 'mobile/modules/agentmates-duty/android/src/main/java/app/agentmates/duty/DutyStore.kt',
      tokens: [
        `"${LEGACY_ANDROID_DUTY.prefsName}"`,
        `"${LEGACY_ANDROID_DUTY.keyAlias}"`,
      ],
    },
    {
      file: 'mobile/modules/agentmates-duty/android/src/main/java/app/agentmates/duty/DutyService.kt',
      tokens: [
        `"${LEGACY_PERSISTED_TAGS.pushCategoryTool}"`,
        `"${LEGACY_PERSISTED_TAGS.pushCategoryResult}"`,
      ],
    },
  ]
  for (const { file, tokens } of expectations) {
    const full = path.join(root, file)
    if (!existsSync(full)) {
      errors.push(`${file}: expected native compatibility mirror is missing`)
      continue
    }
    const content = readFileSync(full, 'utf8')
    for (const token of tokens) {
      if (!content.includes(token)) {
        errors.push(`${file}: native compatibility constant missing ${token} (must match src/shared/brandCompatibility.ts)`)
      }
    }
  }
  return errors
}

export function auditBrandPolicy(
  files: BrandInputFile[],
  options: { root?: string; validateAllowlists?: boolean } = {},
): BrandAuditResult {
  const errors: string[] = []
  const snippetHits = new Set<number>()
  const testHits: Record<BrandRuleId, Set<string>> = {
    'retired-cc-haha': new Set(),
    'legacy-desktop-package': new Set(),
    'legacy-display-name': new Set(),
  }

  const fileMap = new Map(files.map(file => [file.path, file]))

  for (const file of files) {
    if (!isScannablePath(file.path) || file.path === COMPATIBILITY_MODULE) continue
    const lines = file.content.split(/\r?\n/)
    const testPath = isTestPath(file.path)
    const nonTestAllowedReason = NON_TEST_COMPAT_ALLOWLIST[file.path]

    for (const rule of BRAND_RULES) {
      if (testPath && TEST_ALLOWLISTS[rule.id][file.path]) continue

      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]!
        rule.pattern.lastIndex = 0
        if (!rule.pattern.test(line)) continue

        if (!testPath && nonTestAllowedReason) break

        const snippets = EXACT_SNIPPET_ALLOWLIST.filter(
          entry => entry.path === file.path && entry.rule === rule.id && line.includes(entry.match),
        )
        if (snippets.length > 0) {
          for (const snippet of snippets) {
            snippetHits.add(EXACT_SNIPPET_ALLOWLIST.indexOf(snippet))
          }
          continue
        }
        errors.push(`${file.path}:${index + 1}: ${rule.id}: ${line.trim().slice(0, 200)}`)
      }

      if (!testPath && nonTestAllowedReason) {
        // File-level native/installer exemption must still correspond to a real hit for at least one rule.
      }
    }
  }

  for (const file of files) {
    if (!isScannablePath(file.path) || file.path === COMPATIBILITY_MODULE) continue
    for (const rule of BRAND_RULES) {
      if (TEST_ALLOWLISTS[rule.id][file.path]) {
        rule.pattern.lastIndex = 0
        if (rule.pattern.test(file.content)) testHits[rule.id].add(file.path)
      }
    }
  }

  if (options.validateAllowlists !== false) {
    for (const rule of BRAND_RULES) {
      for (const allowedPath of Object.keys(TEST_ALLOWLISTS[rule.id])) {
        if (!fileMap.has(allowedPath)) {
          errors.push(`${allowedPath}: stale ${rule.id} test allowlist entry (file not scanned)`)
        } else if (!testHits[rule.id].has(allowedPath)) {
          errors.push(`${allowedPath}: stale ${rule.id} test allowlist entry (no matching literal remains; remove the entry)`)
        }
      }
    }
    for (const [allowedPath] of Object.entries(NON_TEST_COMPAT_ALLOWLIST)) {
      const file = fileMap.get(allowedPath)
      const hasAnyHit = file && BRAND_RULES.some(rule => rule.pattern.test(file.content))
      if (!hasAnyHit) {
        errors.push(`${allowedPath}: stale non-test brand compatibility allowlist entry`)
      }
    }
    EXACT_SNIPPET_ALLOWLIST.forEach((snippet, index) => {
      if (!snippetHits.has(index)) {
        errors.push(`${snippet.path}: stale ${snippet.rule} snippet exemption (${snippet.match})`)
      }
    })
  }

  if (options.root) {
    errors.push(...checkPackageScopes(options.root))
    errors.push(...checkNativeCompatibilityMirrors(options.root))
  }

  return { errors, checkedFiles: files.length }
}

export function runBrandPolicyAudit(root: string): BrandAuditResult {
  const files = collectBrandFiles(root)
  return auditBrandPolicy(files, { root })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const result = runBrandPolicyAudit(root)
  if (result.errors.length > 0) {
    console.error(`[brand-policy] ${result.errors.length} violation(s):`)
    for (const error of result.errors) console.error(`  ${error}`)
    process.exit(1)
  }
  console.log(`[brand-policy] OK — ${result.checkedFiles} files checked; retired brand literals confined to ${COMPATIBILITY_MODULE} and listed compatibility/test inventories.`)
}
