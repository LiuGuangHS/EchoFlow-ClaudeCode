import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { PRODUCT_IDENTITY } from '../src/utils/productIdentity.generated'
import { buildMessage, carryForwardApk, deliverBuild, describeApk, EAS_CLI_VERSION, findReusableBuild, fingerprintInputs, isBuildInput, parseDelivery, planDelivery, selectReusableBuild, submissionAlreadyFinished, type Delivery } from './mobile-release'

const commit = 'a'.repeat(40)
const fingerprint = 'b'.repeat(64)
const buildId = '12345678-1234-1234-1234-123456789abc'
const delivery: Delivery = { schemaVersion: 1, platform: 'ios', tag: 'v1.2.0', commit, fingerprint, version: '0.1.0', buildId, destination: 'app-store-connect', deliveredAt: '2026-10-25T12:00:00Z' }
const input = { platform: 'ios' as const, tag: 'v1.3.0', commit: 'c'.repeat(40), fingerprint, version: '0.1.0', deliveries: [delivery] }

describe('mobile release planning', () => {
  test('checks the exact tag identity before installing or delivering mobile inputs', () => {
    const workflow = parse(readFileSync('.github/workflows/release-mobile.yml', 'utf8'))
    const steps = workflow.jobs.deliver.steps
    const checkout = steps.findIndex((step: any) => step.uses === 'actions/checkout@v5')
    const bun = steps.findIndex((step: any) => step.uses === 'oven-sh/setup-bun@v2')
    const identity = steps.findIndex((step: any) => step.run === 'bun run check:product-identity')
    const install = steps.findIndex((step: any) => step.name === 'Install mobile dependencies')
    expect(steps[checkout].with.ref).toBe('refs/tags/${{ inputs.release_tag }}')
    expect(identity).toBeGreaterThan(bun)
    expect(identity).toBeLessThan(install)
    expect(steps[identity].if).toBeUndefined()
    expect(steps[identity]['continue-on-error']).toBeUndefined()
  })
  test('desktop-only shared changes skip mobile while transitive runtime dependencies require a release', () => {
    const sources: Record<string, string> = {
      'mobile/src/app/index.tsx': 'export { value } from "../../../src/shared/mobileEntry"',
      'mobile/src/app/index.test.ts': 'import "../../../src/shared/desktopOnly"',
      'src/shared/mobileEntry.ts': 'export { value } from "./nested/value.js"',
      'src/shared/nested/value.ts': 'export const value = 1',
      'src/shared/desktopOnly.ts': 'export const timeout = 5',
    }
    const tree = ['mobile/app.json', ...Object.keys(sources)].map(path => `100644 blob ${commit}\t${path}\0`).join('')
    const context = { platform: 'ios' as const, projectId: buildId, owner: 'test', packageManager: 'bun@1.4.3' }
    const readSource = (path: string) => sources[path]!
    const before = fingerprintInputs(tree, context, readSource)
    const changed = (path: string) => tree.replace(`${commit}\t${path}\0`, `${'d'.repeat(40)}\t${path}\0`)
    const desktopOnly = fingerprintInputs(changed('src/shared/desktopOnly.ts'), context, readSource)
    expect(desktopOnly).toBe(before)
    expect(planDelivery({ ...input, fingerprint: desktopOnly, deliveries: [{ ...delivery, fingerprint: before }] }).build).toBe(false)
    const mobile = fingerprintInputs(changed('src/shared/nested/value.ts'), context, readSource)
    expect(mobile).not.toBe(before)
    expect(() => planDelivery({ ...input, fingerprint: mobile, deliveries: [{ ...delivery, fingerprint: before }] })).toThrow('version bump')
    expect(planDelivery({ ...input, fingerprint: mobile, version: '0.1.1', deliveries: [{ ...delivery, fingerprint: before }] }).build).toBe(true)
  })
  test('shared dependencies include require, dynamic imports, native indexes and assets but ignore type-only imports', () => {
    const sources: Record<string, string> = {
      'mobile/src/entry.ts': 'import type { Settings } from "../../src/shared/types"; export const load = () => import("../../src/shared/feature")',
      'src/shared/feature/index.ts': 'export const value = require("../data.json")',
      'src/shared/feature/index.ios.ts': 'export const value = require("../ios-data.json")',
      'src/shared/feature/index.native.ts': 'export { load } from "../../../mobile/src/entry"',
      'src/shared/data.json': '{}',
      'src/shared/ios-data.json': '{}',
      'src/shared/types.ts': 'export type Settings = string',
    }
    const tree = ['mobile/app.json', ...Object.keys(sources)].map(path => `100644 blob ${commit}\t${path}\0`).join('')
    const context = { platform: 'ios' as const, projectId: buildId, owner: 'test', packageManager: 'bun@1.4.3' }
    const readSource = (path: string) => sources[path]!
    const before = fingerprintInputs(tree, context, readSource)
    for (const path of Object.keys(sources).filter(path => path !== 'src/shared/types.ts')) {
      const changed = tree.replace(`${commit}\t${path}\0`, `${'d'.repeat(40)}\t${path}\0`)
      expect(fingerprintInputs(changed, context, readSource)).not.toBe(before)
    }
    expect(fingerprintInputs(tree.replace(`${commit}\tsrc/shared/types.ts`, `${'d'.repeat(40)}\tsrc/shared/types.ts`), context, readSource)).toBe(before)
    expect(() => fingerprintInputs(tree, context, path => path === 'mobile/src/entry.ts' ? 'import "../../src/shared/missing"' : readSource(path))).toThrow('Cannot resolve mobile build dependency')
  })
  test('desktop-only release skips mobile, using last successful delivery rather than previous desktop tag', () => {
    expect(planDelivery(input)).toMatchObject({ build: false, carry: false, previous: delivery })
  })
  test('an unchanged Android APK is carried to the new release, but never re-attached on a retry of the same tag', () => {
    const apk = { ...delivery, platform: 'android' as const, destination: 'github-release' as const, asset: 'echoflow-code-mobile-0.1.0-test.apk', sha256: fingerprint }
    expect(planDelivery({ ...input, platform: 'android', deliveries: [apk] })).toMatchObject({ build: false, carry: true, previous: apk })
    expect(planDelivery({ ...input, platform: 'android', tag: apk.tag, commit, deliveries: [apk] }).carry).toBeFalsy()
  })
  test('first platform delivery builds, including when the other platform already succeeded', () => {
    expect(planDelivery({ ...input, platform: 'android' })).toMatchObject({ build: true })
    expect(planDelivery({ ...input, deliveries: [] })).toMatchObject({ build: true })
  })
  test('failed release without success manifest does not advance baseline', () => {
    expect(planDelivery({ ...input, tag: 'v1.4.0', fingerprint: 'd'.repeat(64), version: '0.2.0' })).toMatchObject({ build: true, previous: delivery })
  })
  test('retry of successful platform is idempotent and changed delivered tags are rejected', () => {
    expect(planDelivery({ ...input, tag: delivery.tag, commit })).toMatchObject({ build: false })
    expect(() => planDelivery({ ...input, tag: delivery.tag })).toThrow('different mobile inputs')
  })
  test('unchanged marketing version with new inputs and rollback both fail before spending quota', () => {
    expect(() => planDelivery({ ...input, fingerprint: 'd'.repeat(64) })).toThrow('version bump')
    expect(() => planDelivery({ ...input, version: '0.0.9' })).toThrow('older mobile version')
  })
  test('manifest reader accepts current branding and preserves historical APK names without relaxing asset validation', () => {
    const android = { ...delivery, platform: 'android', destination: 'github-release', sha256: fingerprint }
    for (const asset of [`${PRODUCT_IDENTITY.slug}-mobile-0.1.0-test.apk`, 'echoflow-code-mobile-0.1.0-test.apk']) {
      expect(parseDelivery({ ...android, asset }).asset).toBe(asset)
    }
    for (const asset of ['other-mobile-test.apk', `${PRODUCT_IDENTITY.slug}-mobile-../test.apk`, `${PRODUCT_IDENTITY.slug}-mobile-test.aab`, `${PRODUCT_IDENTITY.slug}-mobile-.apk`]) {
      expect(() => parseDelivery({ ...android, asset })).toThrow('Invalid')
    }
  })
  test('new APK uploads use the central public artifact prefix', () => {
    expect(PRODUCT_IDENTITY.mobileArtifactPrefix).toBe(`${PRODUCT_IDENTITY.slug}-mobile`)
    expect(readFileSync('scripts/mobile-release.ts', 'utf8')).toContain('`${PRODUCT_IDENTITY.mobileArtifactPrefix}-${version}-${finished.id}.apk`')
  })
  test('manifest reader rejects unknown schema, malformed records and missing APK integrity metadata', () => {
    expect(parseDelivery(delivery)).toEqual(delivery)
    expect(() => parseDelivery({ ...delivery, schemaVersion: 2 })).toThrow('Unsupported')
    expect(() => parseDelivery({ ...delivery, commit: 'main' })).toThrow('Invalid')
    expect(() => parseDelivery({ ...delivery, platform: 'android', destination: 'github-release' })).toThrow('Invalid')
  })
  test('only complete APK metadata bound to this release can be offered for installation', () => {
    const asset = `${PRODUCT_IDENTITY.mobileArtifactPrefix}-0.1.0-${buildId}.apk`
    const android = {
      ...delivery, platform: 'android', destination: 'github-release', asset, sha256: fingerprint,
      packageName: PRODUCT_IDENTITY.mobilePackage, versionCode: 17, size: 4096,
      certificateSha256: 'c'.repeat(64),
      downloadUrl: `${PRODUCT_IDENTITY.repoUrl}/releases/download/${delivery.tag}/${asset}`,
    } satisfies Delivery
    expect(parseDelivery(android)).toEqual(android)
    for (const change of [
      { packageName: 'com.example.wrong-app' }, { versionCode: 0 }, { versionCode: 1.1 },
      { size: undefined }, { size: -1 }, { certificateSha256: 'unknown' },
      { downloadUrl: android.downloadUrl.replace(delivery.tag, 'v0.0.1') },
      { downloadUrl: android.downloadUrl.replace('github.com', 'other.example') },
      { downloadUrl: android.downloadUrl + '?other=1' },
    ]) expect(() => parseDelivery({ ...android, ...change })).toThrow('Invalid')
  })
  test('fingerprint includes mobile production inputs and build context, excludes desktop, tests and credentials', () => {
    const context = { platform: 'ios' as const, projectId: buildId, owner: 'test', packageManager: 'bun@1.4.3' }
    const base = `100644 blob ${commit}\tmobile/app.json\0`
    const hash = fingerprintInputs(base, context, () => '')
    for (const path of ['desktop/src/App.tsx', 'mobile/src/core/example.test.ts', 'mobile/README.md', 'mobile/scripts/fixture-server.ts', 'mobile/.env', 'mobile/credentials.json', 'mobile/android/build.gradle', 'mobile/ios/Podfile', 'mobile/modules/agentmates-duty/node_modules/x/index.js']) {
      expect(isBuildInput(path)).toBe(false)
      expect(fingerprintInputs(`${base}100644 blob ${commit}\t${path}\0`, context, () => '')).toBe(hash)
    }
    // A local Expo module's own native sources ship in the binary, unlike the generated projects.
    for (const path of ['mobile/src/app/index.tsx', 'mobile/plugins/withPinnedWebSockets.js', 'mobile/bun.lock', 'mobile/eas.json', 'mobile/modules/agentmates-duty/android/src/main/java/app/agentmates/duty/DutyService.kt', 'mobile/modules/agentmates-duty/android/src/main/AndroidManifest.xml']) {
      expect(isBuildInput(path)).toBe(true)
      expect(fingerprintInputs(`${base}100644 blob ${commit}\t${path}\0`, context, () => '')).not.toBe(hash)
    }
    expect(fingerprintInputs(base, { ...context, platform: 'android' }, () => '')).not.toBe(hash)
  })
})

