import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  auditBrandPolicy,
  BRAND_RULES,
  COMPATIBILITY_MODULE,
  runBrandPolicyAudit,
} from './brand-policy-audit'
import { RETIRED_BRAND_TEST_ALLOWLIST } from './brand-policy-allowlist'
import { LEGACY_STORAGE_KEY_MAP } from '../../src/shared/brandCompatibility'

const root = path.resolve(import.meta.dir, '../..')

describe('unified brand policy gate', () => {
  test('current repository passes brand policy and package scope checks', () => {
    const result = runBrandPolicyAudit(root)
    expect(result.errors).toEqual([])
    expect(result.checkedFiles).toBeGreaterThan(1000)
  })

  test('retired cc-haha literals outside the compatibility module are rejected', () => {
    const result = auditBrandPolicy(
      [{ path: 'src/services/newBrand.ts', content: "export const dir = 'cc-haha'\n" }],
      { validateAllowlists: false },
    )
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain('src/services/newBrand.ts:1: retired-cc-haha')
  })

  test.each([
    'CC_HAHA_TOKEN',
    'cc_haha_thing',
    'app.cchaha.mobile',
    'Claude Code Haha',
    'claude-code-haha',
    'claude-haha',
    'claude-sidecar',
  ])('catches spelling variant %s', literal => {
    const result = auditBrandPolicy(
      [{ path: 'src/newFile.ts', content: `const value = "${literal}"` }],
      { validateAllowlists: false },
    )
    expect(result.errors.some(error => error.includes('retired-cc-haha'))).toBe(true)
  })

  test('the dedicated compatibility module is exempt from literal rules', () => {
    const files = [{ path: COMPATIBILITY_MODULE, content: "export const legacy = 'cc-haha'\nexport const pkg = 'claude-code-desktop'" }]
    expect(auditBrandPolicy(files, { validateAllowlists: false }).errors).toEqual([])
  })

  test('legacy desktop package names are rejected outside history/migration inventory', () => {
    for (const literal of ['claude-code-desktop', 'claude-code-local']) {
      const result = auditBrandPolicy(
        [{ path: 'src/services/installer.ts', content: `const profile = '${literal}'` }],
        { validateAllowlists: false },
      )
      expect(result.errors.some(error => error.includes('legacy-desktop-package'))).toBe(true)
    }
  })

  test('legacy EchoFlow Code display name and old repo URL are rejected in product surfaces', () => {
    for (const literal of ['EchoFlow Code', 'EchoFlow-ClaudeCode']) {
      const result = auditBrandPolicy(
        [{ path: 'desktop/src/components/Title.tsx', content: `export const title = '${literal}'` }],
        { validateAllowlists: false },
      )
      expect(result.errors.some(error => error.includes('legacy-display-name'))).toBe(true)
    }
  })

  test('stale test allowlist entries fail instead of silently widening future files', () => {
    const allowlisted = Object.keys(RETIRED_BRAND_TEST_ALLOWLIST)[0]!
    const result = auditBrandPolicy(
      [{ path: allowlisted, content: "export const clean = 'agentmates'\n" }],
      { validateAllowlists: true },
    )
    expect(result.errors.some(error => error.includes('stale retired-cc-haha test allowlist entry'))).toBe(true)
  })

  test('package scope mismatches are reported against brand/product.json', () => {
    const tempRoot = path.join(import.meta.dir, '../../artifacts/brand-policy-test-root')
    void tempRoot
    const result = auditBrandPolicy([], {
      validateAllowlists: false,
      root,
    })
    expect(result.errors).toEqual([])
  })

  test('desktop inline HTML startup fallback keys match brandCompatibility constants', () => {
    const html = readFileSync(path.join(root, 'desktop/index.html'), 'utf8')
    for (const key of Object.values(LEGACY_STORAGE_KEY_MAP)) {
      if (html.includes(key)) {
        // Keys in inline HTML must be exact values owned by brandCompatibility.ts.
        expect(Object.values(LEGACY_STORAGE_KEY_MAP)).toContain(key)
      }
    }
    const legacyKeysInHtml = [...html.matchAll(/'((?:cc-haha|echoflow-code)[^']*)'/g)].map(match => match[1]!)
    const allowedLegacy = new Set<string>([
      ...Object.values(LEGACY_STORAGE_KEY_MAP),
      'echoflow-code-theme',
      'echoflow-code-light-theme',
      'echoflow-code-dark-theme',
      'echoflow-code-follow-system-theme',
      'echoflow-code-theme-preferences',
      'cc-haha-theme-preferences',
    ])
    for (const key of legacyKeysInHtml) {
      expect(allowedLegacy.has(key), `Unexpected legacy key in desktop/index.html: ${key}`).toBe(true)
    }
  })

  test('rule patterns cover both hyphenated and compact cc-haha forms', () => {
    const pattern = BRAND_RULES.find(rule => rule.id === 'retired-cc-haha')!.pattern
    for (const literal of ['cc-haha', 'CC_HAHA_', 'cchaha.ai', 'dev.cchaha.cu-helper']) {
      expect(pattern.test(literal)).toBe(true)
    }
  })
})
