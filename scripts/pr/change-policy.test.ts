import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canFocusSkillTests, codeOwnerLogins, evaluateChangePolicy, requiresSwift } from './change-policy'
import { dependentFilesForChangeSet, WIDE_NET_FALLBACK_FILES } from './module-graph'
import { createSandboxedTestEnvironment } from './test-environment'
import { AGENT_DESKTOP_LICENSE_FILES, AGENT_DESKTOP_UPSTREAM_COMMIT, stageNativeAgentDesktopLicenses } from '../../desktop/scripts/native-agent-desktop'

test('native patch notes select attribution validation and preserve packaging for mixed changes', async () => {
  const source = 'native/agent-desktop'
  const notes = source + '/PATCHES.md'
  expect(evaluateChangePolicy([notes]).checks).toMatchObject({ policy: true, desktopNative: false })
  expect(evaluateChangePolicy([notes, source + '/Cargo.toml']).checks.desktopNative).toBe(true)
  const upstream = JSON.parse(readFileSync(join(source, 'UPSTREAM.json'), 'utf8'))
  expect(upstream.commit).toBe(AGENT_DESKTOP_UPSTREAM_COMMIT)
  const stage = mkdtempSync(join(tmpdir(), 'agent-desktop-notices-'))
  try {
    await stageNativeAgentDesktopLicenses(source, stage)
    const licenses = join(stage, 'agent-desktop-licenses')
    const stagedNotes = readFileSync(join(licenses, 'PATCHES.md'), 'utf8')
    expect(stagedNotes).toContain(upstream.repository + '/tree/' + upstream.commit)
    expect(stagedNotes).toContain(upstream.license)
    for (const file of AGENT_DESKTOP_LICENSE_FILES) {
      expect(readFileSync(join(licenses, file))).toEqual(readFileSync(join(source, file)))
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
})

test('only a single existing skill test without import consumers qualifies for module checks', () => {
  const file = 'src/skills/bundled/triggerScope.test.ts'
  expect(canFocusSkillTests([file], [])).toBe(true)
  expect(canFocusSkillTests([file], ['src/commands/skills.ts'])).toBe(false)
  expect(canFocusSkillTests([file], WIDE_NET_FALLBACK_FILES)).toBe(false)
  expect(canFocusSkillTests([file, 'src/skills/bundled/loop.ts'], [])).toBe(false)
  expect(canFocusSkillTests(['src/skills/bundled/deleted.test.ts'], [])).toBe(false)
  expect(canFocusSkillTests(['src/skills/fixtures/shared.test.ts'], [])).toBe(false)
  expect(canFocusSkillTests(['src/skills/bundled/loop.ts'], [])).toBe(false)
})

test('platform-specific builds retain native packaging while shared changes also require Swift', () => {
  const windows = 'native/agent-desktop/crates/windows/src/lib.rs'
  const swift = 'native/cu-helper/Package.swift'
  for (const file of [windows, 'desktop/scripts/build-linux.sh']) {
    const plan = evaluateChangePolicy([file])
    expect(plan.checks.desktopNative).toBe(true)
    expect(requiresSwift(plan, [])).toBe(false)
    expect(requiresSwift(plan, [swift])).toBe(true)
  }
  for (const file of [swift, 'native/agent-desktop/crates/core/src/lib.rs', 'desktop/electron/main.ts', 'scripts/pr/run-swift-checks.ts']) {
    expect(requiresSwift(evaluateChangePolicy([file]), [])).toBe(true)
  }
  expect(requiresSwift(evaluateChangePolicy([windows, swift]), [])).toBe(true)
})

describe('evaluateChangePolicy', () => {
  test.each([
    'src/utils/echoFlowConfigRoot.ts',
    'src/utils/envUtils.ts',
    'src/utils/managedStoragePath.test.ts',
    'src/services/storageMigration.ts',
    'src/services/storageStartup.ts',
    'src/services/storageStartup.test.ts',
    'src/services/storageAdoption.ts',
    'src/server/migrationInventoryWindows.ts',
    'src/server/serverRuntime.ts',
    'scripts/quality-gate/sandbox.ts',
    'src/entrypoints/cli.tsx',
    'src/localRecoveryCli.ts',
    'src/server/index.ts',
    'src/services/api/traceCapture.ts',
    'src/server/services/localIndex/managedDatabasePath.ts',
    'src/server/services/teamService.ts',
    'src/server/services/hahaOAuthService.ts',
    'src/server/services/echoFlowOAuthService.ts',
    'src/server/services/doctorService.ts',
    'adapters/common/config.ts',
    'adapters/telegram/index.ts',
    'bin/echoflow-code',
    'desktop/electron/storageBootstrap.ts',
    'desktop/electron/storageValidation.ts',
    'desktop/electron/services/desktopStorageValidation.ts',
    'desktop/electron/services/desktopStorageAdoption.ts',
    'desktop/electron/services/desktopStorageMove.ts',
    'desktop/electron/services/desktopStorageProvenance.ts',
    'desktop/electron/services/desktopStorageStartup.ts',
    'desktop/electron/services/dataMigrationLegacyRecovery.test.ts',
    'desktop/sidecars/installerStorageRecovery.ts',
    'desktop/sidecars/installerStorageRecoveryMain.ts',
    'desktop/sidecars/installerStorageRecovery.test.ts',
  ])('routes single-root startup and persistent consumers to persistence checks: %s', file => {
    expect(evaluateChangePolicy([file]).checks.persistence).toBe(true)
  })

  test('routes the product identity manifest to policy checks', () => {
    expect(evaluateChangePolicy(['brand/product.json']).checks.policy).toBe(true)
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(scripts['check:policy'].split(/\s+/)).toContain('./scripts/generate-product-identity.test.ts')
  })
  test.each([
    'scripts/issue-router/cli.ts',
    'scripts/issue-router/store.ts',
    'scripts/issue-router/git.ts',
    'scripts/issue-router/persistence.test.ts',
    'scripts/issue-router/fixtures/v1.sql',
    '.agents/workflows/issue-router.md',
  ])('keeps issue router behavior and its operating contract on policy and persistence checks: %s', (file) => {
    const result = evaluateChangePolicy([file])
    expect(result.checks.policy).toBe(true)
    expect(result.checks.persistence).toBe(true)
    expect(result.checks.desktop).toBe(false)
    expect(result.checks.desktopNative).toBe(false)
    expect(result.checks.server).toBe(false)
    expect(result.checks.mobile).toBe(false)
    expect(result.blocked).toBe(false)
  })

  test('runs issue router regressions in policy and migration tests in persistence checks', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(scripts['issue-router']).toBe('bun --no-env-file run scripts/issue-router/cli.ts')
    expect(scripts['check:issue-router']).toBe('bun --no-env-file test ./scripts/issue-router/')
    for (const testFile of readdirSync('scripts/issue-router').filter((file) => file.endsWith('.test.ts'))) {
      expect(scripts['check:policy'].split(/\s+/)).toContain(`./scripts/issue-router/${testFile}`)
    }
    const persistence = readFileSync('scripts/quality-gate/persistence-upgrade.ts', 'utf8')
    expect(persistence).toContain("['bun', '--no-env-file', 'test', './scripts/issue-router/persistence.test.ts']")
  })

  test('validates mobile archive selection changes without desktop packaging', () => {
    const result = evaluateChangePolicy(['.easignore'])
    expect(result.areas).toEqual(['release'])
    expect(result.checks.mobile).toBe(true)
    expect(result.checks.policy).toBe(true)
    expect(result.checks.desktop).toBe(false)
    expect(result.checks.desktopNative).toBe(false)
    expect(result.blocked).toBe(false)
  })

  test.each(['scripts/mobile-release.ts', 'scripts/mobile-release.test.ts', '.github/workflows/release-mobile.yml'])('routes mobile publishing changes through release policy: %s', file => {
    const result = evaluateChangePolicy([file])
    expect(result.areas).toContain('release')
    expect(result.checks.policy).toBe(true)
  })

  test.each(['mobile/src/app/index.tsx', 'mobile/app.json', 'mobile/bun.lock', 'mobile/plugins/withPinnedWebSockets.js'])('selects mobile checks for %s without desktop packaging', (file) => {
    const result = evaluateChangePolicy([file])
    expect(result.areas).toEqual(['mobile'])
    expect(result.checks.mobile).toBe(true)
    expect(result.checks.desktop).toBe(false)
    expect(result.checks.desktopNative).toBe(false)
  })

  test('selects mobile consumers of shared code without adding unrelated areas', () => {
    const files = ['src/shared/modelReasoning.ts', 'src/shared/modelReasoning.test.ts']
    expect(evaluateChangePolicy(files).checks.mobile).toBe(false)
    const result = evaluateChangePolicy(files, [], ['mobile/src/core/runtimeCatalog.ts'])
    expect(result.checks.mobile).toBe(true)
    expect(result.areas).toEqual([])
    expect(result.blocked).toBe(false)
    expect(evaluateChangePolicy(['desktop/src/pages/Settings.tsx']).checks.mobile).toBe(false)
  })

  test('blocks CLI core changes without an override label', () => {
    const result = evaluateChangePolicy([
      'src/commands/help.ts',
      'desktop/src/pages/Settings.tsx',
    ])

    expect(result.blocked).toBe(true)
    expect(result.areas).toContain('cli-core')
    expect(result.areas).toContain('desktop')
    expect(result.areaLabels).toContain('area:cli-core')
    expect(result.areaLabels).toContain('area:desktop')
    expect(result.cliCoreFiles).toEqual(['src/commands/help.ts'])
  })

  test('allows CLI core changes with a maintainer override label', () => {
    const result = evaluateChangePolicy(
      ['src/tools/WebSearchTool/backend.ts'],
      ['allow-cli-core-change', 'allow-missing-tests'],
    )

    expect(result.blocked).toBe(false)
    expect(result.areas).toEqual(['cli-core'])
    expect(result.checks.server).toBe(true)
  })

  test('lets a CODEOWNER change CLI core without the override label', () => {
    const owners = codeOwnerLogins('# maintainers\n/src/utils/ @NanmiCoder\n/docs/ @org/docs-team\n')
    const result = evaluateChangePolicy(
      ['src/utils/context.ts', 'src/utils/__tests__/context.test.ts'],
      [],
      [],
      { author: 'nanmicoder', codeOwners: owners },
    )

    expect(result.blocked).toBe(false)
    expect(result.cliCoreOverride).toBe('codeowner-author')
    expect(result.cliCoreFiles).toEqual(['src/utils/context.ts', 'src/utils/__tests__/context.test.ts'].sort())
  })

  test('still requires the label from an author who is not a CODEOWNER', () => {
    const result = evaluateChangePolicy(
      ['src/utils/context.ts', 'src/utils/__tests__/context.test.ts'],
      [],
      [],
      { author: 'drive-by-contributor', codeOwners: ['nanmicoder'] },
    )

    expect(result.blocked).toBe(true)
    expect(result.cliCoreOverride).toBeNull()
    expect(result.blockingReasons[0]).toContain('allow-cli-core-change')
  })

  test('never treats a team handle as an individual CODEOWNER', () => {
    expect(codeOwnerLogins('* @NanmiCoder @org/maintainers user@example.com\n# @commented')).toEqual(['nanmicoder'])
    const result = evaluateChangePolicy(['src/utils/context.ts'], [], [], {
      author: 'org/maintainers',
      codeOwners: codeOwnerLogins('* @org/maintainers'),
    })
    expect(result.cliCoreOverride).toBeNull()
  })

  test('requires the label when the PR author is unknown', () => {
    const result = evaluateChangePolicy(['src/utils/context.ts'], ['allow-missing-tests'], [], { codeOwners: ['nanmicoder'] })

    expect(result.blocked).toBe(true)
    expect(result.cliCoreOverride).toBeNull()
    const labelled = evaluateChangePolicy(['src/utils/context.ts'], ['allow-cli-core-change', 'allow-missing-tests'])
    expect(labelled.cliCoreOverride).toBe('label')
    expect(labelled.requiredApprovalLabels).toEqual(['allow-cli-core-change', 'allow-missing-tests'])
  })

  test('keeps docs-only changes on the docs lane', () => {
    const result = evaluateChangePolicy([
      'docs/index.md',
      'site/src/App.tsx',
      'README.md',
      'README.en.md',
    ])

    expect(result.blocked).toBe(false)
    expect(result.areas).toEqual(['docs'])
    expect(result.checks.docs).toBe(true)
    expect(result.checks.coverage).toBe(false)
    expect(result.checks.desktop).toBe(false)
    expect(result.checks.desktopNative).toBe(false)
  })

  test.each(['README.md', 'README.zh-CN.md', 'README.en.md'])('keeps advisory README classification aligned with policy: %s', (file) => {
    const routing = JSON.parse(readFileSync('scripts/pr/area-routing.json', 'utf8'))
    expect(routing.areas.docs.exact).toContain(file)
    expect(evaluateChangePolicy([file]).areas).toContain('docs')
  })

  test.each(['README.md', 'README.zh-CN.md', 'README.en.md'])('routes a single README change to docs: %s', (file) => {
    const result = evaluateChangePolicy([file])

    expect(result.areas).toEqual(['docs'])
    expect(result.checks.docs).toBe(true)
    expect(result.checks.coverage).toBe(false)
    expect(result.blocked).toBe(false)
  })

  test('routes desktop and server changes without escalating renderer code to native packaging', () => {
    const result = evaluateChangePolicy([
      'desktop/src/pages/Settings.tsx',
      'src/server/ws/handler.ts',
    ])

    expect(result.areas).toEqual(['desktop', 'server'])
    expect(result.checks.desktop).toBe(true)
    expect(result.checks.server).toBe(true)
    expect(result.checks.desktopNative).toBe(false)
    expect(result.checks.chatContract).toBe(true)
    expect(result.checks.coverage).toBe(true)
    expect(result.missingTestSignals).toContain('Desktop product files changed without a desktop test file in the PR.')
    expect(result.missingTestSignals).toContain('Server product files changed without a server test file in the PR.')
  })

  test('keeps adapter changes off the desktop native packaging lane', () => {
    const result = evaluateChangePolicy(['adapters/telegram/index.ts'])

    expect(result.areas).toEqual(['adapters'])
    expect(result.checks.adapters).toBe(true)
    expect(result.checks.desktopNative).toBe(false)
    expect(result.checks.coverage).toBe(true)
    expect(result.blocked).toBe(true)
    expect(result.missingTestSignals).toEqual(['Adapter product files changed without an adapter test file in the PR.'])
  })

  test('allows production changes when matching tests are included', () => {
    const result = evaluateChangePolicy([
      'desktop/src/pages/Settings.tsx',
      'desktop/src/pages/Settings.test.tsx',
    ])

    expect(result.blocked).toBe(false)
    expect(result.missingTestSignals).toEqual([])
  })

  test('routes Electron and packaging changes to the native lane', () => {
    const result = evaluateChangePolicy([
      'desktop/electron/main.ts',
      'desktop/electron/main.test.ts',
    ])

    expect(result.checks.desktop).toBe(false)
    expect(result.checks.desktopNative).toBe(true)
  })

  test.each([
    'native/cu-helper/Sources/cu-helper/VirtualCursor.swift',
    'native/cu-helper/Tests/CuHelperTests/VirtualCursorResourceTests.swift',
    'native/cu-helper/Sources/cu-helper/Resources/LensSequence/frame_000.png',
    'native/cu-helper/Package.swift',
    'native/cu-helper/build.sh',
  ])('requires the native and macOS Swift jobs for a standalone change to %s', file => {
    const result = evaluateChangePolicy([file])
    expect(result.areas).toEqual(['desktop'])
    expect(result.checks.desktopNative).toBe(true)
    expect(result.checks.desktop).toBe(false)
    expect(result.blocked).toBe(false)
  })

  test('routes provider runtime changes to the offline provider contract', () => {
    const result = evaluateChangePolicy([
      'src/server/services/providerRuntimeEnv.ts',
      'src/server/__tests__/provider-runtime-env.test.ts',
    ])

    expect(result.checks.server).toBe(true)
    expect(result.checks.providerContract).toBe(true)
    expect(result.checks.chatContract).toBe(false)
  })

  test('routes persistence and policy changes to their dedicated checks', () => {
    const result = evaluateChangePolicy([
      'desktop/src/lib/persistenceMigrations.ts',
      'desktop/src/lib/persistenceMigrations.test.ts',
      '.github/workflows/pr-quality.yml',
    ])

    expect(result.checks.desktop).toBe(true)
    expect(result.checks.persistence).toBe(true)
    expect(result.checks.policy).toBe(true)
  })

  test('routes desktop UI preference schema changes to the persistence check', () => {
    const result = evaluateChangePolicy([
      'src/server/services/desktopUiPreferencesService.ts',
      'src/server/__tests__/desktop-ui-preferences.test.ts',
    ])

    expect(result.checks.server).toBe(true)
    expect(result.checks.persistence).toBe(true)
  })

  test('routes every source root the dead-import check owns to the policy lane', () => {
    // scripts/pr/dead-imports.test.ts reads these roots rather than importing them,
    // so the import graph cannot pull the policy lane in. Without the prefixes the
    // check exists and never runs on the diffs it was written for.
    expect(evaluateChangePolicy(['src/server/ws/handler.ts']).checks.policy).toBe(true)
    expect(evaluateChangePolicy(['src/utils/attachments.ts']).checks.policy).toBe(true)
    expect(evaluateChangePolicy(['adapters/feishu/index.ts']).checks.policy).toBe(true)
    expect(evaluateChangePolicy(['scripts/perf/local-index-benchmark.ts']).checks.policy).toBe(true)
    // Surfaces still route to their own lanes; policy is additive, not a takeover.
    expect(evaluateChangePolicy(['src/server/ws/handler.ts']).checks.server).toBe(true)
    expect(evaluateChangePolicy(['adapters/feishu/index.ts']).checks.adapters).toBe(true)
    // desktop/ is checked by its own tsconfig, so it must not select this lane.
    expect(evaluateChangePolicy(['desktop/src/pages/Settings.tsx']).checks.policy).toBe(false)
  })

  test('keeps quality ownership and contributor contracts on the policy lane', () => {
    const result = evaluateChangePolicy([
      '.github/CODEOWNERS',
      '.github/copilot-instructions.md',
      'docs/internals/contributing.md',
    ])

    expect(result.checks.policy).toBe(true)
    expect(result.checks.docs).toBe(true)
  })

  test('routes root and nested agent guidance only to the policy lane', () => {
    const result = evaluateChangePolicy([
      'AGENTS.md',
      '.github/AGENTS.md',
      'src/AGENTS.md',
      'desktop/AGENTS.md',
      'adapters/AGENTS.md',
      'docs/AGENTS.md',
    ])

    expect(result.areas).toEqual([])
    expect(result.checks.policy).toBe(true)
    expect(result.checks.desktop).toBe(false)
    expect(result.checks.server).toBe(false)
    expect(result.checks.adapters).toBe(false)
    expect(result.checks.docs).toBe(false)
    expect(result.checks.coverage).toBe(false)
  })

  test('does not require a test file for non-executable desktop assets', () => {
    const result = evaluateChangePolicy([
      'desktop/src/styles/chat.css',
      'desktop/src/assets/logo.svg',
    ])

    expect(result.blocked).toBe(false)
    expect(result.missingTestSignals).toEqual([])
    expect(result.checks.desktop).toBe(true)
    expect(result.checks.coverage).toBe(false)
  })

  test('covers root runtime code outside src/server with tests and coverage', () => {
    const missing = evaluateChangePolicy(['src/services/api/client.ts'])
    expect(missing.checks.server).toBe(true)
    expect(missing.checks.providerContract).toBe(true)
    expect(missing.checks.coverage).toBe(true)
    expect(missing.missingTestSignals).toContain('Root runtime product files changed without a matching root runtime test file in the PR.')

    const covered = evaluateChangePolicy([
      'src/services/api/client.ts',
      'src/services/api/client.test.ts',
    ])
    expect(covered.blocked).toBe(false)
    expect(covered.missingTestSignals).toEqual([])
  })

  test('accepts root runtime regression tests across service and utility seams', () => {
    const result = evaluateChangePolicy(
      [
        'src/utils/messages.ts',
        'src/services/api/streamRetry.test.ts',
      ],
      ['allow-cli-core-change'],
    )

    expect(result.missingTestSignals).toEqual([])
    expect(result.blocked).toBe(false)
  })

  test('blocks coverage baseline and threshold changes without maintainer override', () => {
    const result = evaluateChangePolicy([
      'scripts/quality-gate/coverage-baseline.json',
      'scripts/quality-gate/coverage-thresholds.json',
    ])

    expect(result.blocked).toBe(true)
    expect(result.coveragePolicyFiles).toEqual([
      'scripts/quality-gate/coverage-baseline.json',
      'scripts/quality-gate/coverage-thresholds.json',
    ])
    expect(result.blockingReasons).toContain('Coverage baseline or threshold changes require the allow-coverage-baseline-change label and maintainer approval.')
  })

  test('allows coverage baseline changes with maintainer override', () => {
    const result = evaluateChangePolicy(
      ['scripts/quality-gate/coverage-baseline.json'],
      ['allow-coverage-baseline-change'],
    )

    expect(result.blocked).toBe(false)
  })

  test('normalizes relative and windows-style paths before classification', () => {
    const result = evaluateChangePolicy([
      './desktop\\src\\pages\\Settings.tsx',
      './desktop\\src\\pages\\Settings.test.tsx',
      './scripts\\quality-gate\\coverage.ts',
    ])

    expect(result.files).toContain('desktop/src/pages/Settings.tsx')
    expect(result.files).toContain('scripts/quality-gate/coverage.ts')
    expect(result.areas).toContain('desktop')
    expect(result.checks.coverage).toBe(true)
    expect(result.blocked).toBe(false)
  })

  test('plan-only mode publishes a blocked scope without preventing product jobs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'change-policy-plan-'))
    try {
      const filesPath = join(dir, 'files.txt')
      const labelsPath = join(dir, 'labels.txt')
      const outputPath = join(dir, 'github-output.txt')
      writeFileSync(filesPath, 'desktop/src/pages/Settings.tsx\n')
      writeFileSync(labelsPath, '')

      const proc = Bun.spawn([
        'bun',
        'run',
        'scripts/pr/change-policy.ts',
        '--files',
        filesPath,
        '--labels-file',
        labelsPath,
        '--plan-only',
      ], {
        cwd: process.cwd(),
        env: { ...process.env, GITHUB_OUTPUT: outputPath },
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(await proc.exited).toBe(0)
      const outputs = readFileSync(outputPath, 'utf8')
      expect(outputs).toContain('blocked=true')
      expect(outputs).toContain('desktop_checks=true')
      expect(outputs).toContain('desktop_native_checks=false')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('agent guidance check selection', () => {
  test.each([
    'desktop/src/components/chat/ChatInput',
    'desktop/electron/services',
    'desktop/scripts',
    'desktop/src-tauri/resources',
    'native/agent-desktop/src',
    'src/server/ws',
    'src/server/config/provider',
    'src/server/services/localIndex',
    'adapters/common',
    'harness/src',
    'scripts/quality-gate/mock-llm',
    'scripts/quality-gate/coverage',
  ].flatMap(directory => ['AGENTS.md', 'AGENTS.override.md'].map(name => `${directory}/${name}`)))(
    'keeps instruction-only changes on the policy lane: %s', file => {
      const result = evaluateChangePolicy([file])
      expect(Object.keys(result.checks).filter(check => result.checks[check as keyof typeof result.checks])).toEqual(['policy'])
      expect(result.areas).toEqual([])
      expect(result.blocked).toBe(false)
      expect(result.missingTestSignals).toEqual([])
    },
  )

  test.each([
    ['desktop/src/pages/Settings.tsx', 'desktop/src/pages/Settings.test.tsx'],
    ['desktop/electron/main.ts', 'desktop/electron/main.test.ts'],
    ['native/cu-helper/Sources/cu-helper/VirtualCursor.swift'],
  ])('preserves real source checks beside guidance: %j', (...sources) => {
    for (const name of ['AGENTS.md', 'AGENTS.override.md']) {
      const instructions = [
        `desktop/src/components/chat/ChatInput/${name}`,
        `desktop/electron/services/${name}`,
        `native/agent-desktop/src/${name}`,
      ]
      const baseline = evaluateChangePolicy(sources)
      const result = evaluateChangePolicy([...sources, ...instructions])
      expect(result.checks).toEqual({ ...baseline.checks, policy: true })
      expect(result.areas).toEqual(baseline.areas)
      expect(result.missingTestSignals).toEqual(baseline.missingTestSignals)
      expect(result.blocked).toBe(baseline.blocked)
    }
  })

  test('preserves importer widening beside guidance', () => {
    const result = evaluateChangePolicy(
      ['src/shared/modelReasoning.ts', 'src/shared/modelReasoning.test.ts', 'desktop/electron/AGENTS.override.md'],
      [],
      ['desktop/src/lib/runtimeSelection.ts', 'desktop/electron/services/sidecarManager.ts'],
    )
    expect(result.checks).toMatchObject({ desktop: true, desktopNative: true, policy: true })
    expect(result.areas).toEqual([])
    expect(result.blocked).toBe(false)
  })

  test('preserves graph failure fallback for instruction-only changes', () => {
    const result = evaluateChangePolicy(['desktop/src/AGENTS.md'], [], WIDE_NET_FALLBACK_FILES)
    expect(result.checks).toMatchObject({
      desktop: true, mobile: true, server: true, adapters: true, desktopNative: true,
      providerContract: true, chatContract: true, agentFlow: true, agentE2e: true,
      persistence: true, policy: true, docs: false, coverage: false,
    })
    expect(result.areas).toEqual([])
    expect(result.blocked).toBe(false)
  })
})

describe('independent harness check selection', () => {
  test.each([
    'harness/src/boot.js',
    'harness/test/boot.test.ts',
    'harness/profile/package.json',
    'harness/bundles/egress-guard/src/index.js',
    'harness/package.json',
    'harness/package-lock.json',
    'scripts/harness-audit.js',
    'scripts/harness-audit.test.ts',
    'package.json',
    'bun.lock',
    '.github/workflows/pr-quality.yml',
    '.github/workflows/nightly-quality.yml',
  ])('selects the harness suite and required audit for %s', file => {
    expect(evaluateChangePolicy([file]).checks).toMatchObject({ harness: true })
  })

  test.each([
    { files: [] },
    { files: ['docs/guide/install.md'] },
    { files: ['desktop/src/pages/Settings.test.tsx'] },
  ])('does not select the harness for unrelated changes %j', ({ files }) => {
    expect(evaluateChangePolicy(files).checks).toMatchObject({ harness: false })
  })

  test('selects harness importers of shared code without widening areas or blocking rules', () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-impact-'))
    try {
      mkdirSync(join(root, 'src'))
      mkdirSync(join(root, 'harness/src'), { recursive: true })
      writeFileSync(join(root, 'src/shared.ts'), 'export const value = 1\n')
      writeFileSync(join(root, 'harness/src/host.js'), "import { value } from '../../src/shared.js'\n")
      const files = ['src/shared.ts', 'src/shared.test.ts']
      const resolution = dependentFilesForChangeSet(root, files)
      expect(resolution.degraded).toBe(false)
      expect(resolution.dependents).toContain('harness/src/host.js')
      const result = evaluateChangePolicy(files, [], resolution.dependents)
      expect(result.checks).toMatchObject({ harness: true })
      expect(result.areas).toEqual([])
      expect(result.blocked).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('includes the harness in the module graph failure wide net', () => {
    expect(evaluateChangePolicy(['docs/guide/install.md'], [], WIDE_NET_FALLBACK_FILES).checks)
      .toMatchObject({ harness: true })
  })

  test.each([
    { file: 'harness/package-lock.json', selected: 'true' },
    { file: 'docs/guide/install.md', selected: 'false' },
  ])('publishes the explicit harness selection to workflow outputs: %j', scenario => {
    const root = mkdtempSync(join(tmpdir(), 'harness-policy-output-'))
    try {
      const output = join(root, 'outputs.txt')
      const files = join(root, 'files.nul')
      writeFileSync(files, `${scenario.file}\0`)
      const proc = Bun.spawnSync([
        process.execPath, '--no-env-file', 'run', 'scripts/pr/change-policy.ts',
        '--files0', files, '--no-dependency-graph', '--plan-only',
      ], {
        cwd: process.cwd(), env: createSandboxedTestEnvironment(join(root, 'home'), { GITHUB_OUTPUT: output }),
        stdout: 'pipe', stderr: 'pipe',
      })
      expect(proc.exitCode, new TextDecoder().decode(proc.stderr)).toBe(0)
      expect(readFileSync(output, 'utf8').split('\n')).toContain(`harness_checks=${scenario.selected}`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('change-policy NUL-delimited Git paths', () => {
  test.each(['src/utils/quote"scope.ts', 'src/utils/tab\tscope.ts', 'src/utils/line\nscope.ts'])(
    'keeps %j intact and enforces its selected checks', async file => {
      const dir = mkdtempSync(join(tmpdir(), 'change-policy-nul-'))
      try {
        const filesPath = join(dir, 'files.nul')
        const outputPath = join(dir, 'github-output.txt')
        writeFileSync(filesPath, `${file}\0`)
        const proc = Bun.spawn([
          process.execPath, '--no-env-file', 'run', 'scripts/pr/change-policy.ts',
          '--files0', filesPath, '--no-dependency-graph',
        ], {
          cwd: process.cwd(), env: createSandboxedTestEnvironment(join(dir, 'home'), { GITHUB_OUTPUT: outputPath }),
          stdout: 'pipe', stderr: 'pipe',
        })
        const stdout = await new Response(proc.stdout).text()
        const stderr = await new Response(proc.stderr).text()
        expect(await proc.exited, stderr).toBe(1)
        expect(stdout).toContain(file)
        const outputs = readFileSync(outputPath, 'utf8')
        for (const check of ['server', 'agent_e2e', 'coverage']) {
          expect(outputs).toContain(`${check}_checks=true`)
        }
        expect(outputs).toContain('blocked=true')
        expect(outputs).toContain('CLI core changes require')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )

  test.each(['src/utils/truncated.ts', 'src/utils/trailing.ts \0', 'src/utils/literal\\name.ts\0', '\0'])(
    'fails closed for malformed or lossy Git path input %j', async input => {
      const dir = mkdtempSync(join(tmpdir(), 'change-policy-invalid-nul-'))
      try {
        const filesPath = join(dir, 'files.nul')
        const outputPath = join(dir, 'github-output.txt')
        writeFileSync(filesPath, input)
        const proc = Bun.spawn([
          process.execPath, '--no-env-file', 'run', 'scripts/pr/change-policy.ts',
          '--files0', filesPath, '--no-dependency-graph', '--plan-only',
        ], {
          cwd: process.cwd(), env: createSandboxedTestEnvironment(join(dir, 'home'), { GITHUB_OUTPUT: outputPath }),
          stdout: 'pipe', stderr: 'pipe',
        })
        const stderr = await new Response(proc.stderr).text()
        expect(await proc.exited, stderr).not.toBe(0)
        expect(stderr).toContain('Invalid NUL-delimited Git paths')
        expect(() => readFileSync(outputPath)).toThrow()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})

describe('change-policy CLI owner exemption', () => {
  test('publishes the CODEOWNER exemption from the author and base CODEOWNERS files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'change-policy-owner-'))
    try {
      const run = async (author: string) => {
        const outputPath = join(dir, `github-output-${author}.txt`)
        writeFileSync(join(dir, 'files.txt'), 'src/utils/context.ts\nsrc/utils/__tests__/context.test.ts\n')
        writeFileSync(join(dir, 'labels.txt'), '')
        writeFileSync(join(dir, 'author.txt'), `${author}\n`)
        writeFileSync(join(dir, 'CODEOWNERS'), '/src/utils/ @NanmiCoder\n')
        const proc = Bun.spawn([
          'bun', 'run', 'scripts/pr/change-policy.ts',
          '--files', join(dir, 'files.txt'),
          '--labels-file', join(dir, 'labels.txt'),
          '--author-file', join(dir, 'author.txt'),
          '--codeowners-file', join(dir, 'CODEOWNERS'),
          '--plan-only',
        ], { cwd: process.cwd(), env: { ...process.env, GITHUB_OUTPUT: outputPath }, stdout: 'pipe', stderr: 'pipe' })
        expect(await proc.exited).toBe(0)
        return readFileSync(outputPath, 'utf8')
      }

      const owner = await run('NanmiCoder')
      expect(owner).toContain('blocked=false')
      expect(owner).toContain('required_approval_labels=[]')
      expect(owner).toContain('cli_core_override=codeowner-author')
      const outsider = await run('someone-else')
      expect(outsider).toContain('blocked=true')
      expect(outsider).toContain('cli_core_override=\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('evaluateChangePolicy dependent-file widening', () => {
  test('selects the desktop lane when a root change is imported by desktop code', () => {
    const pathOnly = evaluateChangePolicy(['src/shared/modelReasoning.ts'])
    const withDependents = evaluateChangePolicy(
      ['src/shared/modelReasoning.ts'],
      [],
      ['desktop/src/lib/runtimeSelection.ts'],
    )

    expect(pathOnly.checks.desktop).toBe(false)
    expect(withDependents.checks.desktop).toBe(true)
  })

  test('selects the native lane when a desktop change is imported by the Electron host', () => {
    const pathOnly = evaluateChangePolicy(['desktop/src/lib/browserSafePort.ts'])
    const withDependents = evaluateChangePolicy(
      ['desktop/src/lib/browserSafePort.ts'],
      [],
      ['desktop/electron/services/sidecarManager.ts'],
    )

    expect(pathOnly.checks.desktopNative).toBe(false)
    expect(withDependents.checks.desktopNative).toBe(true)
  })

  test('selects the adapter lane when a root change is imported by an adapter', () => {
    const withDependents = evaluateChangePolicy(
      ['src/utils/shared.ts'],
      [],
      ['adapters/telegram/bot.ts'],
    )

    expect(evaluateChangePolicy(['src/utils/shared.ts']).checks.adapters).toBe(false)
    expect(withDependents.checks.adapters).toBe(true)
  })

  test('keeps areas, labels, and the missing-test block scoped to the actual diff', () => {
    const result = evaluateChangePolicy(
      ['src/shared/modelReasoning.ts', 'src/shared/modelReasoning.test.ts'],
      [],
      ['desktop/src/lib/runtimeSelection.ts', 'desktop/src/stores/chatStore.ts'],
    )

    // A hub edit must not demand desktop tests for files the author never touched.
    expect(result.areas).toEqual([])
    expect(result.missingTestSignals).toEqual([])
    expect(result.blocked).toBe(false)
    expect(result.files).toEqual(['src/shared/modelReasoning.test.ts', 'src/shared/modelReasoning.ts'])
    expect(result.checks.desktop).toBe(true)
  })

  test('does not let a dependent file trigger the CLI core block', () => {
    const result = evaluateChangePolicy(
      ['src/server/services/providerService.ts', 'src/server/__tests__/provider.test.ts'],
      [],
      ['src/commands/help.ts', 'src/tools/BashTool/index.ts'],
    )

    expect(result.cliCoreFiles).toEqual([])
    expect(result.blocked).toBe(false)
  })

  test('does not widen docs or coverage lanes', () => {
    const result = evaluateChangePolicy(
      ['src/server/services/providerService.ts', 'src/server/__tests__/provider.test.ts'],
      [],
      ['docs/internals/contributing.md', 'scripts/pr/check-pr.ts', 'desktop/src/pages/Settings.tsx'],
    )

    expect(result.checks.docs).toBe(false)
    // Coverage still reflects the diff, which already contains executable sources.
    expect(result.checks.coverage).toBe(true)
  })

  test('does not widen the policy lane', () => {
    // Split out of the case above once `src/` became a policy prefix: that fixture
    // selects the lane through its own changed files now, so it can no longer show
    // what this asserts — a dependent the import graph added must never select it.
    const result = evaluateChangePolicy(
      ['desktop/src/pages/Settings.tsx'],
      [],
      ['scripts/pr/check-pr.ts', 'src/utils/attachments.ts', 'adapters/feishu/index.ts'],
    )

    expect(result.checks.policy).toBe(false)
  })

  test('selects the agent flow for protocol clients the import graph cannot reach', () => {
    // Regression for d14154379 -> 4626dbef4: adapters/common/http-client.ts hardcoded
    // permissionMode:'default' on POST /api/sessions, short-circuiting the server's
    // global fallback for every IM-created session. Adapters reach the server over
    // the wire, so no dependency graph links them; the coupling has to be declared.
    const adapterHttp = evaluateChangePolicy([
      'adapters/common/http-client.ts',
      'adapters/common/__tests__/http-client.test.ts',
    ])
    expect(adapterHttp.checks.agentFlow).toBe(true)

    const adapterWs = evaluateChangePolicy([
      'adapters/common/ws-bridge.ts',
      'adapters/common/__tests__/ws-bridge.test.ts',
    ])
    expect(adapterWs.checks.agentFlow).toBe(true)

    // An unrelated adapter still stays out of the agent flow lane.
    expect(evaluateChangePolicy([
      'adapters/telegram/formatting.ts',
      'adapters/telegram/__tests__/formatting.test.ts',
    ]).checks.agentFlow).toBe(false)
  })

  test('selects the mock-LLM agent lane for any runtime source change', () => {
    // The lane runs the real CLI agent loop, so a change anywhere in the runtime can
    // break it — not only the server/WebSocket paths the mock-CLI lane watches.
    const toolChange = evaluateChangePolicy(['src/tools/BashTool/BashTool.tsx', 'src/tools/BashTool/BashTool.test.ts'])
    expect(toolChange.checks.agentE2e).toBe(true)
    expect(toolChange.checks.agentFlow).toBe(false)

    for (const harness of [
      'scripts/quality-gate/mock-llm/scriptedModel.ts',
      'scripts/quality-gate/replay/replayServer.ts',
      'scripts/quality-gate/replay/cassettes/replay-multi-tool.json',
      'scripts/quality-gate/agent-flow/live.ts',
      'scripts/quality-gate/sandbox.ts',
      'bun.lock',
    ]) {
      expect(evaluateChangePolicy([harness]).checks.agentE2e, harness).toBe(true)
    }

    // Desktop-only, docs-only, and agent instruction edits stay out of it.
    expect(evaluateChangePolicy(['desktop/src/pages/Settings.tsx', 'desktop/src/pages/Settings.test.tsx']).checks.agentE2e).toBe(false)
    expect(evaluateChangePolicy(['docs/guide/install.md']).checks.agentE2e).toBe(false)
    expect(evaluateChangePolicy(['src/AGENTS.md']).checks.agentE2e).toBe(false)
  })

  test('ignores dependents that are already part of the diff', () => {
    const result = evaluateChangePolicy(
      ['desktop/src/lib/a.ts', 'desktop/src/lib/a.test.ts'],
      [],
      ['desktop/src/lib/a.ts', './desktop/src/lib/a.ts', ''],
    )

    expect(result.checks.desktop).toBe(true)
    expect(result.checks.desktopNative).toBe(false)
  })
})