describe('mobile delivery outcomes', () => {
  test('new builds advance the archive versionCode with the deployed signing identity, carry keeps it', () => {
    const certificateSha256 = 'd'.repeat(64)
    const previous: Delivery = { ...delivery, platform: 'android', versionCode: 16, certificateSha256, size: 4096 }
    const apk = {
      summary: `${PRODUCT_IDENTITY.mobilePackage} 17 0.1.1`,
      certificates: `Signer #1 certificate SHA-256 digest: ${certificateSha256.toUpperCase()}`,
      downloadUrl: 'https://github.com/fixture/repo/releases/download/v1.1.0/test.apk',
      size: 4096, version: '0.1.1', previous, carry: false,
    }
    expect(describeApk(apk)).toMatchObject({ certificateSha256, versionCode: 17 })
    for (const versionCode of [17, 18]) {
      expect(() => describeApk({ ...apk, previous: { ...previous, versionCode } })).toThrow('versionCode')
    }
    expect(() => describeApk({ ...apk, certificates: apk.certificates.replace('D'.repeat(64), fingerprint) })).toThrow('certificate changed')
    expect(() => describeApk({ ...apk, carry: true })).toThrow('versionCode')
    expect(() => describeApk({ ...apk, carry: true, previous: { ...previous, versionCode: 17, size: 4097 } })).toThrow('size')
  })
  const build = { id: buildId, status: 'FINISHED', platform: 'IOS', gitCommitHash: commit, appVersion: '0.1.0', message: buildMessage('ios', fingerprint), buildProfile: 'production', distribution: 'STORE' }
  test('reuses only exact successful build and refuses duplicates while still running', () => {
    const expected = { ...input, commit }
    expect(selectReusableBuild([build], expected)).toEqual(build)
    expect(selectReusableBuild([{ ...build, gitCommitHash: 'd'.repeat(40) }], expected)).toBeUndefined()
    expect(selectReusableBuild([{ ...build, message: 'manual production build' }], expected)).toBeUndefined()
    expect(selectReusableBuild([{ ...build, isForIosSimulator: true }], expected)).toBeUndefined()
    expect(() => selectReusableBuild([{ ...build, status: 'IN_PROGRESS' }], expected)).toThrow('still running')
    expect(selectReusableBuild([{ ...build, status: 'ERRORED' }], expected)).toBeUndefined()
  })
  test('retry recovers a completed submission only for the exact build and App Store app', () => {
    const uploaded = { status: 'FINISHED', submittedBuild: { id: buildId }, iosConfig: { ascAppIdentifier: '1234' } }
    expect(submissionAlreadyFinished([uploaded], buildId, '1234')).toBe(true)
    expect(submissionAlreadyFinished([uploaded], buildId, '5678')).toBe(false)
    expect(() => submissionAlreadyFinished([{ ...uploaded, status: 'IN_PROGRESS' }], buildId, '1234')).toThrow('active submission')
    expect(submissionAlreadyFinished([{ ...uploaded, status: 'ERRORED' }], buildId, '1234')).toBe(false)
  })
  test('retry reuses a matching finished build hidden by a full page of newer attempts', async () => {
    const pagesRead: number[] = []
    const newerBuilds = Array.from({ length: 50 }, () => ({ ...build, message: buildMessage('ios', 'e'.repeat(64)) }))
    const reusable = await findReusableBuild({ ...input, commit }, async (offset, limit) => {
      expect(limit).toBe(50)
      pagesRead.push(offset)
      return offset === 0 ? newerBuilds : [build]
    })
    expect(pagesRead).toEqual([0, 50])
    expect(reusable).toEqual(build)
  })
  test('a matching running build on a later page still prevents a duplicate build', async () => {
    const pagesRead: number[] = []
    const newerBuilds = Array.from({ length: 50 }, () => ({ ...build, message: 'another release fingerprint' }))
    await expect(findReusableBuild({ ...input, commit }, async offset => {
      pagesRead.push(offset)
      return offset === 0 ? newerBuilds : [{ ...build, status: 'IN_PROGRESS' }]
    })).rejects.toThrow('still running')
    expect(pagesRead).toEqual([0, 50])
  })
  test('successful upload records exact iOS build only after submission finishes', async () => {
    const calls: string[] = []
    await deliverBuild('ios', build, { submit: async id => { calls.push(`submit:${id}`) }, uploadApk: async () => { throw new Error('wrong platform') }, record: async details => { calls.push(`record:${details.buildId}`) } })
    expect(calls).toEqual([`submit:${buildId}`, `record:${buildId}`])
  })
  test('failed submission or APK upload never records success', async () => {
    for (const platform of ['ios', 'android'] as const) {
      let recorded = false
      await expect(deliverBuild(platform, { ...build, platform: platform.toUpperCase() }, {
        submit: async () => { throw new Error('upload failed') },
        uploadApk: async () => { throw new Error('upload failed') },
        record: async () => { recorded = true },
      })).rejects.toThrow('upload failed')
      expect(recorded).toBe(false)
    }
  })
  test('Android attaches APK and checksum without submitting to a store', async () => {
    const calls: string[] = []
    await deliverBuild('android', { ...build, platform: 'ANDROID' }, {
      submit: async () => { throw new Error('must not submit Android') },
      uploadApk: async () => { calls.push('apk'); return { asset: 'echoflow-code-mobile-test.apk', sha256: fingerprint } },
      record: async item => { expect(item.sha256).toBe(fingerprint); calls.push('record') },
    })
    expect(calls).toEqual(['apk', 'record'])
  })
  test('carrying an APK forward re-uses the recorded build and refuses a file that no longer matches its checksum', async () => {
    const apk: Delivery = { ...delivery, platform: 'android', destination: 'github-release', asset: 'echoflow-code-mobile-0.1.0-test.apk', sha256: fingerprint }
    const calls: string[] = []
    const effects = (sha256: string) => ({
      download: async (previous: Delivery) => { calls.push(`download:${previous.tag}`); return { path: '/tmp/apk', sha256 } },
      upload: async (path: string) => { calls.push(`upload:${path}`) },
      record: async (details: { buildId: string, asset: string, sha256: string }) => { calls.push(`record:${details.buildId}:${details.asset}:${details.sha256 === fingerprint}`) },
    })
    await carryForwardApk(apk, effects(fingerprint))
    expect(calls).toEqual(['download:v1.2.0', 'upload:/tmp/apk', `record:${buildId}:${apk.asset}:true`])
    calls.length = 0
    await expect(carryForwardApk(apk, effects('e'.repeat(64)))).rejects.toThrow('checksum')
    expect(calls).toEqual(['download:v1.2.0'])
    await expect(carryForwardApk(delivery, effects(fingerprint))).rejects.toThrow('Android APK')
  })
})

