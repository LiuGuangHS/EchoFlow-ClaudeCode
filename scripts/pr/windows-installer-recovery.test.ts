import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFile, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { parse } from 'yaml'
import { discoverDesktopStorage, initializeDesktopStorage } from '../../desktop/electron/services/desktopStorageStartup'
import { assertWindowsMigrationInventory } from '../../src/server/migrationInventoryWindows'
import { buildEchoFlowOwnershipMarker } from '../../src/utils/echoFlowConfigRoot'
import { removeWindowsInstallerFixture } from './windows-installer-fixture'
import { createSandboxedTestEnvironment } from './test-environment'

describe('Windows installer recovery prerequisites', () => {
  test('staging refuses empty blockmaps and extra Windows executables before upload', () => {
    const workflow = parse(readFileSync('.github/workflows/release-desktop.yml', 'utf8'))
    const checks = workflow.jobs['publish-release'].steps.find((step: { name: string }) => step.name === 'Validate complete release asset set')
    const root = mkdtempSync(path.join(tmpdir(), 'windows-release-assets-'))
    const assets = path.join(root, 'artifacts', 'release-assets')
    const version = '0.9.0'
    const run = () => spawnSync('bash', ['-e', '-c', checks.run], {
      cwd: root, env: createSandboxedTestEnvironment(path.join(root, 'home'), { APP_VERSION: version }), encoding: 'utf8',
    })
    try {
      mkdirSync(assets, { recursive: true })
      for (const [, template] of checks.run.matchAll(/"([^"]*\$\{APP_VERSION\}[^\"]*)"/g)) {
        writeFileSync(path.join(assets, template.replace('${APP_VERSION}', version)), 'asset')
      }
      expect(run().status).toBe(0)
      const blockmap = path.join(assets, `EchoFlow-AgentMates-${version}-win-arm64.exe.blockmap`)
      writeFileSync(blockmap, '')
      expect(run().status).toBe(1)
      writeFileSync(blockmap, 'asset')
      writeFileSync(path.join(assets, 'installer-storage-recovery-aarch64-pc-windows-msvc.exe'), 'stray')
      expect(run().status).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  })

  test('signs the exact target bridge, restores both inputs and verifies them before repackaging', () => {
    const workflow = parse(readFileSync('.github/workflows/release-desktop.yml', 'utf8'))
    const steps = workflow.jobs.build.steps as { name: string; run?: string; if?: string }[]
    const step = (name: string) => steps.find(entry => entry.name === name)!
    const config = readFileSync('.github/signpath/windows-application.xml', 'utf8')
    expect(config).toMatch(/<pe-file path="installer-storage-recovery-\*\.exe">\s*<authenticode-sign\/>\s*<\/pe-file>/)
    const stage = step('Stage project-owned Windows application executables')
    const restore = step('Restore and verify signed Windows application executables')
    expect(stage.run).toContain('installer-storage-recovery-${{ matrix.target_triple }}.exe')
    expect(stage.run).toContain('Copy-Item -LiteralPath $recoveryExecutable')
    expect(restore.if).toContain("windows_signed == 'true'")
    expect(restore.run).toContain('resources/installer-recovery/$recoveryName')
    expect(restore.run).toContain('desktop/src-tauri/binaries/$recoveryName')
    expect(restore.run).toMatch(/Get-FileHash -LiteralPath \$signedRecovery -Algorithm SHA256[\s\S]*foreach \(\$destination in @\(\$recoverySource, \$recoveryExecutable\)\)[\s\S]*Copy-Item -LiteralPath \$signedRecovery[\s\S]*Get-FileHash -LiteralPath \$destination -Algorithm SHA256[\s\S]*Assert-SignPathSignature \$destination/)
    expect(steps.indexOf(restore)).toBeLessThan(steps.indexOf(step('Package NSIS installer from signed Windows application')))
    expect(step('Restore and verify signed Windows installer').run).toContain('Get-FileHash -LiteralPath $signedInstaller -Algorithm SHA256')
  })

  test('runs the final installer on each native Windows architecture and retains its diagnostics', () => {
    const build = parse(readFileSync('.github/workflows/release-desktop.yml', 'utf8')).jobs.build
    const rows = build.strategy.matrix.include.filter((row: { smoke_platform: string }) => row.smoke_platform === 'windows')
    expect(rows.map((row: { platform: string; arch: string }) => [row.platform, row.arch])).toEqual([
      ['windows-latest', 'x64'], ['windows-11-arm', 'arm64'],
    ])
    const steps = build.steps as { name: string; run?: string; if?: string; with?: { path?: string } }[]
    const execute = steps.find(step => step.name === 'Verify Windows installer execution')!
    expect(execute.if).toBe("matrix.smoke_platform == 'windows'")
    expect(execute.run).toContain('-Arch ${{ matrix.arch }}')
    expect(steps.some(step => step.if?.includes("matrix.arch == 'arm64'") && step.run?.includes('test:compiled-sidecar-smoke'))).toBe(true)
    for (const arch of ['x64', 'arm64']) {
      expect(steps.some(step => step.if?.includes('always()') && step.with?.path?.endsWith(`windows-installer-smoke-${arch}/`))).toBe(true)
    }
    const smoke = readFileSync('desktop/scripts/windows-installer-smoke.ps1', 'utf8')
    expect(smoke).toContain("ValidateSet('x64', 'arm64')")
    expect(smoke).toContain('installer-storage-recovery-aarch64-pc-windows-msvc.exe')
    expect(smoke).toContain('Assert-WindowsInstallerBinary')
    expect(smoke).toContain('PreviousInstallerSha256')
    expect(smoke).toContain('old-uninstaller.exe')
    expect(smoke).toContain('app-update.yml')
    const settle = smoke.match(/function Clear-InstallerFallbackProcesses \{[\s\S]*?^\}/m)?.[0] ?? ''
    expect(settle).not.toContain('Stop-Process')
  })

  test('checks the actual v0.7.7 uninstaller, original profile and both candidate starts', () => {
    const smoke = readFileSync('desktop/scripts/windows-installer-smoke.ps1', 'utf8')
    const upgrade = smoke.match(/function Invoke-PreviousVersionUpgrade \{[\s\S]*?^\}/m)?.[0] ?? ''
    expect(upgrade).toContain('Join-Path $localAppData $productIdentity.storageName')
    expect(upgrade).toContain('Join-Path $previousInstallDir "$($productIdentity.storageName).exe"')
    expect(upgrade).toContain('Join-Path $previousInstallDir "Uninstall $($productIdentity.storageName).exe"')
    expect(upgrade).toContain('Assert-WindowsInstallerBinary -Path $previousExe -Arch $Arch')
    expect(upgrade).toContain("appId = 'com.echoflow.code.desktop'")
    expect(upgrade).toContain('-ExpectedOldUninstaller $previousUninstaller')
    expect(upgrade).toMatch(/Test-Path -LiteralPath \$previousExe[\s\S]*Assert-InstalledPayload/)
    expect(upgrade).toMatch(/'startup', 'relaunch'[\s\S]*-ConfigDir \$profileDir[\s\S]*Assert-PreviousVersionProfile -Stage \$launch/)
    expect(upgrade).toMatch(/finally \{[\s\S]*-Stage 'Remove upgraded fixture'[\s\S]*Assert-PreviousVersionProfile -Stage 'uninstall'/)
    expect(smoke).toContain('Get-FileHash -LiteralPath $child.ExecutablePath')
    expect(smoke).toContain('missing old uninstaller exit evidence')
    expect(smoke).toContain('$old.ExitCode -ne 0')
  })

  test('rejects an incompatible embedded bridge and concurrent recovery before any old uninstall', () => {
    const hook = readFileSync('desktop/build/installer.nsh', 'utf8')
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const smoke = readFileSync('desktop/scripts/windows-installer-smoke.ps1', 'utf8')
    expect(hook).toContain('-RecoveryArchitecture')
    expect(hook).toMatch(/!macro customInit[\s\S]*IsNativeARM64[\s\S]*SetErrorLevel 20[\s\S]*Quit/)
    expect(helper).toMatch(/Assert-WindowsInstallerBinary[\s\S]*& \$Bridge @arguments/)
    expect(helper).toMatch(/\.WaitOne\(0\)[\s\S]*\$result = Invoke-LegacyRecovery[\s\S]*finally[\s\S]*\.ReleaseMutex\(\)[\s\S]*\.Dispose\(\)/)
    expect(smoke).toContain('Another installer storage recovery is in progress')
    expect(smoke).toContain('Wrong recovery architecture')
    expect(smoke).toContain('Install-contained data refusal')
  })

  test('checks both package aliases before taking the branded-profile fast path', () => {
    const hook = readFileSync('desktop/build/installer.nsh', 'utf8').replace(/\r\n/g, '\n')
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const fastPath = hook.match(/Function AgentMatesCanSkipLegacyRecovery\r?\n([\s\S]*?)FunctionEnd/)?.[1] ?? ''
    expect(hook).toContain('!include "${BUILD_RESOURCES_DIR}\\product-identity.generated.nsh"')
    for (const root of ['$R1', '$R2']) {
      for (const name of ['ECHOFLOW_PRODUCT_SLUG', 'ECHOFLOW_STORAGE_NAME', 'ECHOFLOW_LEGACY_SLUG_PROFILE_NAME', 'ECHOFLOW_LEGACY_DESKTOP_PACKAGE_NAME']) {
        expect(fastPath).toContain(`Push "${root}\\\${${name}}"\n  Push ""\n  Call AgentMatesIsAbsentOrEmptyDirectory\n  Pop $R3\n  StrCmp $R3 "1" 0 agentmates_skip_recovery_done`)
      }
    }
    expect(hook).toContain('-DesktopPackageName "${ECHOFLOW_PRODUCT_SLUG}" -LegacyDesktopPackageName "${ECHOFLOW_LEGACY_DESKTOP_PACKAGE_NAME}"')
    const identity = JSON.parse(readFileSync('brand/product.json', 'utf8'))
    expect(helper).toContain(`-ProfileNames @($DesktopPackageName, $LegacyDesktopPackageName, '${identity.storageName}', '${identity.configDir}')`)
    expect(helper).toContain('package profile candidate was not handed to the bridge')
    expect(helper).toContain('package profile journal was bypassed')
  })

  test('resolves both profile roots and validates journals before legacy discovery', () => {
    const hook = readFileSync('desktop/build/installer.nsh', 'utf8')
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    expect(hook).toContain('ReadEnvStr $R2 LOCALAPPDATA')
    for (const root of ['$R1', '$R2']) {
      expect(hook).toContain(`IfFileExists "${root}\\\${ECHOFLOW_PRODUCT_NAME}\\data-migration-v1.json" agentmates_skip_recovery_done`)
    }
    expect(hook).toContain('-LocalUserDataDir "$R2\\${ECHOFLOW_PRODUCT_NAME}"')
    expect(helper).toContain('function Resolve-UserDataDirectory')
    expect(helper).toContain('function Assert-MigrationJournalAllowsRecovery')
    const recovery = helper.slice(helper.indexOf('function Invoke-LegacyRecovery {'), helper.indexOf('function Assert-SelfTest {'))
    expect(recovery).toMatch(/\$UserDataDir = Resolve-UserDataDirectory[^\r\n]*[\s\S]*Assert-MigrationJournalAllowsRecovery[\s\S]*\$source = Get-UnsafeLegacySource/)
    expect(recovery).not.toMatch(/if \(Test-Path[^\r\n]*data-migration-v1\.json[^\r\n]*\) \{\s*throw/)
    expect(helper).toContain('Both Windows data directories contain user state')
    expect(helper).toContain('Finish migration recovery in the application before upgrading')
    expect(helper).toContain('Local pointer recovery did not preserve its source')
    expect(helper).toContain('populated standard profile was not fixed')
  })

  test('validates every retained profile before discovery and protects its portable source', () => {
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const recovery = helper.slice(helper.indexOf('function Invoke-LegacyRecovery {'), helper.indexOf('function Assert-SelfTest {'))
    expect(recovery).toContain('-PopulatedRoots ([ref]$profileRoots)')
    expect(recovery).toMatch(/foreach \(\$profileRoot in \$profileRoots\)[\s\S]*Assert-MigrationJournalAllowsRecovery -UserDataDir \$profileRoot[\s\S]*Read-AppMode -ConfigDir \$profileRoot[\s\S]*Test-PathMayBeDeleted[\s\S]*\$source = Get-UnsafeLegacySource/)
    for (const scenario of ['safe', 'external-portable', 'portable', 'relative-portable', 'empty-portable', 'invalid-mode', 'pending-journal', 'invalid-journal', 'terminal-journal', 'terminal-install-journal']) {
      expect(helper).toContain(`'${scenario}'`)
    }
    expect(helper).toContain('multiple legacy profiles without standard state did not fail closed')
    expect(helper).toContain('Unselected profile references data that may be removed')
    expect(helper).toContain('Unselected profile has an unresolved portable data directory')
    expect(recovery).toContain('-ProtectedInstallDirs $protectedRoots')
    expect(helper).toContain('Unselected profile migration history references an application install directory')
    const bridge = helper.slice(helper.indexOf('function Invoke-InstallerStorageRecovery {'), helper.indexOf('function Resolve-UserDataDirectory {'))
    expect(bridge).toContain('Shared installer storage recovery returned no receipt')
    expect(bridge).toContain('$receipt -isnot [pscustomobject]')
    expect(bridge).toContain("$receipt.state -cne 'ready'")
    expect(bridge).toMatch(/Test-JournalAbsoluteDirectory \$receipt\.root[\s\S]*?foreach \(\$installDir in \$InstallDirs\) \{\s*if \(Test-PathMayBeDeleted -InstallDir \$installDir -Candidate \$receipt\.root\)/)
  })

  test('keeps terminal, pending, invalid and read-only journal fixtures in Windows SelfTest', () => {
    // These are wiring assertions; only Windows SelfTest proves recovery behavior.
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const selfTest = helper.slice(helper.indexOf('function Run-SelfTest {'))
    expect(helper).toContain('function New-TestMigrationJournal')
    expect(helper).toContain('function Assert-TestRecoveryRefused')
    for (const scenario of [
      "@('completed', 'failed', 'cancelled')",
      "@('historical-selection', 'later-portable', 'later-default')",
      "@('preparing', 'quiescing', 'copying', 'verifying', 'committing', 'restarting')",
      'missing-selected-target',
      'unreadable-journal',
      'manifest-traversal',
      'invalid-credentials',
      'later-portable-without-history',
      'later-default-without-mode',
      'overlapping-identities',
      'duplicate-credentials',
      'directory-journal',
      'terminal journal bypassed install-contained discovery',
      'terminal journal bypassed shared-install protection',
      'terminal journal bypassed dual-root protection',
      'terminal journal changed historical or current state',
    ]) expect(selfTest).toContain(scenario)
    expect(helper).toContain('refusal modified journal, mode, source or staging')
    expect(helper).toContain('refusal called the recovery bridge')
  })

  test('decodes BOM-less UTF-8 mode pointers and covers missing Unicode targets', () => {
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const reader = helper.slice(helper.indexOf('function Read-AppMode {'), helper.indexOf('function Test-RetainedLegacyData {'))
    const writer = helper.slice(helper.indexOf('function Write-TestMode {'), helper.indexOf('function New-TestMigrationJournal {'))
    expect(reader).toContain('Get-Content -LiteralPath $modeFile -Raw -Encoding UTF8')
    expect(writer).toContain('New-Object Text.UTF8Encoding($false)')
    expect(helper).toContain('missing-selected-unicode-target')
    expect(helper).toContain('BOM-less Unicode mode pointer did not round-trip')
  })

  test('keeps current portable authority separate from retained legacy candidates', () => {
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const discovery = helper.slice(helper.indexOf('function Get-LegacyActiveSource {'), helper.indexOf('function Get-ExistingInstallDirs {'))
    expect(discovery).toContain('$currentSource = Resolve-LegacyConfiguredPath')
    expect(discovery).toContain('Test-SamePath -Left $currentSource -Right $legacySource')
    expect(discovery).toContain('Current portable selection conflicts with retained legacy data')
    expect(helper).toContain('retained-source-current-selection')
    expect(helper).toContain('retry refused to override the current root selection')
  })

  test('carries terminal history into legacy discovery without treating retained default data as authority', () => {
    // Linux contracts only; the complete-manifest SelfTest fixtures exercise Windows behavior.
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const discovery = helper.slice(helper.indexOf('function Get-LegacyActiveSource {'), helper.indexOf('function Get-ExistingInstallDirs {'))
    const recovery = helper.slice(helper.indexOf('function Invoke-LegacyRecovery {'), helper.indexOf('function Assert-SelfTest {'))
    expect(recovery).toContain('$hasTerminalJournal = Assert-MigrationJournalAllowsRecovery')
    expect(recovery).toContain('-HasTerminalJournal:$hasTerminalJournal')
    expect(discovery).toMatch(/\$HasTerminalJournal[\s\S]*throw "Current selection conflicts with retained legacy data after migration/)
    expect(helper).toContain('terminal-retained-default-')
    expect(helper).toContain('legacy default was not handed to the shared bridge')
  })

  test('protects mode-less install data when the current profile selects default storage', () => {
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const discovery = helper.slice(helper.indexOf('function Get-LegacyActiveSource {'), helper.indexOf('function Get-ExistingInstallDirs {'))
    expect(discovery).toMatch(/\$SystemMode\.Mode -eq 'portable'\) \{ return \$legacyDir \}[\s\S]*if \(\$null -ne \$legacySource\)[\s\S]*throw "Current default selection conflicts with retained legacy data[\s\S]*return \$null/)
    expect(discovery).toContain('Test-RetainedLegacyData -Dir $legacyDir')
    const retained = helper.slice(helper.indexOf('function Test-RetainedLegacyData {'), helper.indexOf('function Resolve-LegacyConfiguredPath {'))
    expect(retained).toContain('[IO.Directory]::EnumerateFileSystemEntries($Dir)')
    expect(retained).toContain(".Equals('app-mode.json', [StringComparison]::OrdinalIgnoreCase)")
    expect(discovery).toContain('Legacy default selection conflicts with retained install data')
    expect(helper).toMatch(/adapter-sessions\.json.*Partitions[\s\S]*mode-less install data[\s\S]*Assert-TestRecoveryRefused[\s\S]*Current default selection conflicts with retained legacy data/)
    expect(helper).toContain('default mode without retained data required recovery')
  })

  test('checks shared install data and its explicit portable target independently', () => {
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const scan = helper.slice(helper.indexOf('function Assert-NoUndiscoveredLegacySources {'), helper.indexOf('function Assert-NoRunningApplication {'))
    const recovery = helper.slice(helper.indexOf('function Invoke-LegacyRecovery {'), helper.indexOf('function Assert-SelfTest {'))
    expect(scan).toMatch(/Test-RetainedLegacyData -Dir \$modeDir[\s\S]*\$mode\.Mode -eq 'portable'[\s\S]*Resolve-LegacyConfiguredPath[\s\S]*foreach \(\$candidate in \$candidates\)/)
    expect(recovery).toContain('-ScanDirs $existingSharedInstallDirs -InstallDirs $existingInstallDirs')
    expect(helper).toMatch(/custom shared data protection[\s\S]*adapter-sessions\.json.*Partitions.*data-migration-v1\.json[\s\S]*Assert-TestRecoveryRefused/)
    expect(helper).toContain('control-only self pointer unexpectedly required recovery')
    expect(helper).toMatch(/other portable target[\s\S]*Assert-TestRecoveryRefused/)
  })

  test('requires a valid explicit completed-journal selection before accepting startup', () => {
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const gate = helper.slice(helper.indexOf('function Assert-MigrationJournalAllowsRecovery {'), helper.indexOf('function Invoke-LegacyRecovery {'))
    expect(gate).toContain('Read-AppMode -ConfigDir $UserDataDir -RequireExplicitSelection')
    expect(gate).toContain("if ($null -eq $current) { throw 'Migrated data startup configuration is unavailable' }")
    expect(helper).toContain('Existing app mode metadata is not a regular file')
    for (const scenario of ['completed-missing-mode', 'completed-directory-mode', 'completed-implicit-mode', 'completed-empty-portable', 'completed-relative-portable', 'completed-uppercase-mode']) {
      expect(helper).toContain(scenario)
    }
  })

  test('allows a populated implicit-default profile only after proving mode absence and a normal directory', () => {
    const hook = readFileSync('desktop/build/installer.nsh', 'utf8')
    const fastPath = hook.match(/Function AgentMatesCanSkipLegacyRecovery\r?\n([\s\S]*?)FunctionEnd/)?.[1] ?? ''
    expect(fastPath).toContain('agentmates_check_profile_default:')
    expect(fastPath).toContain('GetFileAttributesW(w "$R3\\${ECHOFLOW_PRODUCT_NAME}\\app-mode.json")')
    expect(fastPath).toMatch(/agentmates_profile_mode_missing:[\s\S]*StrCmp \$R1 2 0 agentmates_skip_recovery_done[\s\S]*IntOp \$R5 \$R5 & 0x410[\s\S]*StrCmp \$R5 16 0 agentmates_skip_recovery_done/)
  })

  test('reports elevated installer refusal separately from profile branch coverage', () => {
    const smoke = readFileSync('desktop/scripts/windows-installer-smoke.ps1', 'utf8')
    expect(smoke).toContain('UNEXERCISED: packaged profile-specific success and refusal branches')
    expect(smoke).toContain('Elevated installer refusal without CLR')
    expect(smoke).toMatch(/if \(Test-IsProcessElevated\) \{\s*Invoke-ProcessExpectFailure[^\n]*installer refusal[\s\S]*\} elseif \(\$scenario -like 'default-\*'\)/)
  })

  test('persists bounded smoke diagnostics and reports coverage even after failures', () => {
    const smoke = readFileSync('desktop/scripts/windows-installer-smoke.ps1', 'utf8')
    expect(smoke).toContain('windows-installer-smoke-$Arch')
    expect(smoke).toContain("Join-Path $evidenceDir 'diagnostics.log'")
    expect(smoke).toContain("status = 'unexercised'; reason = 'Elevated runner cannot qualify the profile-specific branches.")
    expect(smoke).toContain("$results[$script:activeCheck] = [ordered]@{ status = 'passed'")
    expect(smoke).toContain('$completedCases += 1')
    expect(smoke).not.toContain('no-CLR default reinstall, and fail-closed portable reinstall smoke passed')
    expect(smoke).toMatch(/\} finally \{\s*try \{\s*Write-SmokeReport/)
    expect(smoke).toContain('if (-not $failure) { throw }')
    expect(smoke).toContain('if (-not $failure -and -not $cleanupFailure)')
    expect(smoke).toContain("@{ source = $windowLog; name = 'window.jsonl' }")
    expect(smoke).toContain("@{ source = $hostDiagnostics; name = 'host.log' }")
    expect(smoke).not.toMatch(/Copy-Item[^\r\n]*-Recurse/)
    expect(smoke).toContain('launch-$launchNumber-$($entry.name)')
    expect(smoke).toContain(`'/currentuser', "_?=$installDir") -TimeoutSeconds 120`)
    expect(smoke).toContain('Remove-SmokeFixture')
    expect(smoke.indexOf('Copy-Item -LiteralPath $entry.source')).toBeLessThan(smoke.lastIndexOf('Remove-SmokeFixture'))
  })

  test.skipIf(process.platform !== 'win32')('writes honest smoke JSON and Actions summaries in isolated fixtures', async () => {
    // Execute only the reporting functions, never the CI-only installer body.
    const smoke = readFileSync('desktop/scripts/windows-installer-smoke.ps1', 'utf8')
    const functions = ['New-SmokeResults', 'Write-SmokeReport', 'Write-SmokeDiagnostic', 'Remove-SmokeFixture'].map(name => {
      const body = smoke.match(new RegExp(`function ${name} \\{[\\s\\S]*?^\\}`, 'm'))?.[0]
      if (!body) throw new Error(`Missing reporting function ${name}`)
      return body
    }).join('\n')
    const root = mkdtempSync(path.join(tmpdir(), 'echoflow-smoke-report-'))
    try {
      const quote = (value: string) => `'${value.replaceAll("'", "''")}'`
      const summary = path.join(root, 'actions-summary.md')
      const script = `${functions}
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$env:GITHUB_STEP_SUMMARY = ${quote(summary)}
foreach ($scenario in @('elevated', 'early-failure', 'cleanup-failure')) {
  $directory = Join-Path ${quote(root)} $scenario
  New-Item -ItemType Directory -Path $directory | Out-Null
  $results = New-SmokeResults
  $failure = ''
  $cleanupFailure = ''
  if ($scenario -eq 'elevated') {
    foreach ($name in @('native-helper-regressions', 'packaged-smoke', 'elevated-refusal-no-clr', 'cleanup')) {
      $results[$name] = @{ status = 'passed'; reason = 'Fixture assertions completed'; evidence = 'Fixture evidence' }
    }
    $results['packaged-profile-no-clr'].reason = 'Elevated installer refusal; profile branches unexercised'
  } else {
    $failure = "original | failure\nsecond line"
    $results['native-helper-regressions'] = @{ status = 'failed'; reason = $failure; evidence = 'Fixture failure' }
    if ($scenario -eq 'cleanup-failure') {
      $cleanupFailure = 'cleanup failed separately'
      $results['cleanup'] = @{ status = 'failed'; reason = $cleanupFailure; evidence = 'Fixture cleanup' }
    }
  }
  Write-SmokeReport -Results $results -Directory $directory -Failure $failure -CleanupFailure $cleanupFailure
}
# Deterministic contention: no installer, real process, or wall-clock delay.
$evidenceDir = ${quote(root)}
$cleanupProbes = @{}
function Remove-Item {
  param($LiteralPath, [switch]$Recurse, [switch]$Force, $ErrorAction)
  if ($LiteralPath -ne $testRoot) { throw 'Cleanup escaped its owned fixture' }
  $script:attempts += 1
  if ($script:cleanupScenario -eq 'permanent' -or $script:attempts -eq 1) {
    throw [IO.IOException]::new('simulated directory not empty or busy')
  }
  Microsoft.PowerShell.Management\\Remove-Item -LiteralPath $LiteralPath -Recurse -Force -ErrorAction Stop
}
foreach ($cleanupScenario in @('transient', 'permanent')) {
  $testRoot = Join-Path ([IO.Path]::GetTempPath()) ('agentmates-installer-smoke-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $testRoot | Out-Null
  Set-Content -LiteralPath (Join-Path $testRoot 'sentinel.txt') -Value 'fixture-only'
  $attempts = 0
  $cleanupError = ''
  try { Remove-SmokeFixture -MaxAttempts 3 -RetryDelayMilliseconds 0 } catch { $cleanupError = $_.Exception.Message }
  $cleanupProbes[$cleanupScenario] = @{ attempts = $attempts; error = $cleanupError; remains = (Test-Path -LiteralPath $testRoot) }
}
$testRoot = Join-Path ([IO.Path]::GetTempPath()) 'not-owned-fixture'
$attempts = 0
try { Remove-SmokeFixture -MaxAttempts 3 -RetryDelayMilliseconds 0 } catch { $cleanupProbes['unowned'] = @{ attempts = $attempts; error = $_.Exception.Message } }
$cleanupProbes | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path ${quote(root)} 'cleanup-probes.json') -Encoding UTF8
`
      const encoded = Buffer.from(script, 'utf16le').toString('base64')
      await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        env: createSandboxedTestEnvironment(path.join(root, 'home')), encoding: 'utf8', timeout: 60_000, windowsHide: true,
      })
      const report = (name: string) => JSON.parse(readFileSync(path.join(root, name, 'result.json'), 'utf8').replace(/^\uFEFF/, ''))
      const probes = JSON.parse(readFileSync(path.join(root, 'cleanup-probes.json'), 'utf8').replace(/^\uFEFF/, ''))
      expect(probes.transient).toEqual({ attempts: 2, error: '', remains: false })
      expect(probes.permanent.attempts).toBe(3)
      expect(probes.permanent.remains).toBe(true)
      expect(probes.permanent.error).toContain('failed after 3 attempts; remaining fixture:')
      expect(probes.permanent.error).toContain('simulated directory not empty or busy')
      expect(probes.unowned.attempts).toBe(0)
      expect(probes.unowned.error).toContain('Refusing unexpected smoke fixture cleanup path')
      expect(readFileSync(path.join(root, 'diagnostics.log'), 'utf8')).toContain('cleanup attempt 3/3 failed')
      const elevated = report('elevated')
      expect(elevated.status).toBe('passed')
      expect(elevated.coverage).toBe('unexercised')
      expect(elevated.checks['packaged-profile-no-clr'].status).toBe('unexercised')
      expect(elevated.checks['elevated-refusal-no-clr'].status).toBe('passed')
      const early = report('early-failure')
      expect(early.status).toBe('failed')
      expect(early.coverage).toBe('failed')
      expect(early.checks['packaged-smoke'].status).toBe('unexercised')
      const cleanup = report('cleanup-failure')
      expect(cleanup.failure).toBe('original | failure\nsecond line')
      expect(cleanup.cleanupFailure).toBe('cleanup failed separately')
      expect(cleanup.checks.cleanup.status).toBe('failed')
      const markdown = readFileSync(summary, 'utf8')
      expect(markdown.match(/## Windows installer smoke/g)).toHaveLength(3)
      expect(markdown).toContain('original &#124; failure second line')
      expect(markdown).toContain('ordinary-user packaged branches on an elevated runner')
      expect(readFileSync(path.join(root, 'elevated', 'summary.md'), 'utf8')).toContain('coverage: **unexercised**')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 70_000) // Allow the 60s PowerShell budget plus assertions and fixture cleanup.

  test('validates historical staging names without a mounted drive', () => {
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    expect(helper).toContain('[IO.Path]::Combine($status.targetDir, ".cc-haha-migration-$($status.id)")')
    expect(helper).not.toContain('Join-Path $status.targetDir ".cc-haha-migration-$($status.id)"')
    expect(helper).toContain('unavailable-historical-drive')
  })

  test('selects profile roots lexically and treats cache names case-sensitively', () => {
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const resolver = helper.slice(helper.indexOf('function Resolve-UserDataDirectory {'), helper.indexOf('function Assert-JournalProperties {'))
    expect(resolver).toContain('[IO.Path]::GetFullPath($Current)')
    expect(resolver).toContain('[IO.Path]::GetFullPath($Published)')
    expect(resolver).not.toContain('Test-SamePath')
    expect(resolver).toContain('$caches -cnotcontains $_.Name')
    expect(helper).toContain('unused-unc-roaming')
    expect(helper).toContain("@('logs', 'Cache', 'LOGS', 'cache')")
    expect(helper).toContain('cache or unknown root selection changed data')
  })

  test('terminal acceptance still precedes shared-install and process safety checks', () => {
    const helper = readFileSync('desktop/build/recover-legacy-install-data.ps1', 'utf8')
    const recovery = helper.slice(helper.indexOf('function Invoke-LegacyRecovery {'), helper.indexOf('function Assert-SelfTest {'))
    expect(recovery).toMatch(/Assert-MigrationJournalAllowsRecovery[\s\S]*Get-UnsafeLegacySource[\s\S]*Assert-NoUndiscoveredLegacySources[\s\S]*untrusted-elevated[\s\S]*Assert-NoRunningApplication[\s\S]*Invoke-InstallerStorageRecovery[\s\S]*Assert-NoRunningApplication/)
    const journalGate = helper.slice(helper.indexOf('function Assert-MigrationJournalAllowsRecovery {'), helper.indexOf('function Invoke-LegacyRecovery {'))
    expect(journalGate).not.toMatch(/Remove-Item|Copy-VerifiedTree|Write-AppModeAtomically|Assert-TreeManifestsEqual/)
    expect(helper).toContain('terminal journal bypassed process uncertainty protection')
  })

  test('selects exactly one current Windows artifact for the requested architecture', () => {
    const smoke = readFileSync('desktop/scripts/windows-installer-smoke.ps1', 'utf8')
    const config = JSON.parse(readFileSync('desktop/package.json', 'utf8'))
    expect(config.build.artifactName).toBe('EchoFlow-AgentMates-${version}-${os}-${arch}.${ext}')
    expect(smoke).toContain('"EchoFlow-AgentMates-*-win-$Arch.exe"')
    expect(smoke).toContain('if ($installers.Count -ne 1)')
    expect(smoke).not.toContain('Claude-Code-Haha-*-Windows-')
  })

  test('does not compile native path helpers at install time', () => {
    const recoveryHelper = readFileSync(
      'desktop/build/recover-legacy-install-data.ps1',
      'utf8',
    )

    expect(recoveryHelper).not.toContain('Add-Type')
    expect(recoveryHelper).toContain('function Assert-NoReparsePointInPath')
    expect(recoveryHelper).toContain('$rootAttributes = [IO.File]::GetAttributes($current)')
    expect(recoveryHelper).toContain(
      'contains a reparse point and cannot be recovered safely',
    )
    expect(recoveryHelper).toContain('function Get-CanonicalPathIdentity')
    expect(recoveryHelper).toContain('System32\\mountvol.exe')
    expect(recoveryHelper).toContain('SUBST aliases cannot be recovered safely')
    expect(recoveryHelper).toContain('Possible 8.3 path alias cannot be proven safe')
    expect(recoveryHelper).toContain('Alternate path alias cannot be recovered safely')
    expect(recoveryHelper).toContain('Get-ChildItem -LiteralPath $current -Force')
    expect(recoveryHelper).toContain("([string]$_.Name).Equals($segment")
    expect(recoveryHelper).toContain("Join-Path $testRoot 'project~notes'")
    expect(recoveryHelper).toContain("Join-Path $testRoot 'MISSIN~1'")
    expect(recoveryHelper).not.toContain("'PROGRA~1'")
    expect(recoveryHelper).toContain('possible 8.3 alias did not fail closed')
    expect(recoveryHelper).toContain('legal long directory name containing a tilde')
    expect(recoveryHelper).toContain('extended volume alias did not fail closed')
    expect(recoveryHelper).toContain('SUBST alias did not fail closed')
  })

  test('skips PowerShell only for a proven default per-user installation', () => {
    const installerHook = readFileSync('desktop/build/installer.nsh', 'utf8')
    const fastPathStart = installerHook.indexOf(
      'Function AgentMatesCanSkipLegacyRecovery',
    )
    const recoveryCall = installerHook.indexOf(
      'UAC_AsUser_Call Function AgentMatesRecoverLegacy',
    )

    expect(fastPathStart).toBeGreaterThan(-1)
    expect(fastPathStart).toBeLessThan(recoveryCall)
    expect(installerHook).toMatch(
      /Function AgentMatesCanSkipLegacyRecovery[\s\S]*\$8 != "trusted-user"/,
    )
    expect(installerHook).toMatch(
      /StrCpy \$8 "trusted-user"[\s\S]*UAC_IsAdmin[\s\S]*StrCpy \$8 "untrusted-elevated"[\s\S]*UAC_IsInnerInstance[\s\S]*StrCpy \$8 "trusted-uac-outer"[\s\S]*Call AgentMatesCanSkipLegacyRecovery/,
    )
    expect(installerHook).toContain(
      '$agentMatesPerUserInstallLocation == ""',
    )
    expect(installerHook).toContain(
      '$agentMatesPerMachineInstallLocation != ""',
    )
    expect(installerHook).toContain(
      '$agentMatesPerMachineUninstallString != ""',
    )
    expect(installerHook).toContain(
      'StrCmp $agentMatesPerUserInstallLocation $INSTDIR',
    )
    expect(installerHook).toContain('ReadEnvStr $R0 CLAUDE_CONFIG_DIR')
    expect(installerHook).toContain(
      'IfFileExists "$agentMatesPerUserInstallLocation\\CLAUDE_CONFIG_DIR\\*.*"',
    )
    const strictDefault = installerHook.match(/Function AgentMatesIsStrictDefaultMode\r?\n([\s\S]*?)FunctionEnd/)?.[1] ?? ''
    const fastPath = installerHook.match(/Function AgentMatesCanSkipLegacyRecovery\r?\n([\s\S]*?)FunctionEnd/)?.[1] ?? ''
    expect(strictDefault).toMatch(/FileOpen \$\w+ \$\w+ r/)
    expect(strictDefault).toContain('\'{$\\n\'')
    expect(strictDefault).toContain('\'  "mode": "default",$\\n\'')
    expect(strictDefault).toContain('\'  "portable_dir": null$\\n\'')
    expect(strictDefault).toContain("'}'")
    expect(strictDefault.match(/FileRead /g)).toHaveLength(5)
    expect(strictDefault).toMatch(/FileRead[^\r\n]+\s+IfErrors 0 /)
    expect(strictDefault).toMatch(/FileClose \$\w+/)
    for (const root of ['$R1', '$R2']) {
      expect(fastPath).toContain(`StrCpy $R3 ${root}`)
    }
    expect(fastPath).toContain('Push "$R3\\${ECHOFLOW_PRODUCT_NAME}\\app-mode.json"')
    expect(fastPath.match(/Call AgentMatesIsStrictDefaultMode/g)).toHaveLength(1)
    expect(fastPath).not.toContain('IfFileExists "$R2\\${ECHOFLOW_PRODUCT_NAME}\\app-mode.json" agentmates_skip_recovery_done')
    expect(fastPath).toContain('Push "$R2\\${ECHOFLOW_PRODUCT_NAME}\\${ECHOFLOW_PRODUCT_CONFIG_DIR}\\migrations"\n  Push "writers"\n  Call AgentMatesIsAbsentOrEmptyDirectory\n  Pop $R3\n  StrCmp $R3 "1" 0 agentmates_skip_recovery_done')
    expect(installerHook).toMatch(
      /Call AgentMatesCanSkipLegacyRecovery[\s\S]*No legacy data candidates found for the registered per-user installation[\s\S]*UAC_AsUser_Call Function AgentMatesRecoverLegacy/,
    )
  })

  test.skipIf(process.platform !== 'win32')('executes the actual no-CLR fast path with isolated Local and Roaming fixtures', () => {
    const compiler = process.env.CC_HAHA_TEST_MAKENSIS ?? path.join(
      process.env.LOCALAPPDATA ?? '', 'electron-builder', 'Cache', 'nsis',
      'nsis-3.0.4.1-nsis-3.0.4.1', 'Bin', 'makensis.exe',
    )
    if (!existsSync(compiler)) throw new Error('Native recovery regression requires the cached NSIS compiler or CC_HAHA_TEST_MAKENSIS')
    const installer = readFileSync('desktop/build/installer.nsh', 'utf8')
    const functions = ['AgentMatesIsStrictDefaultMode', 'AgentMatesIsAbsentOrEmptyDirectory', 'AgentMatesCanSkipLegacyRecovery']
      .map(name => {
        const body = installer.match(new RegExp(`Function ${name}\\r?\\n[\\s\\S]*?FunctionEnd`))?.[0]
        if (!body) throw new Error(`Missing native function ${name}`)
        return body
      }).join('\n')
    const root = mkdtempSync(path.join(tmpdir(), 'echoflow-nsis-recovery-'))
    const defaultMode = '{\n  "mode": "default",\n  "portable_dir": null\n}'
    const identity = JSON.parse(readFileSync('brand/product.json', 'utf8'))
    const aliasScenarios = [identity.slug, identity.storageName, 'echoflow-code', ...identity.legacyDesktopPackageNames].flatMap(name =>
      ['empty', 'default', 'portable', 'journal', 'file', 'junction'].map(state => `alias-${name}-${state}`))
    const scenarios = [
      'default', 'empty-other', 'absent-mode', 'implicit-default', 'implicit-default-empty-other',
      'implicit-default-dual-root', 'implicit-default-journal', 'implicit-default-legacy',
      'implicit-default-junction', 'mode-directory', 'dual-default', 'other-cache', 'other-file', 'other-junction',
      'portable', 'broken', 'crlf', 'bom', 'final-newline', 'extra-field', 'uppercase', 'truncated', 'locked-mode',
      'journal', 'other-journal', 'journal-directory', 'legacy-data', 'elevated', 'inner-uac',
      'different-install', 'machine-install', 'machine-uninstaller', 'config-env', 'managed-env',
      'local-transaction', 'local-empty-writers', 'local-writer-receipt', 'local-linked-writers', 'local-writers-file',
      ...aliasScenarios,
    ]
    const executable = path.join(root, 'probe.exe')
    const trace = path.join(root, 'trace.txt')
    const expected: string[] = []
    const sections: string[] = []
    try {
      for (const kind of ['Local', 'Roaming']) {
        for (const scenario of scenarios) {
          if (kind === 'Roaming' && scenario.startsWith('local-')) continue
          const name = `${kind}-${scenario}`
          const fixture = path.join(root, name)
          const selected = path.join(fixture, kind, identity.name)
          const other = path.join(fixture, kind === 'Local' ? 'Roaming' : 'Local', identity.name)
          const install = path.join(fixture, 'install')
          mkdirSync(selected, { recursive: true })
          mkdirSync(install, { recursive: true })
          const modeFile = path.join(selected, 'app-mode.json')
          const modes: Record<string, string> = {
            portable: defaultMode.replace('default', 'portable'), broken: '{broken',
            crlf: defaultMode.replaceAll('\n', '\r\n'), bom: String.fromCharCode(0xfeff) + defaultMode,
            'final-newline': `${defaultMode}\n`, 'extra-field': defaultMode.replace('null\n', 'null,\n  "extra": true\n'),
            uppercase: defaultMode.replace('default', 'DEFAULT'), truncated: defaultMode.slice(0, -1),
          }
          const hasModeFile = scenario !== 'absent-mode' && !scenario.startsWith('implicit-default') && scenario !== 'mode-directory'
          if (hasModeFile) writeFileSync(modeFile, modes[scenario] ?? defaultMode)
          if (scenario === 'mode-directory') mkdirSync(modeFile)
          if (scenario.startsWith('implicit-default')) {
            writeFileSync(path.join(selected, 'preferences.json'), '{"theme":"dark"}')
            writeFileSync(path.join(selected, 'window-state.json'), '{"width":1000}')
          }
          if (scenario === 'implicit-default-junction') {
            rmSync(selected, { recursive: true })
            symlinkSync(install, selected, 'junction')
            writeFileSync(path.join(install, 'preferences.json'), '{}')
          }
          if (['empty-other', 'dual-default', 'other-cache', 'other-journal', 'implicit-default-empty-other', 'implicit-default-dual-root'].includes(scenario)) mkdirSync(other, { recursive: true })
          if (scenario === 'implicit-default-dual-root') writeFileSync(path.join(other, 'preferences.json'), '{}')
          if (scenario === 'dual-default') writeFileSync(path.join(other, 'app-mode.json'), defaultMode)
          if (scenario === 'other-cache') mkdirSync(path.join(other, 'Cache'))
          if (scenario === 'other-file') {
            mkdirSync(path.dirname(other), { recursive: true })
            writeFileSync(other, 'not a directory')
          }
          if (scenario === 'other-junction') {
            mkdirSync(path.dirname(other), { recursive: true })
            symlinkSync(install, other, 'junction')
          }
          if (['journal', 'implicit-default-journal'].includes(scenario)) writeFileSync(path.join(selected, 'data-migration-v1.json'), '{"version":1,"status":{"stage":"completed"}}')
          if (scenario === 'other-journal') writeFileSync(path.join(other, 'data-migration-v1.json'), '{}')
          if (scenario === 'journal-directory') mkdirSync(path.join(selected, 'data-migration-v1.json'))
          if (scenario.startsWith('local-')) {
            const directory = path.join(fixture, 'Local', identity.name, identity.configDir, 'migrations')
            mkdirSync(directory, { recursive: true })
            const writers = path.join(directory, 'writers')
            if (scenario === 'local-linked-writers') {
              symlinkSync(install, writers, 'junction')
            } else if (scenario === 'local-writers-file') {
              writeFileSync(writers, 'not a directory')
            } else {
              mkdirSync(writers)
              if (scenario !== 'local-empty-writers') {
                const token = '12345678-1234-1234-1234-123456789abc'
                writeFileSync(path.join(writers, `424242-${token}.json`), JSON.stringify({ version: 1, host: 'fixture', pid: 424242, token }))
              }
            }
            if (scenario === 'local-transaction') {
              const transaction = path.join(directory, '11111111-2222-4333-8444-555555555555')
              mkdirSync(transaction)
              writeFileSync(path.join(transaction, 'journal.json'), '{"state":"cleanup-required"}')
            }
          }
          if (['legacy-data', 'implicit-default-legacy'].includes(scenario)) {
            mkdirSync(path.join(install, 'CLAUDE_CONFIG_DIR'))
            writeFileSync(path.join(install, 'CLAUDE_CONFIG_DIR', 'settings.json'), 'must survive')
          }
          if (scenario.startsWith('alias-')) {
            const name = [identity.slug, identity.storageName, 'echoflow-code', ...identity.legacyDesktopPackageNames].find(name => scenario.startsWith(`alias-${name}-`))!
            const state = scenario.slice(`alias-${name}-`.length)
            const alias = path.join(fixture, kind, name)
            if (state === 'file') writeFileSync(alias, 'not a directory')
            else if (state === 'junction') symlinkSync(install, alias, 'junction')
            else {
              mkdirSync(alias, { recursive: true })
              if (state === 'journal') writeFileSync(path.join(alias, 'data-migration-v1.json'), '{broken')
              if (state === 'default' || state === 'portable') writeFileSync(path.join(alias, 'app-mode.json'), defaultMode.replace('default', state))
            }
          }
          const succeeds = ['default', 'empty-other', 'absent-mode', 'implicit-default', 'implicit-default-empty-other', 'local-empty-writers', 'local-writer-receipt'].includes(scenario)
            || (scenario.startsWith('alias-') && scenario.endsWith('-empty'))
          const errorFlag = scenarios.indexOf(scenario) % 2
          expected.push(`${name}|${Number(succeeds)}|${errorFlag}|r0|r1|r2|r3|r4|r5|r6|r7|stack-sentinel`)
          sections.push(String.raw`
  System::Call 'kernel32::SetEnvironmentVariable(w "APPDATA", w "${path.join(fixture, 'Roaming')}")'
  System::Call 'kernel32::SetEnvironmentVariable(w "LOCALAPPDATA", w "${path.join(fixture, 'Local')}")'
  System::Call 'kernel32::SetEnvironmentVariable(w "CLAUDE_CONFIG_DIR", w "${scenario === 'config-env' ? install : ''}")'
  System::Call 'kernel32::SetEnvironmentVariable(w "CC_HAHA_APP_PORTABLE_DIR", w "${scenario === 'managed-env' ? '1' : ''}")'
  StrCpy $INSTDIR "${install}"
  StrCpy $agentMatesPerUserInstallLocation "${scenario === 'different-install' ? root : install}"
  StrCpy $agentMatesPerMachineInstallLocation "${scenario === 'machine-install' ? install : ''}"
  StrCpy $agentMatesPerMachineUninstallString "${scenario === 'machine-uninstaller' ? 'uninstall.exe' : ''}"
  StrCpy $8 "${scenario === 'elevated' ? 'untrusted-elevated' : scenario === 'inner-uac' ? 'trusted-uac-outer' : 'trusted-user'}"
  ${scenario === 'locked-mode' ? `System::Call 'kernel32::CreateFileW(w "${modeFile}", i 0x80000000, i 0, p 0, i 3, i 0, p 0) p.s'\n  Pop $lockedHandle` : ''}
  StrCpy $R0 r0
  StrCpy $R1 r1
  StrCpy $R2 r2
  StrCpy $R3 r3
  StrCpy $R4 r4
  StrCpy $R5 r5
  StrCpy $R6 r6
  StrCpy $R7 r7
  Push stack-sentinel
  ${errorFlag ? 'SetErrors' : 'ClearErrors'}
  Call AgentMatesCanSkipLegacyRecovery
  Pop $0
  StrCpy $1 0
  IfErrors 0 +2
    StrCpy $1 1
  Pop $3
  ${scenario === 'locked-mode' ? "System::Call 'kernel32::CloseHandle(p $lockedHandle)'" : ''}
  ${hasModeFile ? `System::Call 'kernel32::CreateFileW(w "${modeFile}", i 0x80000000, i 0, p 0, i 3, i 0, p 0) p.s'
  Pop $2
  StrCmp $2 -1 0 +3
    SetErrorLevel 97
    Quit
  System::Call 'kernel32::CloseHandle(p r2)'` : ''}
  FileWrite $traceHandle "${name}|$0|$1|$R0|$R1|$R2|$R3|$R4|$R5|$R6|$R7|$3$\n"
`)
        }
      }
      const source = path.join(root, 'probe.nsi')
      writeFileSync(source, String.raw`
Unicode true
RequestExecutionLevel user
SilentInstall silent
Name "Isolated recovery fast-path regression"
OutFile "${executable}"
!include "LogicLib.nsh"
!include "${path.resolve('desktop/build/product-identity.generated.nsh')}"
Var agentMatesPerUserInstallLocation
Var agentMatesPerMachineInstallLocation
Var agentMatesPerMachineUninstallString
Var traceHandle
Var lockedHandle
${functions}
Section
  FileOpen $traceHandle "${trace}" w
${sections.join('\n')}
  FileClose $traceHandle
SectionEnd
`)
      const env = { ...createSandboxedTestEnvironment(path.join(root, 'home')), COMPLUS_Version: 'v0.0.0-test-invalid-clr' }
      const compiled = spawnSync(compiler, ['/V2', source], { env, encoding: 'utf8', timeout: 30_000 })
      expect(compiled.error, compiled.stderr || compiled.stdout).toBeUndefined()
      expect(compiled.status, compiled.stderr || compiled.stdout).toBe(0)
      const run = spawnSync(executable, ['/S'], { env, timeout: 30_000, windowsHide: true })
      expect(run.error).toBeUndefined()
      expect(run.status).toBe(0)
      expect(readFileSync(trace, 'utf8').trim().split(/\r?\n/)).toEqual(expected)
    } finally {
      removeWindowsInstallerFixture(root)
    }
  }, 90_000)

  test('launches the fresh install twice at the isolated default storage root before seeding a legacy profile', () => {
    const smoke = readFileSync('desktop/scripts/windows-installer-smoke.ps1', 'utf8')
    const launch = smoke.match(/function Invoke-InstalledApplicationSmoke \{[\s\S]*?^\}/m)?.[0] ?? ''
    expect(launch).toMatch(/Join-Path \$(?:localAppData|env:LOCALAPPDATA) (?:'EchoFlow AgentMates'|\$productIdentity\.name)/)
    expect(launch).toMatch(/\$serverStateFile = Join-Path \$configDir 'desktop-server-state\.json'/)
    expect(launch).toMatch(/Remove-Item Env:CLAUDE_CONFIG_DIR[^\r\n]*[\s\S]*Start-Process -FilePath \$FilePath/)
    expect(launch).not.toMatch(/\$env:CLAUDE_CONFIG_DIR\s*=/i)
    expect(smoke).toMatch(/\$localAppData = Join-Path \$testRoot 'AppData\\Local'[\s\S]*\$env:LOCALAPPDATA = \$localAppData[\s\S]*-Stage 'Fresh install'[^\r\n]*[\s\S]*?Invoke-InstalledApplicationSmoke[\s\S]*?-IsolatedUserProfile \$userProfile\r?\n[\s\S]*?WriteAllText\(\$legacyModeFile,/)
    const fresh = smoke.match(/-Stage 'Fresh install'[\s\S]*?(?=\r?\n  Invoke-LegacyRecoveryDiagnostic\b)/)?.[0] ?? ''
    expect(fresh.match(/Invoke-InstalledApplicationSmoke\b/g)).toHaveLength(2)
    expect(fresh).toMatch(/Invoke-InstalledApplicationSmoke[\s\S]*WriteAllText\(\$freshSentinel,[\s\S]*Invoke-InstalledApplicationSmoke[\s\S]*ReadAllText\(\$freshSentinel\)[\s\S]*Move-Item/)
  })

  test('exercises the packaged installer recovery bridge with an install-contained source', () => {
    const smoke = readFileSync('desktop/scripts/windows-installer-smoke.ps1', 'utf8')
    const diagnostic = smoke.match(/function Invoke-LegacyRecoveryDiagnostic \{[\s\S]*?^\}/m)?.[0] ?? ''
    expect(diagnostic).toMatch(/Join-Path \$installDir 'resources\\installer-recovery\\installer-storage-recovery-x86_64-pc-windows-msvc\.exe'/)
    const staged = diagnostic.match(/\$(\w+) = Join-Path \$testRoot '[^'\\]+'\s*\r?\n[^]*?Copy-Item -LiteralPath \$\w+ -Destination \$\1\b/)
    expect(staged?.[1], 'copy the packaged executable to a fixture path outside the protected install').toBeDefined()
    expect(diagnostic).toMatch(new RegExp(`'-RecoveryBridge',\\s+\\$${staged?.[1]}\\b`))
    expect(diagnostic).toMatch(/Join-Path \$\w+ 'CLAUDE_CONFIG_DIR'[\s\S]*settings\.json[\s\S]*\$output = @\(& \$windowsPowerShell @arguments/)
    expect(diagnostic).toMatch(/\$exitCode -ne 20/)
    expect(diagnostic).toContain('Installer storage recovery stopped: Storage migration blocked: Windows native')
    expect(diagnostic).toMatch(/Get-FileHash[\s\S]*\$exitCode -ne 20[\s\S]*Get-FileHash/)
    expect(smoke).toMatch(/^  Invoke-LegacyRecoveryDiagnostic\b/m)
  })

  test('reports legacy startup separately and verifies packaged reinstall preserves the profile', () => {
    const smoke = readFileSync('desktop/scripts/windows-installer-smoke.ps1', 'utf8')
    expect(smoke).toMatch(/\$freshStorage = Join-Path \$localAppData \$productIdentity\.name[\s\S]*?Move-Item -LiteralPath \$freshStorage[\s\S]*?Invoke-LegacyRecoveryDiagnostic\s+[\s\S]*?\[IO\.File\]::WriteAllText\(\$legacyModeFile,/)
    expect(smoke).toMatch(/-Stage 'Legacy-package profile reinstall'[^\r\n]*[\s\S]*?Get-FileHash -LiteralPath \$legacyModeFile[\s\S]*?created competing state/)
    expect(smoke).toMatch(/\$results\['legacy-profile-startup'\] = \[ordered\]@\{ status = 'unexercised'; reason = 'Windows native per-PID inventory/)
    expect(smoke).toContain("@($windowLog, $serverStateFile)")
    expect(smoke).toContain("'legacy-profile', 'package-profile'")
  })

  test.each(['unmarked', 'owned'] as const)('legacy portable startup and retry preserve the original %s selection', async (ownership) => {
    const childFixture = process.platform === 'win32' && process.env.ECHOFLOW_TEST_LEGACY_PORTABLE_CHILD === '1'
    const root = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'echoflow-legacy-portable-'))
    if (process.platform === 'win32' && !childFixture) {
      // Cleanup must run after Bun releases the active-root SQLite file at process exit.
      try {
        await promisify(execFile)(process.execPath, [
          'test', './scripts/pr/windows-installer-recovery.test.ts',
          '-t', `legacy portable startup and retry preserve the original ${ownership} selection`,
        ], {
          env: createSandboxedTestEnvironment(path.join(root, 'child-home'), { ECHOFLOW_TEST_LEGACY_PORTABLE_CHILD: '1' }),
          timeout: 30_000, windowsHide: true,
        })
      } finally {
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      }
      return
    }
    const env = { APPDATA: path.join(root, 'Roaming'), LOCALAPPDATA: path.join(root, 'Local') }
    const identity = JSON.parse(readFileSync('brand/product.json', 'utf8'))
    const legacy = path.join(env.APPDATA, identity.legacyDesktopPackageNames[0])
    const portable = path.join(root, 'legacy portable data')
    const modeFile = path.join(legacy, 'app-mode.json')
    const mode = JSON.stringify({ mode: 'portable', portable_dir: portable })
    const sentinel = path.join(portable, 'profile-sentinel.txt')
    const defaultRoot = path.join(env.LOCALAPPDATA, identity.name)
    const app = {
      getPath: (name: 'userData' | 'exe' | 'home') =>
        ({ userData: path.join(env.APPDATA, identity.name), exe: path.join(root, 'install', `${identity.name}.exe`), home: root })[name],
      commandLine: { hasSwitch: () => false, getSwitchValue: () => '' },
    }
    try {
      mkdirSync(legacy, { recursive: true })
      mkdirSync(portable)
      writeFileSync(modeFile, mode)
      writeFileSync(sentinel, 'legacy-profile-must-survive')
      if (ownership === 'owned') writeFileSync(path.join(portable, 'app.json'), JSON.stringify(buildEchoFlowOwnershipMarker()))
      const refusal = ownership === 'owned'
        ? 'Storage migration blocked: Windows native per-PID completeness evidence is required'
        : `Unproven or future storage ownership: ${portable}`
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const launch = discoverDesktopStorage(app, env, 'win32', root)
        expect(launch.binding.root).toBe(portable)
        await expect(initializeDesktopStorage(launch, {
          platform: 'win32',
          assertQuiescent: roots => {
            expect(roots).toEqual([portable, legacy])
            return assertWindowsMigrationInventory({ version: 1, roots, ownedPids: [process.pid], ownerPatterns: [] })
          },
        }, async () => { throw new Error('Unexpected restricted startup') })).rejects.toThrow(refusal)
        expect(readdirSync(legacy)).toEqual(['app-mode.json'])
        expect(readFileSync(modeFile, 'utf8')).toBe(mode)
        expect(readFileSync(sentinel, 'utf8')).toBe('legacy-profile-must-survive')
        expect(existsSync(defaultRoot)).toBe(false)
        expect(existsSync(path.join(portable, 'desktop-server-state.json'))).toBe(false)
      }
    } finally {
      if (!childFixture) rmSync(root, { recursive: true, force: true })
    }
  }, 40_000)

  test('keeps no-CLR default and portable upgrade cases in Windows smoke', () => {
    const installerSmoke = readFileSync(
      'desktop/scripts/windows-installer-smoke.ps1',
      'utf8',
    )

    expect(installerSmoke).toContain("$env:COMPLUS_Version = 'v0.0.0-test-invalid-clr'")
    expect(installerSmoke).toContain('Test-IsProcessElevated')
    expect(installerSmoke).toContain('Elevated installer refusal without CLR')
    expect(installerSmoke).toMatch(
      /Elevated installer refusal without CLR' -ExpectedExitCode 20/,
    )
    expect(installerSmoke).toContain('Trusted-user default-mode reinstall without CLR')
    expect(installerSmoke).toContain('Portable reinstall without CLR')
    expect(installerSmoke).toMatch(
      /Portable reinstall without CLR' -ExpectedExitCode 20/,
    )
    expect(installerSmoke).toContain('Invoke-ProcessExpectFailure')
    expect(installerSmoke).toContain('must-survive-failed-upgrade')
    expect(installerSmoke).toContain('Invoke-NoClrProfileSmoke')
    expect(installerSmoke).toContain('./scripts/pr/windows-installer-recovery.test.ts')
    for (const fixture of ['default-absent-other', 'default-empty-other', 'dual-root', 'other-root-content', 'portable-mode', 'bad-mode', 'journal']) {
      expect(installerSmoke).toContain(`'${fixture}'`)
    }
    expect(installerSmoke).toContain('New-Object Text.UTF8Encoding($false)')
    expect(installerSmoke).toContain('saved-profile-fixtures')
    expect(installerSmoke).toContain('Move-Item -LiteralPath (Join-Path $backupRoot $kind) -Destination $profiles[$kind]')
  })
})
