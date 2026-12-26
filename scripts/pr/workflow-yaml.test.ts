import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { parse, parseDocument } from 'yaml'

const workflowDir = '.github/workflows'
const files = readdirSync(workflowDir).filter(name => name.endsWith('.yml') || name.endsWith('.yaml'))

describe('workflow YAML', () => {
  test('Android development builds verify a standalone APK before exposing it as a run artifact', () => {
    const source = readFileSync(`${workflowDir}/build-mobile-dev.yml`, 'utf8')
    const workflow = parse(source)
    expect(workflow.on).toEqual({
      workflow_dispatch: null,
      push: { branches: ['feat/mobile-local-runtime'] },
    })
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(source).not.toMatch(/secrets\.|EXPO_TOKEN|eas-cli|gh release/)
    const steps: { uses?: string; run?: string; with?: Record<string, unknown> }[] = workflow.jobs.android.steps
    const sdk = steps.find(step => step.run?.includes('sdkmanager'))?.run
    // Google publishes API 37 with a minor version in the SDK package ID.
    expect(sdk).toContain("'platforms;android-37.0'")
    const upload = steps.findIndex(step => step.uses?.startsWith('actions/upload-artifact@'))
    const prebuild = steps.findIndex(step => step.run?.includes('expo prebuild'))
    const build = steps.findIndex(step => step.run?.includes(':app:assembleRelease'))
    const verify = steps.findIndex(step => step.run?.includes('apksigner'))
    expect(prebuild).toBeGreaterThanOrEqual(0)
    expect(build).toBeGreaterThan(prebuild)
    expect(verify).toBeGreaterThan(build)
    expect(upload).toBeGreaterThan(verify)
    expect(steps[upload].with).toMatchObject({ path: 'artifacts/mobile-dev', 'if-no-files-found': 'error' })
  })

  test('excludes private docs from deployment and patch notes from native builds', () => {
    const deploy = parse(readFileSync('.github/workflows/deploy-docs.yml', 'utf8'))
    const native = parse(readFileSync('.github/workflows/native-computer-use.yml', 'utf8'))
    const matches = (paths: string[], file: string) => paths.reduce((selected, pattern) => {
      const negative = pattern.startsWith('!')
      return new Bun.Glob(negative ? pattern.slice(1) : pattern).match(file) ? !negative : selected
    }, false)
    expect(deploy.on).not.toHaveProperty('push')
    expect(deploy.on.workflow_call.inputs.release_tag).toMatchObject({ type: 'string', required: true })
    expect(deploy.on.workflow_dispatch.inputs.release_tag).toMatchObject({ type: 'string', required: true })
    for (const event of [native.on.pull_request, native.on.push]) {
      expect(matches(event.paths, 'native/agent-desktop/PATCHES.md')).toBe(false)
      expect(matches(event.paths, 'native/agent-desktop/src/main.rs')).toBe(true)
      expect(matches(event.paths, 'native/agent-desktop/Cargo.lock')).toBe(true)
    }
  })

  test('docs deployment mirrors release metadata before uploading the site', () => {
    const workflow = parse(readFileSync(`${workflowDir}/deploy-docs.yml`, 'utf8'))
    expect(workflow.on.workflow_call.inputs.release_tag).toMatchObject({ type: 'string', required: true })
    expect(workflow.on.workflow_dispatch.inputs.release_tag).toMatchObject({ type: 'string', required: true })
    expect(workflow.on).not.toHaveProperty('push')
    expect(workflow.on).toHaveProperty('workflow_dispatch')
    const steps = workflow.jobs.build.steps
    const build = steps.findIndex((step: { name: string }) => step.name === 'Build React site')
    const setup = steps.findIndex((step: { name: string }) => step.name === 'Setup Bun')
    const mirror = steps.findIndex((step: { name: string }) => step.name === 'Mirror update metadata and build download manifest')
    const upload = steps.findIndex((step: { name: string }) => step.name === 'Upload artifact')
    expect(build).toBeGreaterThanOrEqual(0)
    expect(setup).toBeGreaterThan(build)
    expect(mirror).toBeGreaterThan(setup)
    expect(upload).toBeGreaterThan(mirror)
    expect(steps[build].env.DOCS_BASE).toBe('/')
    expect(steps[setup].with['bun-version-file']).toBe('package.json')
    expect(steps[mirror].env).toEqual({ GH_TOKEN: '${{ github.token }}', RELEASE_TAG: '${{ inputs.release_tag }}' })
    expect(steps[mirror].run).toBe('bun run scripts/site-release-manifest.ts --release "$RELEASE_TAG" --out site/dist --repo "$GITHUB_REPOSITORY"')
    expect(steps[mirror]['continue-on-error']).toBeUndefined()
    expect(steps[mirror].if).toBeUndefined()
    expect(steps[upload].with.path).toBe('site/dist')
    expect(workflow.jobs.deploy.needs).toBe('build')
  })

  test('finds the workflow files', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  for (const name of files) {
    test(`${name} parses without errors or duplicate keys`, () => {
      const document = parseDocument(readFileSync(`${workflowDir}/${name}`, 'utf8'))

      expect(document.errors.map(error => error.message)).toEqual([])
    })
  }
})