describe('release workflow wiring', () => {
  test('Release Please calls mobile only after promotion, gated by onboarding readiness', () => {
    const workflow = parse(readFileSync('.github/workflows/release-please.yml', 'utf8'))
    expect(workflow.jobs['release-mobile'].needs).toBe('promote-release')
    expect(workflow.jobs['release-mobile'].uses).toBe('./.github/workflows/release-mobile.yml')
    expect(workflow.jobs['release-mobile'].if).toContain("needs.promote-release.result == 'success'")
    expect(workflow.jobs['release-mobile'].if).toContain("vars.MOBILE_RELEASE_ENABLED == 'true'")
    expect(workflow.jobs['publish-release'].with).toMatchObject({ official_release: true, draft: false })
    const desktop = parse(readFileSync('.github/workflows/release-desktop.yml', 'utf8'))
    expect(desktop.on.workflow_call.inputs.official_release.default).toBe(false)
    expect(desktop.on.workflow_dispatch.inputs.official_release).toBeUndefined()
  })
  test('a free-only delivery rejects unverified projects, API errors and billable accounts privately', () => {
    const workflow = parse(readFileSync('.github/workflows/release-mobile.yml', 'utf8'))
    const step = workflow.jobs.deliver.steps.at(-1)
    expect(step.env.FREE_ONLY).toBe('${{ inputs.free_only == true }}')
    const check = step.run.split("<<'NODE'\n")[1].split('\nNODE')[0]
    for (const [plan, errors, owner, expected] of [
      ['price_free', undefined, 'example', 0],
      ['price_paid', undefined, 'example', 1],
      ['price_free', [{ message: 'sensitive' }], 'example', 1],
      ['price_free', undefined, 'other', 1],
      [undefined, undefined, 'example', 1],
    ] as const) {
      const payload = { errors, data: { app: { byId: { ownerAccount: { name: owner, subscription: { planId: plan } } } } } }
      const mock = 'globalThis.fetch = async () => Response.json(' + JSON.stringify(payload) + ')\n'
      const result = Bun.spawnSync(['node', '--input-type=module'], {
        stdin: Buffer.from(mock + check), env: { PATH: process.env.PATH, EXPO_OWNER: 'example', EXPO_PROJECT_ID: buildId, EXPO_TOKEN: 'fixture' },
      })
      expect(result.exitCode).toBe(expected)
      expect(result.stdout.toString() + result.stderr.toString()).not.toMatch(/sensitive|example|fixture|price_/)
    }
  })
  test('manual retry requires a tag, defaults read-only, checks out that tag and preserves platform failure', () => {
    const workflow = parse(readFileSync('.github/workflows/release-mobile.yml', 'utf8'))
    expect(workflow.on.release).toBeUndefined()
    expect(workflow.on.workflow_dispatch.inputs.release_tag.required).toBe(true)
    expect(workflow.on.workflow_dispatch.inputs.dry_run.default).toBe(true)
    expect(workflow.jobs.plan.steps[0].env.PLATFORM).toContain('vars.MOBILE_RELEASE_PLATFORM')
    expect(workflow.jobs.deliver.strategy['fail-fast']).toBe(false)
    expect(workflow.jobs.deliver.steps[0].with.ref).toBe('refs/tags/${{ inputs.release_tag }}')
    expect(workflow.concurrency['cancel-in-progress']).toBe(false)
    expect(EAS_CLI_VERSION).toBe('25.3.0')
  })
})

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function fixtureRepo(tag: string, gh: string) {
  const root = mkdtempSync(join(tmpdir(), 'mobile-release-test-'))
  dirs.push(root)
  for (const dir of ['scripts/pr', 'src/utils', 'mobile/src/config', 'mobile/src/core', 'bin', 'home', 'runner']) mkdirSync(join(root, dir), { recursive: true })
  for (const path of ['mobile/src/config/productIdentity.generated.ts', 'mobile/src/core/androidUpdateManifest.ts']) {
    writeFileSync(join(root, path), readFileSync(path))
  }
  writeFileSync(join(root, 'src/utils/productIdentity.generated.ts'), readFileSync('src/utils/productIdentity.generated.ts'))
  writeFileSync(join(root, 'scripts/pr/module-graph.ts'), readFileSync('scripts/pr/module-graph.ts'))
  writeFileSync(join(root, 'scripts/mobile-release.ts'), readFileSync('scripts/mobile-release.ts'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ packageManager: 'bun@1.4.3' }))
  writeFileSync(join(root, 'mobile/package.json'), JSON.stringify({ version: '0.1.0' }))
  writeFileSync(join(root, 'mobile/app.json'), JSON.stringify({ expo: { version: '0.1.0' } }))
  writeFileSync(join(root, 'mobile/eas.json'), '{}')
  writeFileSync(join(root, 'bin/gh'), gh, { mode: 0o755 })
  writeFileSync(join(root, 'bin/bunx'), '#!/usr/bin/env bun\nthrow new Error("EAS must not run here")\n', { mode: 0o755 })
  const env = { PATH: `${join(root, 'bin')}:${process.env.PATH}`, HOME: join(root, 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', EXPO_PROJECT_ID: buildId, EXPO_OWNER: 'fixture', ASC_APP_ID: '123456789', GITHUB_REPOSITORY: 'fixture/repo', MOBILE_RELEASE_TAG: tag, MOBILE_RELEASE_PLATFORM: 'ios' }
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'], ['-c', 'tag.gpgsign=false', 'tag', tag]]) {
    const result = Bun.spawnSync(['git', ...args], { cwd: root, env })
    expect(result.exitCode, result.stderr.toString()).toBe(0)
  }
  return { root, env }
}

function fixtureApkTools(root: string) {
  const certificateSha256 = 'd'.repeat(64)
  for (const [name, output] of Object.entries({
    unzip: 'AndroidManifest.xml',
    apkanalyzer: `${PRODUCT_IDENTITY.mobilePackage} 17 0.1.0`,
    apksigner: `Signer #1 certificate SHA-256 digest: ${certificateSha256}`,
  })) {
    writeFileSync(join(root, 'bin', name), `#!/usr/bin/env bun\nconsole.log(process.env.FIXTURE_${name} ?? ${JSON.stringify(output)})\n`, { mode: 0o755 })
  }
  return certificateSha256
}

test('the production Android runner publishes the verified build descriptor last and restores EAS config', () => {
  const { root, env } = fixtureRepo('v1.1.0', `#!/usr/bin/env bun
    import { appendFileSync, copyFileSync } from 'node:fs'
    import { basename, join } from 'node:path'
    const args = process.argv.slice(2)
    if (args.includes('--paginate')) console.log('[[]]')
    else if (args[0] === 'api') console.log(JSON.stringify({ tag_name: 'v1.1.0', draft: false, prerelease: false, assets: [] }))
    else if (args[1] === 'upload' && !args.includes('--clobber')) {
      appendFileSync(join(process.env.RUNNER_TEMP, 'uploads'), basename(args[3]) + '\\n')
      copyFileSync(args[3], join(process.env.RUNNER_TEMP, basename(args[3])))
    } else throw new Error('unexpected gh call')
  `)
  const certificateSha256 = fixtureApkTools(root)
  const runner = join(root, 'runner')
  const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root, env }).stdout.toString().trim()
  const easConfig = JSON.stringify({ cli: { appVersionSource: 'remote' }, build: { production: { autoIncrement: true } } })
  writeFileSync(join(root, 'mobile/eas.json'), easConfig)
  writeFileSync(join(root, 'bin/bunx'), `#!/usr/bin/env bun
    const args = process.argv.slice(2)
    if (args[1] === 'build:list') console.log('[]')
    else if (args[1] === 'build') console.log(JSON.stringify([{
      id: '${buildId}', status: 'FINISHED', platform: 'ANDROID', gitCommitHash: '${head}',
      appVersion: '0.1.0', message: args[args.indexOf('--message') + 1],
      buildProfile: 'production', distribution: 'STORE', artifacts: { buildUrl: 'https://fixture.invalid/release.apk' },
    }]))
    else throw new Error('unexpected EAS call')
  `, { mode: 0o755 })
  writeFileSync(join(root, 'mock-fetch.ts'), `globalThis.fetch = async url => {
    if (url !== 'https://fixture.invalid/release.apk') throw new Error('unexpected URL')
    return new Response('PK fixture build')
  }`)
  const result = Bun.spawnSync([process.execPath, '--no-env-file', '--preload', './mock-fetch.ts', 'scripts/mobile-release.ts'], {
    cwd: root,
    env: { ...env, MOBILE_RELEASE_PLATFORM: 'android', GITHUB_ACTIONS: 'true', RUNNER_TEMP: runner, EXPO_TOKEN: 'fixture-only' },
  })
  expect(result.exitCode, result.stderr.toString()).toBe(0)
  const asset = `${PRODUCT_IDENTITY.mobileArtifactPrefix}-0.1.0-${buildId}.apk`
  expect(readFileSync(join(runner, 'uploads'), 'utf8')).toBe(`${asset}\nmobile-release-android.json\n`)
  const manifest = JSON.parse(readFileSync(join(runner, 'mobile-release-android.json'), 'utf8'))
  expect(parseDelivery(manifest, 'https://github.com/fixture/repo')).toMatchObject({
    asset, versionCode: 17, packageName: PRODUCT_IDENTITY.mobilePackage, certificateSha256,
    size: Buffer.byteLength('PK fixture build'),
    sha256: new Bun.CryptoHasher('sha256').update('PK fixture build').digest('hex'),
    downloadUrl: `https://github.com/fixture/repo/releases/download/v1.1.0/${asset}`,
  })
  expect(readFileSync(join(root, 'mobile/eas.json'), 'utf8')).toBe(easConfig)
})

test('real runner dry-run never builds or mutates EAS config; draft releases fail closed', async () => {
  const { root, env } = fixtureRepo('v1.0.0', `#!/usr/bin/env bun\nconst args=process.argv.slice(2);\nif(args.some(a=>a.includes('/releases/tags/'))) console.log(JSON.stringify({id:1,tag_name:'v1.0.0',draft:process.env.FIXTURE_DRAFT==='true',prerelease:false,assets:[]}));\nelse if(args.includes('--paginate')) console.log('[[]]');\nelse throw new Error('unexpected mutation');\n`)
  const success = Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/mobile-release.ts', '--dry-run'], { cwd: root, env })
  expect(success.exitCode, success.stderr.toString()).toBe(0)
  expect(success.stdout.toString()).toContain('First mobile delivery')
  expect(readFileSync(join(root, 'mobile/eas.json'), 'utf8')).toBe('{}')
  const draft = Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/mobile-release.ts', '--dry-run'], { cwd: root, env: { ...env, FIXTURE_DRAFT: 'true' } })
  expect(draft.exitCode).toBe(1)
  expect(draft.stderr.toString()).toContain('published stable')
  const unsafe = Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/mobile-release.ts'], { cwd: root, env })
  expect(unsafe.exitCode).toBe(1)
  expect(unsafe.stderr.toString()).toContain('only in GitHub Actions')
})

test('a desktop release without mobile changes re-attaches the verified APK and its manifest without touching EAS', () => {
  const apkName = `echoflow-code-mobile-0.1.0-${buildId}.apk`
  const gh = String.raw`#!/usr/bin/env bun
import { appendFileSync, copyFileSync, readFileSync, writeSync } from 'node:fs'
import { basename, join } from 'node:path'
const dir = process.env.FIXTURE_DIR
const args = process.argv.slice(2)
const release = (id, tag, assets) => ({ id, tag_name: tag, draft: false, prerelease: false, assets })
if (args[0] === 'api' && args.at(-1).endsWith('/releases/tags/v1.1.0')) {
  const assets = process.env.FIXTURE_DIGEST ? [{ id: 21, name: '${apkName}', digest: process.env.FIXTURE_DIGEST }] : []
  writeSync(1, JSON.stringify(release(2, 'v1.1.0', assets)) + '\n')
}
else if (args[0] === 'api' && args.includes('--paginate')) writeSync(1, JSON.stringify([[release(1, 'v1.0.0', [{ id: 11, name: 'mobile-release-android.json' }, { id: 12, name: '${apkName}' }]), release(2, 'v1.1.0', [])]]) + '\n')
else if (args[0] === 'api' && args.at(-1).endsWith('/releases/assets/11')) writeSync(1, readFileSync(join(dir, 'previous.json')))
else if (args[0] === 'release' && args[1] === 'download' && args[2] === 'v1.0.0') copyFileSync(join(dir, 'previous.apk'), join(args[args.indexOf('--dir') + 1], args[args.indexOf('--pattern') + 1]))
else if (args[0] === 'release' && args[1] === 'upload') { appendFileSync(join(dir, 'uploads.log'), args[2] + ' ' + basename(args[3]) + '\n'); copyFileSync(args[3], join(dir, 'uploaded-' + basename(args[3]))) }
else throw new Error('unexpected gh ' + args.join(' '))
`
  const { root, env } = fixtureRepo('v1.1.0', gh)
  const certificateSha256 = fixtureApkTools(root)
  const fixtureDir = join(root, 'home')
  const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root, env }).stdout.toString().trim()
  const tree = Bun.spawnSync(['git', 'ls-tree', '-r', '-z', head], { cwd: root, env }).stdout.toString().trim()
  const releaseFingerprint = fingerprintInputs(tree, { platform: 'android', projectId: buildId, owner: 'fixture', ascAppId: undefined, packageManager: 'bun@1.4.3' }, path => readFileSync(join(root, path), 'utf8'))
  const apk = Buffer.from('PK fixture apk bytes')
  const sha256 = new Bun.CryptoHasher('sha256').update(apk).digest('hex')
  const previous: Delivery = { schemaVersion: 1, platform: 'android', tag: 'v1.0.0', commit, fingerprint: releaseFingerprint, version: '0.1.0', buildId, deliveredAt: '2026-10-25T12:00:00Z', destination: 'github-release', asset: apkName, sha256 }
  writeFileSync(join(fixtureDir, 'previous.json'), JSON.stringify(previous))
  const run = (overrides: Record<string, string> = {}) => Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/mobile-release.ts'], {
    cwd: root,
    env: { ...env, MOBILE_RELEASE_PLATFORM: 'android', GITHUB_ACTIONS: 'true', RUNNER_TEMP: join(root, 'runner'), FIXTURE_DIR: fixtureDir, ...overrides },
  })

  writeFileSync(join(fixtureDir, 'previous.apk'), Buffer.from('PK tampered apk bytes'))
  const tampered = run()
  expect(tampered.exitCode).toBe(1)
  expect(tampered.stderr.toString()).toContain('checksum')
  expect(() => readFileSync(join(fixtureDir, 'uploads.log'))).toThrow()

  writeFileSync(join(fixtureDir, 'previous.apk'), apk)
  const conflict = run({ FIXTURE_DIGEST: 'sha256:' + 'f'.repeat(64) })
  expect(conflict.exitCode).toBe(1)
  expect(conflict.stderr.toString()).toContain('existing APK')
  expect(() => readFileSync(join(fixtureDir, 'uploads.log'))).toThrow()
  for (const [key, value] of [
    ['apkanalyzer', 'com.example.wrong-app 17 0.1.0'],
    ['apkanalyzer', `${PRODUCT_IDENTITY.mobilePackage} 17 0.1.1`],
    ['apksigner', 'Signer #1 certificate DN: CN=Android Debug'],
    ['apksigner', 'Signer #1 certificate SHA-256 digest: bad'],
    ['apksigner', [1, 2].map(i => `Signer #${i} certificate SHA-256 digest: ${certificateSha256}`).join('\n')],
  ] as const) {
    const rejected = run({ [`FIXTURE_${key}`]: value })
    expect(rejected.exitCode, value).toBe(1)
    expect(() => readFileSync(join(fixtureDir, 'uploads.log'))).toThrow()
  }
  const carried = run()
  expect(carried.exitCode, carried.stderr.toString()).toBe(0)
  expect(carried.stdout.toString()).toContain('Unchanged since v1.0.0')
  expect(readFileSync(join(fixtureDir, 'uploads.log'), 'utf8')).toBe(`v1.1.0 ${apkName}\nv1.1.0 mobile-release-android.json\n`)
  expect(readFileSync(join(fixtureDir, `uploaded-${apkName}`))).toEqual(apk)
  const manifest = parseDelivery(JSON.parse(readFileSync(join(fixtureDir, 'uploaded-mobile-release-android.json'), 'utf8')), 'https://github.com/fixture/repo')
  expect(manifest).toMatchObject({ tag: 'v1.1.0', commit: head, fingerprint: releaseFingerprint, version: '0.1.0', buildId, asset: apkName, sha256 })
  expect(manifest).toMatchObject({
    packageName: PRODUCT_IDENTITY.mobilePackage, versionCode: 17, size: apk.byteLength,
    certificateSha256, downloadUrl: `https://github.com/fixture/repo/releases/download/v1.1.0/${apkName}`,
  })
  writeFileSync(join(fixtureDir, 'uploads.log'), '')
  const recovered = run({ FIXTURE_DIGEST: 'sha256:' + sha256 })
  expect(recovered.exitCode, recovered.stderr.toString()).toBe(0)
  expect(readFileSync(join(fixtureDir, 'uploads.log'), 'utf8')).toBe('v1.1.0 mobile-release-android.json\n')
})
