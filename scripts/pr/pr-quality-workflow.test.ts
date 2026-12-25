import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { parse } from 'yaml'
import { parse as parseShell } from 'shell-quote'
import { createSandboxedTestEnvironment } from './test-environment'

type WorkflowJob = {
  env?: Record<string, string>
  if?: string
  'runs-on'?: string
  'continue-on-error'?: boolean
  needs?: string | string[]
  outputs?: Record<string, string>
  strategy?: { 'fail-fast'?: boolean; matrix?: { shard?: number[] } }
  steps?: Array<{
    name?: string
    id?: string
    env?: Record<string, string>
    if?: string
    'continue-on-error'?: boolean
    run?: string
    uses?: string
    with?: Record<string, unknown>
    'working-directory'?: string
  }>
}

function workflowJobs(workflow: string) {
  return (parse(workflow) as { jobs: Record<string, WorkflowJob> }).jobs
}

/** A step runs `command`, possibly with arguments such as a CI shard. */
function runsCommand(step: { run?: string }, command: string) {
  return step.run === command || Boolean(step.run?.startsWith(`${command} `))
}

function policyTestPaths(command: string) {
  const tokens = parseShell(command)
  expect(tokens.slice(0, 2)).toEqual(['bun', 'test'])
  const separator = tokens.findIndex(token => typeof token !== 'string')
  expect(tokens.slice(separator)).toEqual([{ op: '&&' }, 'bun', 'run', 'check:quarantine'])
  const paths = tokens.slice(2, separator)
  expect(paths.length).toBeGreaterThan(0)
  for (const path of paths) {
    expect(typeof path).toBe('string')
    if (typeof path !== 'string') throw new Error('Expected a literal test path')
    expect(path, path).toMatch(/^\.\/[^\s]+\.test\.ts$/)
    expect(path.slice(2).includes('./'), path).toBe(false)
    expect(existsSync(path), path).toBe(true)
  }
  return paths
}

describe('PR quality workflow', () => {
  test.each(readdirSync('.github/workflows').filter(file => /\.ya?ml$/.test(file)))(
    'uses Node 24 action versions in %s', file => {
      const versions: Record<string, string> = {
        'actions/checkout': 'v5',
        'actions/setup-node': 'v5',
        'actions/upload-artifact': 'v6',
        'actions/download-artifact': 'v7',
        'actions/cache': 'v5',
      }
      const jobs = workflowJobs(readFileSync(join('.github/workflows', file), 'utf8'))
      for (const [jobId, job] of Object.entries(jobs)) {
        for (const step of job.steps ?? []) {
          const action = step.uses?.split('@')[0]
          if (action && versions[action]) {
            expect(step.uses, `${file}: ${jobId}`).toBe(`${action}@${versions[action]}`)
          }
        }
      }
    },
  )

  test('audits public product content on every PR and main push without scope gating', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')
    const jobs = workflowJobs(workflow)
    const steps = jobs['policy-enforcement'].steps ?? []
    const setupIndex = steps.findIndex(step => step.name === 'Setup Bun')
    const auditIndex = steps.findIndex(step => step.name === 'Audit public product content')
    const audit = steps[auditIndex]

    const identityIndex = steps.findIndex(step => step.run === 'bun run check:product-identity')
    expect(identityIndex).toBeGreaterThan(setupIndex)
    expect(identityIndex).toBeLessThan(steps.findIndex(step => step.name === 'Install root dependencies'))
    expect(steps[identityIndex].if).toBeUndefined()
    expect(steps[identityIndex]['continue-on-error']).toBeUndefined()
    const brandIndex = steps.findIndex(step => step.run === 'bun run check:brand-policy')
    expect(brandIndex).toBeGreaterThan(identityIndex)
    expect(brandIndex).toBeLessThan(steps.findIndex(step => step.name === 'Install root dependencies'))
    expect(steps[brandIndex].if).toBeUndefined()
    expect(steps[brandIndex]['continue-on-error']).toBeUndefined()
    expect(audit?.run).toBe('bun run check:upstream-content')
    // No `if`: a scope plan that selects no policy lane must not skip identity.
    expect(audit?.if).toBeUndefined()
    expect(setupIndex).toBeGreaterThanOrEqual(0)
    expect(setupIndex).toBeLessThan(auditIndex)
    for (const name of ['Checkout policy sources', 'Setup Bun']) {
      const step = steps.find(candidate => candidate.name === name)
      expect(step, name).toBeDefined()
      expect(step?.if, name).toBeUndefined()
    }
    // A failing audit fails this job, and the gate requires the job unconditionally.
    expect(jobs['pr-quality-technical'].needs).toContain('policy-enforcement')
    expect(jobs['pr-quality-technical'].steps?.[0]?.run).toContain('require_success "policy-enforcement"')
    expect((parse(workflow) as { on: { push?: { branches?: string[] } } }).on.push?.branches).toEqual(['main'])

    const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
    expect(packageJson.scripts['check:upstream-content']).toBe('bun run scripts/pr/upstream-content-audit.ts')
    expect(packageJson.scripts['check:policy']).toContain('./scripts/pr/upstream-content-audit.test.ts')
    expect(packageJson.scripts['check:policy']).toContain('./scripts/pr/brand-policy-audit.test.ts')
    expect(packageJson.scripts['check:brand-policy']).toBe('bun run scripts/pr/brand-policy-audit.ts')
  })

  test('uses packageManager as the single pinned Bun version source', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')
    const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as {
      packageManager?: string
    }
    const setupBunStepCount = workflow.match(/uses: oven-sh\/setup-bun@v2/g)?.length ?? 0
    const versionFileCount = workflow.match(/bun-version-file: package\.json/g)?.length ?? 0

    expect(packageJson.packageManager).toBe('bun@1.4.3')
    expect(setupBunStepCount).toBeGreaterThan(0)
    expect(versionFileCount).toBe(setupBunStepCount)
    expect(workflow).not.toContain('bun-version:')
    expect(workflow).not.toContain('1.3.12')
    expect(workflow).not.toContain('bun-version: latest')
  })

  test('builds scope before routing independent quality jobs', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')

    expect(workflow).toContain('scope-plan:')
    expect(workflow).toContain('--plan-only')
    expect(workflow).toContain("if: needs.scope-plan.outputs.desktop_checks == 'true'")
    expect(workflow).toContain("if: needs.scope-plan.outputs.server_checks == 'true'")
    expect(workflow).toContain("if: needs.scope-plan.outputs.provider_contract_checks == 'true'")
    expect(workflow).toContain("if: needs.scope-plan.outputs.chat_contract_checks == 'true'")
    expect(workflow).toContain("if: needs.scope-plan.outputs.persistence_checks == 'true'")
    expect(workflow).toContain("if: needs.scope-plan.outputs.adapter_checks == 'true'")
    expect(workflow).toContain("if: needs.scope-plan.outputs.desktop_native_checks == 'true'")
    expect(workflow).toContain("if: needs.scope-plan.outputs.docs_checks == 'true'")
    expect(workflowJobs(workflow)['coverage-checks'].if).toContain("github.event_name == 'pull_request' && needs.scope-plan.outputs.coverage_checks == 'true' && contains(github.event.pull_request.labels.*.name, 'run-coverage')")
    expect(workflow).toContain("if: needs.scope-plan.outputs.agent_e2e_checks == 'true'")
  })

  test('installs frozen dependencies before policy regressions without blocking product routing', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')
    const jobs = workflowJobs(workflow)
    const policySteps = jobs['policy-enforcement'].steps ?? []
    const installIndex = policySteps.findIndex((step) => step.name === 'Install root dependencies')
    const regressionIndex = policySteps.findIndex((step) => step.name === 'Run policy regression tests')

    expect(jobs['policy-enforcement'].needs).toBe('scope-plan')
    expect(installIndex).toBeGreaterThanOrEqual(0)
    expect(installIndex).toBeLessThan(regressionIndex)
    for (const jobId of [
      'desktop-checks',
      'mobile-checks',
      'server-checks',
      'provider-contract-checks',
      'chat-contract-checks',
      'agent-flow-checks',
      'agent-e2e-checks',
      'adapter-checks',
      'desktop-native-checks',
      'macos-swift-checks',
      'persistence-checks',
      'docs-checks',
      'coverage-checks',
    ]) {
      expect(jobs[jobId].needs).toBe('scope-plan')
    }
  })

  test('installs imported workspace dependencies and ripgrep before runtime and coverage tests', () => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    for (const [job, command] of [
      ['server-checks', 'bun run check:server'],
      ['coverage-checks', 'bun run check:coverage'],
      ['desktop-native-checks', 'bun run check:native'],
    ]) {
      const steps = jobs[job].steps ?? []
      const check = steps.findIndex(step => runsCommand(step, command))
      expect(check).toBeGreaterThanOrEqual(0)
      for (const workspace of ['desktop', 'adapters']) {
        const install = steps.findIndex(step =>
          step['working-directory'] === workspace && step.run === 'bun install --frozen-lockfile',
        )
        expect(install).toBeGreaterThanOrEqual(0)
        expect(install).toBeLessThan(check)
      }
      const ripgrep = steps.findIndex(step => step.run?.includes('apt-get install') && /\bripgrep\b/.test(step.run))
      expect(ripgrep).toBeGreaterThanOrEqual(0)
      expect(ripgrep).toBeLessThan(check)
    }
  })

  test('installs frozen adapter dependencies before persistence checks', () => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const steps = jobs['persistence-checks'].steps ?? []
    const check = steps.findIndex(step => runsCommand(step, 'bun run check:persistence-upgrade'))
    const install = steps.findIndex(step =>
      step['working-directory'] === 'adapters' && step.run === 'bun install --frozen-lockfile',
    )
    expect(install).toBeGreaterThanOrEqual(0)
    expect(install).toBeLessThan(check)
    expect(steps[install].if).toBeUndefined()
    expect(steps[install]['continue-on-error']).toBeUndefined()
  })

  test('prepares the installed Electron distribution before offline native packaging only', () => {
    for (const file of ['pr-quality.yml', 'nightly-quality.yml']) {
      const jobs = workflowJobs(readFileSync(`.github/workflows/${file}`, 'utf8'))
      for (const [name, job] of Object.entries(jobs)) {
        const steps = job.steps ?? []
        const native = steps.findIndex(step => runsCommand(step, 'bun run check:native'))
        const preparations = steps.filter(step => step.run === 'node desktop/node_modules/electron/install.js')
        // Host unit/type/bundle checks do not launch Electron; only directory packaging needs dist.
        expect(preparations.length, `${file}/${name}`).toBe(native >= 0 ? 1 : 0)
        if (native < 0) continue
        const prepare = steps.indexOf(preparations[0])
        const install = steps.findIndex(step => step['working-directory'] === 'desktop' && step.run === 'bun install --frozen-lockfile')
        const node = steps.findIndex(step => step.uses?.startsWith('actions/setup-node@'))
        expect(install).toBeGreaterThanOrEqual(0)
        expect(node).toBeGreaterThanOrEqual(0)
        expect(prepare).toBeGreaterThan(install)
        expect(prepare).toBeGreaterThan(node)
        expect(prepare).toBeLessThan(native)
        expect(preparations[0].if).toBeUndefined()
        expect(preparations[0]['working-directory']).toBeUndefined()
        expect(preparations[0]['continue-on-error']).toBeUndefined()
      }
    }
  })

  test('reads CODEOWNERS for the policy exemption from the base branch, not the PR', () => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const runs = (jobs['scope-plan'].steps ?? []).map(step => step.run ?? '').join('\n')

    expect(runs).toContain(`jq -r '.pull_request.user.login' "$GITHUB_EVENT_PATH" > author.txt`)
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')
    expect(workflow).toContain('PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}')
    expect(workflow).toContain('PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}')
    expect(runs).toContain('git show "${PR_BASE_SHA}:.github/CODEOWNERS" > codeowners.txt')
    expect(runs).toContain('--author-file author.txt --codeowners-file codeowners.txt')
    expect(runs).not.toMatch(/cat \.github\/CODEOWNERS|--codeowners-file \.github\/CODEOWNERS/)
  })

  test('collects every PR path beyond 3000 files from immutable commits without an API lookup', () => {
    const root = mkdtempSync(join(tmpdir(), 'pr-complete-files-'))
    try {
      const bin = join(root, 'bin')
      mkdirSync(bin)
      writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho "unexpected API lookup" >&2\nexit 99\n')
      chmodSync(join(bin, 'gh'), 0o755)
      const env = createSandboxedTestEnvironment(join(root, 'home'), {
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
        EVENT_NAME: 'pull_request', REPOSITORY: 'fixture/repo', PR_NUMBER: '1',
        GITHUB_EVENT_PATH: join(root, 'event.json'),
      })
      const git = (args: string[], input?: string) => {
        const result = spawnSync('git', args, { cwd: root, env, input, encoding: 'utf8' })
        expect(result.status, result.stderr).toBe(0)
        return result.stdout.trim()
      }
      git(['init', '-b', 'main'])
      mkdirSync(join(root, '.github'))
      writeFileSync(join(root, '.github/CODEOWNERS'), '* @base-owner\n')
      git(['add', '.github/CODEOWNERS'])
      git(['commit', '-m', 'fixture base'])
      const base = git(['rev-parse', 'HEAD'])
      const blob = git(['hash-object', '-w', '--stdin'], '')
      const paths = [
        ...Array.from({ length: 3005 }, (_, index) => `native/vendor/fixture-${index}.rs`),
        'src/late.ts', 'docs/中文.md', 'src/utils/quote"scope.ts',
        'src/utils/tab\tscope.ts', 'src/utils/line\nscope.ts',
      ]
      git(['update-index', '--add', '-z', '--index-info'], paths.map(name => `100644 ${blob}\t${name}\0`).join(''))
      writeFileSync(join(root, '.github/CODEOWNERS'), '* @head-owner\n')
      git(['add', '.github/CODEOWNERS'])
      const tree = git(['write-tree'])
      const head = git(['commit-tree', tree, '-p', base], 'fixture head\n')
      writeFileSync(join(root, 'event.json'), JSON.stringify({ pull_request: { labels: [{ name: 'fixture-label' }], user: { login: 'contributor' } } }))
      const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
      const script = (jobs['scope-plan'].steps ?? []).find(step => step.name === 'Collect changed files')!.run!
      const result = spawnSync('bash', ['-e', '-c', script], { cwd: root, env: { ...env, PR_BASE_SHA: base, PR_HEAD_SHA: head }, encoding: 'utf8' })
      expect(result.status, result.stderr).toBe(0)
      const changed = readFileSync(join(root, 'changed-files.nul'), 'utf8').split('\0').filter(Boolean)
      expect(new Set(changed)).toEqual(new Set(['.github/CODEOWNERS', ...paths]))
      const plan = (jobs['scope-plan'].steps ?? []).find(step => step.name === 'Build deterministic scope plan')!.run!
      expect(plan).toContain('--files0 changed-files.nul')
      expect(readFileSync(join(root, 'codeowners.txt'), 'utf8')).toBe('* @base-owner\n')
      expect(readFileSync(join(root, 'author.txt'), 'utf8')).toBe('contributor\n')
      const missing = spawnSync('bash', ['-e', '-c', script], { cwd: root, env: { ...env, PR_BASE_SHA: base, PR_HEAD_SHA: '0'.repeat(40) }, encoding: 'utf8' })
      expect(missing.status).not.toBe(0)
      expect(missing.stderr).not.toContain('unexpected API lookup')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('installs adapter dependencies before desktop checks compile the sidecar bundle', () => {
    const steps = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))['desktop-checks'].steps ?? []
    const check = steps.findIndex(step => runsCommand(step, 'bun run check:desktop'))
    const install = steps.findIndex(step =>
      step['working-directory'] === 'adapters' && step.run === 'bun install --frozen-lockfile',
    )
    expect(check).toBeGreaterThanOrEqual(0)
    expect(install).toBeGreaterThanOrEqual(0)
    expect(install).toBeLessThan(check)
  })

  test('installs the phone app and Node 22 before any lane that builds desktop/dist', () => {
    // desktop `bun run build` ends by exporting mobile/ into dist/m (the phone H5).
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    for (const [job, command] of [
      ['desktop-checks', 'bun run check:desktop'],
      ['desktop-native-checks', 'bun run check:native'],
    ]) {
      const steps = jobs[job].steps ?? []
      const check = steps.findIndex(step => runsCommand(step, command))
      const install = steps.findIndex(step =>
        step['working-directory'] === 'mobile' && step.run === 'bun install --frozen-lockfile',
      )
      const node = steps.findIndex(step =>
        step.uses?.startsWith('actions/setup-node@') && String(step.with?.['node-version']) === '22',
      )
      expect(check, job).toBeGreaterThanOrEqual(0)
      expect(install, job).toBeGreaterThanOrEqual(0)
      expect(install, job).toBeLessThan(check)
      expect(node, job).toBeGreaterThanOrEqual(0)
      expect(node, job).toBeLessThan(check)
    }
  })

  test('enforces independently selected Swift and native packaging checks', () => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
    const macos = jobs['macos-swift-checks']!
    const linux = jobs['desktop-native-checks']!
    const gate = jobs['pr-quality-technical']!
    expect(macos['runs-on']).toBe('macos-latest')
    expect(linux['runs-on']).toBe('ubuntu-22.04')
    expect(macos.if).toBe("needs.scope-plan.outputs.swift_checks == 'true'")
    expect(linux.if).toBe("needs.scope-plan.outputs.desktop_native_checks == 'true'")
    for (const job of [macos, linux]) {
      expect(job.needs).toBe('scope-plan')
      expect(job['continue-on-error']).not.toBe(true)
    }
    expect(macos.steps?.some(step => step.run === 'bun run check:swift')).toBe(true)
    expect(linux.steps?.some(step => step.run === 'bun run check:native')).toBe(true)
    expect(gate.needs).toContain('macos-swift-checks')
    expect(gate.needs).toContain('desktop-native-checks')
    expect(packageJson.scripts['check:swift']).toBe('bun run scripts/pr/run-swift-checks.ts')
    expect(packageJson.scripts['check:policy']).toContain('scripts/pr/run-swift-checks.test.ts')
    expect(packageJson.scripts['check:policy']).toContain('scripts/quality-gate/package-smoke/index.test.ts')
    for (const command of ['check:swift', 'test:compiled-sidecar-smoke', 'test:package:dir', 'electron:package:dir', 'test:package-smoke:current']) {
      expect(packageJson.scripts['check:native']).toContain(`bun run ${command}`)
    }
  })

  test.each([
    { selected: true, swift: false, macos: 'skipped', linux: 'success', exit: 0 },
    { selected: false, swift: true, macos: 'failure', linux: 'skipped', exit: 1 },
    { selected: true, macos: 'success', linux: 'success', exit: 0 },
    { selected: true, macos: 'failure', linux: 'success', exit: 1 },
    { selected: true, macos: 'skipped', linux: 'success', exit: 1 },
    { selected: true, macos: 'success', linux: 'failure', exit: 1 },
    { selected: false, macos: 'skipped', linux: 'skipped', exit: 0 },
    { selected: false, macos: 'success', linux: 'skipped', exit: 1 },
  ])('enforces both native results in the stable gate: %j', scenario => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const gateScript = jobs['pr-quality-technical']!.steps!.find(step => step.run?.includes('require_selected'))!.run!
    const script = gateScript.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_match, expression: string) => {
      if (expression === 'needs.scope-plan.outputs.desktop_native_checks') return String(scenario.selected)
      if (expression === 'needs.scope-plan.outputs.swift_checks') return String(scenario.swift ?? scenario.selected)
      if (expression.startsWith('needs.scope-plan.outputs.')) return 'false'
      if (expression === 'needs.macos-swift-checks.result') return scenario.macos
      if (expression === 'needs.desktop-native-checks.result') return scenario.linux
      if (expression === 'needs.scope-plan.result' || expression === 'needs.policy-enforcement.result') return 'success'
      return 'skipped'
    })
    const result = Bun.spawnSync(['bash', '-c', script], {
      env: { PATH: process.env.PATH ?? '' },
      stdout: 'pipe', stderr: 'pipe',
    })
    expect(result.exitCode, new TextDecoder().decode(result.stdout)).toBe(scenario.exit)
  })

  test('mobile checks install frozen dependencies and run the isolated local entry point', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')
    const jobs = workflowJobs(workflow)
    const job = jobs['mobile-checks']!
    const steps = job.steps ?? []
    expect(job.if).toBe("needs.scope-plan.outputs.mobile_checks == 'true'")
    expect(job['continue-on-error']).not.toBe(true)
    const check = steps.findIndex(step => step.run === 'bun run check:mobile')
    expect(check).toBeGreaterThanOrEqual(0)
    const install = steps.findIndex(step => step['working-directory'] === 'mobile' && step.run === 'bun install --frozen-lockfile')
    expect(install).toBeGreaterThanOrEqual(0)
    expect(install).toBeLessThan(check)
    expect(jobs['pr-quality-technical'].needs).toContain('mobile-checks')
    expect(workflow).toContain('mobile_checks: ${{ steps.policy.outputs.mobile_checks }}')
  })

  test.each([
    { selected: true, result: 'success', exit: 0 },
    { selected: true, result: 'failure', exit: 1 },
    { selected: true, result: 'skipped', exit: 1 },
    { selected: false, result: 'skipped', exit: 0 },
    { selected: false, result: 'success', exit: 1 },
  ])('enforces the selected mobile result in the stable gate: %j', scenario => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const script = jobs['pr-quality-technical']!.steps!.find(step => step.run?.includes('require_selected'))!.run!
      .replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_match, expression: string) => {
        if (expression === 'needs.scope-plan.outputs.mobile_checks') return String(scenario.selected)
        if (expression.startsWith('needs.scope-plan.outputs.')) return 'false'
        if (expression === 'needs.mobile-checks.result') return scenario.result
        if (expression === 'needs.scope-plan.result' || expression === 'needs.policy-enforcement.result') return 'success'
        return 'skipped'
      })
    const result = Bun.spawnSync(['bash', '-c', script], {
      env: { PATH: process.env.PATH ?? '' }, stdout: 'pipe', stderr: 'pipe',
    })
    expect(result.exitCode, new TextDecoder().decode(result.stdout)).toBe(scenario.exit)
  })

  test('runs the independent harness suite and required repository audit in a selected blocking job', () => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const job = jobs['harness-checks']
    expect(job).toBeDefined()
    expect(job.needs).toBe('scope-plan')
    expect(job.if).toBe("needs.scope-plan.outputs.harness_checks == 'true'")
    expect(job['continue-on-error']).not.toBe(true)
    expect(jobs['scope-plan'].outputs?.harness_checks).toBe('${{ steps.policy.outputs.harness_checks }}')
    const steps = job.steps ?? []
    const installs = steps.filter(step => step.run === 'npm --prefix harness ci')
    expect(installs).toHaveLength(1)
    const install = steps.indexOf(installs[0])
    const node = steps.findIndex(step => step.uses?.startsWith('actions/setup-node@')
      && String(step.with?.['node-version']) === '24')
    expect(node).toBeGreaterThanOrEqual(0)
    expect(install).toBeGreaterThan(node)
    // Installation and audit unit tests do not execute either of these checks.
    for (const command of ['bun run --cwd harness test', 'bun run audit:harness']) {
      const check = steps.findIndex(step => step.run === command)
      expect(check, command).toBeGreaterThan(install)
      expect(steps[check].if, command).toBeUndefined()
      expect(steps[check]['continue-on-error'], command).toBeUndefined()
      expect(steps[check]['working-directory'], command).toBeUndefined()
    }
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(scripts['audit:harness']).toBe('node scripts/harness-audit.js repo --format json --fail-on-required')
    const gate = jobs['pr-quality-technical']
    expect(gate.needs).toContain('harness-checks')
    expect(gate.needs).not.toContain('coverage-checks')
  })

  test.each([
    { selected: true, result: 'success', exit: 0 },
    { selected: true, result: 'failure', exit: 1 },
    { selected: true, result: 'cancelled', exit: 1 },
    { selected: true, result: 'skipped', exit: 1 },
    { selected: true, result: '', exit: 1 },
    { selected: false, result: 'skipped', exit: 0 },
    { selected: false, result: 'success', exit: 1 },
    { selected: false, result: '', exit: 1 },
  ])('propagates the independent harness job result through the stable gate: %j', scenario => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const script = jobs['pr-quality-technical'].steps!.find(step => step.run?.includes('require_selected'))!.run!
      .replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_match, expression: string) => {
        if (expression === 'needs.scope-plan.outputs.harness_checks') return String(scenario.selected)
        if (expression.startsWith('needs.scope-plan.outputs.')) return 'false'
        if (expression === 'needs.harness-checks.result') return scenario.result
        if (expression === 'needs.scope-plan.result' || expression === 'needs.policy-enforcement.result') return 'success'
        return 'skipped'
      })
    const root = mkdtempSync(join(tmpdir(), 'harness-gate-'))
    try {
      const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
        cwd: root, env: createSandboxedTestEnvironment(join(root, 'home')), encoding: 'utf8',
      })
      expect(result.status, result.stdout + result.stderr).toBe(scenario.exit)
      expect(result.stdout).toContain('harness-checks')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('keeps coverage artifacts observable in CI', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')

    expect(workflow).toContain('COVERAGE_BASE_REF: origin/${{ github.base_ref }}')
    expect(workflow).toContain('cat "$latest_report" >> "$GITHUB_STEP_SUMMARY"')
    expect(workflow).toContain('uses: actions/upload-artifact@v6')
    expect(workflow).toContain('path: artifacts/coverage/')
    expect(workflow).toContain('retention-days: 14')
  })

  test('installs and validates the isolated React site for docs changes', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')
    const jobs = workflowJobs(workflow)
    const docsSteps = jobs['docs-checks'].steps ?? []
    const runDocs = docsSteps.find((step) => step.name === 'Run docs checks')

    expect(workflow).toContain('cache-dependency-path: site/package-lock.json')
    expect(runDocs?.run).toBe(
      'npm --prefix site ci && npm --prefix site run build && npm --prefix site run check',
    )
    expect(workflow).not.toContain('vitepress')
  })

  test('keeps required PR checks deterministic and secret-free', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')

    expect(workflow).not.toContain('--allow-live')
    expect(workflow).not.toContain('QUALITY_GATE_PROVIDER_API_KEY')
    expect(workflow).not.toContain('secrets.')
    expect(workflow).not.toContain('pull_request_target')
    expect(workflow.match(/uses: actions\/checkout@v5/g)?.length).toBeGreaterThan(0)
    expect(workflow.match(/persist-credentials: false/g)?.length).toBe(
      workflow.match(/uses: actions\/checkout@v5/g)?.length,
    )
  })

  test('exposes a single required gate job for branch protection', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')

    expect(workflow).toContain('pr-quality-gate:')
    expect(workflowJobs(workflow)['pr-quality-gate'].needs).toContain('pr-quality-technical')
    expect(workflow).toContain('require_success "scope-plan" "${{ needs.scope-plan.result }}"')
    expect(workflow).toContain('require_success "policy-enforcement" "${{ needs.policy-enforcement.result }}"')
    expect(workflow).toContain('require_selected "provider-contract-checks"')
    expect(workflow).toContain('require_selected "chat-contract-checks"')
    expect(workflow).toContain('require_selected "agent-flow-checks"')
    expect(workflow).toContain('require_selected "agent-e2e-checks"')
  })

  test('keeps advisory coverage off the required gate so the gate never waits for it', () => {
    // The coverage lane takes ~25 minutes and never decides a merge. While the gate
    // listed it in `needs`, every PR waited for it before turning green.
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const gate = jobs['pr-quality-technical']!
    const gateScript = gate.steps!.map(step => step.run ?? '').join('\n')

    expect(gate.needs).not.toContain('coverage-checks')
    expect(gateScript).not.toContain('coverage')
    // Still selected and still reported on the PR as its own check.
    expect(jobs['coverage-checks']!.needs).toBe('scope-plan')
    expect(jobs['coverage-checks']!.steps?.some(step => step.run === 'bun run check:coverage')).toBe(true)
  })

  test('splits the long required lanes into shards that together run the whole check', () => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const gate = jobs['pr-quality-technical']!
    for (const [job, command] of [
      ['server-checks', 'bun run check:server'],
      ['desktop-checks', 'bun run check:desktop'],
    ] as const) {
      const shards = jobs[job]!.strategy?.matrix?.shard ?? []
      const total = shards.length
      expect(total, job).toBeGreaterThan(1)
      // Exactly 1..N: a missing shard number would silently skip that slice of tests.
      expect(shards, job).toEqual(Array.from({ length: total }, (_, index) => index + 1))
      // Every shard reports, so one failure does not hide another.
      expect(jobs[job]!.strategy?.['fail-fast'], job).toBe(false)
      const runs = (jobs[job]!.steps ?? []).filter(step => runsCommand(step, command))
      expect(runs.map(step => step.run), job).toEqual([`${command} --shard=\${{ matrix.shard }}/${total}`])
      // A matrix job's result is failure when any shard fails, so the gate stays strict.
      expect(gate.needs, job).toContain(job)
    }
  })

  test('the focused skill lane uses the isolated server runner and reports to the required gate', () => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const skills = jobs['skill-tests']!
    expect(jobs['scope-plan']!.steps!.find(step => step.id === 'policy')!.run).toContain('--focus-skill-tests')
    expect(skills.if).toBe("needs.scope-plan.outputs.skill_tests == 'true'")
    expect(skills.steps!.some(step => step.run === 'bun install --frozen-lockfile')).toBe(true)
    expect(skills.steps!.at(-1)?.run).toBe('bun run check:server --skills-only')
    expect(jobs['pr-quality-technical']!.needs).toContain('skill-tests')
  })

  test.each([
    { output: 'agent_e2e_checks', job: 'agent-e2e-checks' },
    { output: 'skill_tests', job: 'skill-tests' },
  ])('requires the selected job to succeed: %j', ({ output, job }) => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const gateScript = jobs['pr-quality-technical']!.steps!.find(step => step.run?.includes('require_selected'))!.run!
    for (const outcome of ['success', 'failure', 'skipped', 'cancelled']) {
      const script = gateScript.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_match, expression: string) => {
        if (expression === 'needs.scope-plan.outputs.' + output) return 'true'
        if (expression.startsWith('needs.scope-plan.outputs.')) return 'false'
        if (expression === 'needs.' + job + '.result') return outcome
        if (expression === 'needs.scope-plan.result' || expression === 'needs.policy-enforcement.result') return 'success'
        return 'skipped'
      })
      const result = Bun.spawnSync(['bash', '-c', script], {
        env: { PATH: process.env.PATH ?? '' },
        stdout: 'pipe', stderr: 'pipe',
      })
      expect(result.exitCode, new TextDecoder().decode(result.stdout)).toBe(outcome === 'success' ? 0 : 1)
    }
  })

  test('re-checks main after every merge, scoped to the pushed range', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')
    const parsed = parse(workflow) as { on: { push?: { branches?: string[] } } }
    const jobs = workflowJobs(workflow)
    const collect = (jobs['scope-plan'].steps ?? []).find((step) => step.name === 'Collect changed files')!.run!

    expect(parsed.on.push?.branches).toEqual(['main'])
    expect(collect).toContain('git diff --no-renames --name-only -z "$PUSH_BEFORE" "$PUSH_AFTER"')
    expect(collect.match(/git diff --no-renames --name-only -z/g)).toHaveLength(3)
    // Pushes to main must not cancel one another: each merge gets its own verdict.
    expect(workflow).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}")
  })

  test('checks the live approvals and the technical verdict of this candidate only', async () => {
    const { jobs } = parse(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const gate = jobs['pr-quality-gate']
    const script = gate.steps[0].with.script
    const execute = new Function('github', 'context', 'process', 'setTimeout', `return (async () => {${script}})()`)
    const pr = { number: 35, head: { sha: 'head' }, base: { sha: 'base' } }
    const approval = { name: 'allow-cli-core-change' }
    let labels = [approval]
    let revoke = false
    let title = 'Code PR 35 @ merge'
    let results: Array<string | null> = ['success']
    const paginate = Object.assign(async () => {
      if (revoke) labels = []
      return [{ name: 'pr-quality-technical', conclusion: results.length > 1 ? results.shift() : results[0] }]
    }, { async *iterator(_endpoint: unknown, query: { head_sha: string, workflow_id: string }) {
      expect(query.head_sha).toBe(pr.head.sha)
      expect(query.workflow_id).toBe('pr-quality.yml')
      yield { data: [{ id: 1, display_title: title }] }
    } })
    const github = { paginate, rest: {
      pulls: { get: async () => ({ data: { ...pr, labels } }) },
      actions: { getWorkflowRun: async () => ({ data: { status: 'in_progress', run_attempt: 1 } }) },
    } }
    function run(label?: typeof approval, technical = 'skipped', pullRequest: typeof pr | null = pr) {
      const env = { SCOPE: 'success', TECHNICAL: technical, REQUIRED_LABELS: JSON.stringify([approval.name]) }
      return execute(github, { sha: 'merge', payload: { pull_request: pullRequest, label } }, { env }, (next: () => void) => next())
    }
    await run(approval)
    await run(undefined, 'success')
    await expect(run(undefined, 'failure')).rejects.toThrow('Technical checks failed')
    results = [null, 'success']
    await run(approval)
    revoke = true
    await expect(run(approval)).rejects.toThrow('Maintainer approval required')
    await expect(run(approval)).rejects.toThrow('Maintainer approval required')
    await run(undefined, 'success', null)
    labels = [approval]
    revoke = false
    title = 'Code PR 35 @ old-merge'
    await expect(run(approval)).rejects.toThrow('No code run')
    title = 'Code PR 35 @ merge'
    for (const result of ['failure', 'skipped', 'cancelled']) {
      results = [result]
      await expect(run(approval)).rejects.toThrow('Technical checks did not pass')
    }
  })

  test('routes the mock-LLM agent lane through the scope plan and keeps its evidence', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')
    const steps = workflowJobs(workflow)['agent-e2e-checks'].steps ?? []

    expect(workflow).toContain('agent_e2e_checks: ${{ steps.policy.outputs.agent_e2e_checks }}')
    expect(steps.some((step) => step.run === 'bun run check:agent-e2e')).toBe(true)
    expect(workflow).toContain('path: artifacts/agent-e2e/')
    expect(steps.some((step) => String(step.run ?? '').includes('secrets'))).toBe(false)
  })

  test('check:policy names only test files that exist, each as its own argument', () => {
    // Two paths glued together ("a.test.ts./b.test.ts") silently drop both files
    // from the run instead of failing it.
    const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
    expect(policyTestPaths(packageJson.scripts['check:policy']!).length).toBeGreaterThan(20)
  })

  test('check:policy accepts quoted paths and an adjacent conditional operator', () => {
    expect(policyTestPaths('bun test "./scripts/pr/quality-contract.test.ts"&&bun run check:quarantine'))
      .toEqual(['./scripts/pr/quality-contract.test.ts'])
  })

  test.each([
    'bun test ./scripts/pr/quality-contract.test.ts./scripts/pr/change-policy.test.ts && bun run check:quarantine',
    'bun test ./scripts/pr/missing-policy-fixture.test.ts && bun run check:quarantine',
    'bun test ./scripts/pr/quality-contract.test.ts',
    'bun test ./scripts/pr/quality-contract.test.ts ; bun run check:quarantine',
    'bun test ./scripts/pr/quality-contract.test.ts || bun run check:quarantine',
    'bun test ./scripts/pr/quality-contract.test.ts && bun run check:quarantine || true',
    'bun test ./scripts/pr/quality-contract.test.ts "&&" bun run check:quarantine',
    'bun test && bun run check:quarantine',
  ])('check:policy rejects invalid command wiring: %s', command => {
    expect(() => policyTestPaths(command)).toThrow()
  })

  test('replays recorded traffic in CI but never records it there', () => {
    const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
    // check:agent-e2e is what the agent-e2e job runs; it must include the replay lane.
    expect(packageJson.scripts['check:agent-e2e']).toContain('scripts/quality-gate/replay/index.ts')
    for (const file of ['.github/workflows/pr-quality.yml', '.github/workflows/nightly-quality.yml']) {
      const workflow = readFileSync(file, 'utf8')
      expect(workflow, file).not.toContain('record-cassettes')
      expect(workflow, file).not.toContain('replay/record.ts')
    }
  })

  test('declares every quality job referenced by the stable gate as a dependency', () => {
    const jobs = workflowJobs(readFileSync('.github/workflows/pr-quality.yml', 'utf8'))
    const gate = jobs['pr-quality-technical']!
    const gateScript = gate.steps!.find(step => step.run?.includes('require_selected'))!.run!
    const referencedJobs = [...gateScript.matchAll(/needs\.([a-z0-9-]+)\.(?:result|outputs\.)/g)]
      .map(match => match[1])
      .filter((job): job is string => Boolean(job))
    const dependencies = Array.isArray(gate.needs) ? gate.needs : [gate.needs]

    expect(referencedJobs.length).toBeGreaterThan(0)
    expect(dependencies).toEqual(expect.arrayContaining([...new Set(referencedJobs)]))
  })

  test('routes the deterministic agent flow through the scope plan and keeps its evidence', () => {
    const workflow = readFileSync('.github/workflows/pr-quality.yml', 'utf8')
    const jobs = workflowJobs(workflow)
    const steps = jobs['agent-flow-checks'].steps ?? []

    expect(workflow).toContain('agent_flow_checks: ${{ steps.policy.outputs.agent_flow_checks }}')
    expect(steps.some((step) => step.run === 'bun run check:agent-flow')).toBe(true)
    expect(workflow).toContain('path: artifacts/agent-flow/')
    // The lane must stay runnable on an untrusted fork: no desktop install, no
    // secrets, no live provider.
    expect(steps.some((step) => String(step.run ?? '').includes('secrets'))).toBe(false)
  })
})

describe('full quality workflow', () => {
  test('runs nightly docs independently after dependencies and includes its outcome in the summary', () => {
    const job = workflowJobs(readFileSync('.github/workflows/nightly-quality.yml', 'utf8'))['full-deterministic']
    const steps = job.steps ?? []
    const docs = steps.findIndex(step => step.run === 'bun run check:docs')
    const ready = steps.findIndex(step => step.id === 'dependencies')
    expect(docs).toBeGreaterThan(ready)
    expect(steps[docs].id).toBe('docs')
    expect(steps[docs].if).toBe("${{ !cancelled() && steps.dependencies.outcome == 'success' }}")
    expect(steps[docs]['continue-on-error']).toBeUndefined()
    const node = steps.findIndex(step => step.uses?.startsWith('actions/setup-node@'))
    expect(node).toBeGreaterThanOrEqual(0)
    expect(node).toBeLessThan(docs)
    const summary = steps.findIndex(step => step.name === 'Summarize every nightly lane')
    expect(summary).toBeGreaterThan(docs)
    expect(steps[summary].if).toBe('always()')
    expect(steps[summary].env?.LANE_RESULTS).toBe('${{ toJSON(steps) }}')
  })

  test('runs nightly macOS Swift XCTest and helper probes without directory packaging or signing overrides', () => {
    const job = workflowJobs(readFileSync('.github/workflows/nightly-quality.yml', 'utf8'))['macos-swift-checks']
    expect(job).toBeDefined()
    expect(job['runs-on']).toBe('macos-latest')
    expect(job.needs).toBeUndefined()
    expect(job.if).toBeUndefined()
    expect(job.env).toBeUndefined()
    expect(job['continue-on-error']).toBeUndefined()
    const steps = job.steps ?? []
    const setup = steps.findIndex(step => step.uses === 'oven-sh/setup-bun@v2')
    const swift = steps.findIndex(step => step.run === 'bun run check:swift')
    expect(setup).toBeGreaterThanOrEqual(0)
    expect(steps[setup].with?.['bun-version-file']).toBe('package.json')
    expect(swift).toBeGreaterThan(setup)
    expect(steps.some(step => /\b(?:bun|npm) (?:install|ci)\b/.test(step.run ?? ''))).toBe(false)
    expect(steps.some(step => step.uses?.startsWith('actions/cache@'))).toBe(false)
    expect(steps.some(step => step.id === 'bun-cache-version')).toBe(false)
    expect(steps[swift].if).toBeUndefined()
    expect(steps[swift]['continue-on-error']).toBeUndefined()
    expect(steps.filter(step => step.run?.startsWith('bun run ')).map(step => step.run)).toEqual(['bun run check:swift'])
    for (const step of steps) expect(step.env).toBeUndefined()
    const summary = steps.find(step => step.name === 'Summarize macOS Swift checks')
    expect(summary?.if).toBe('always()')
    expect(summary?.run).toContain('steps.swift.outcome')
    expect(summary?.run).toContain('GITHUB_STEP_SUMMARY')
  })

  test('runs the harness suite and audit body as independent nightly lanes after existing setup', () => {
    const job = workflowJobs(readFileSync('.github/workflows/nightly-quality.yml', 'utf8'))['full-deterministic']
    expect(job.if).toBeUndefined()
    expect(job['continue-on-error']).toBeUndefined()
    const steps = job.steps ?? []
    const ready = steps.findIndex(step => step.id === 'dependencies')
    const installs = steps.filter(step => step.run === 'npm --prefix harness ci')
    expect(installs).toHaveLength(1)
    expect(steps.indexOf(installs[0])).toBeLessThan(ready)
    for (const command of ['bun run --cwd harness test', 'bun run audit:harness']) {
      const checks = steps.filter(step => step.run === command)
      expect(checks, command).toHaveLength(1)
      const check = checks[0]
      expect(steps.indexOf(check), command).toBeGreaterThan(ready)
      expect(check.id, command).toBeTruthy()
      expect(check.if, command).toBe("${{ !cancelled() && steps.dependencies.outcome == 'success' }}")
      expect(check['continue-on-error'], command).toBeUndefined()
      expect(check['working-directory'], command).toBeUndefined()
    }
    const summary = steps.find(step => step.name === 'Summarize every nightly lane')
    expect(summary?.if).toBe('always()')
    expect(summary?.env?.LANE_RESULTS).toBe('${{ toJSON(steps) }}')
    expect(summary?.run).toContain('step.outcome')
  })

  test('runs the full public content audit in the nightly sweep', () => {
    const workflow = readFileSync('.github/workflows/nightly-quality.yml', 'utf8')
    const steps = workflowJobs(workflow)['full-deterministic'].steps ?? []
    const audit = steps.findIndex(step => step.run === 'bun run check:upstream-content')
    const install = steps.findIndex(step => step.run === 'bun install --frozen-lockfile')

    const identity = steps.findIndex(step => step.run === 'bun run check:product-identity')
    expect(identity).toBeGreaterThan(install)
    expect(steps[identity].if).toContain("!cancelled() && steps.dependencies.outcome == 'success'")
    expect(steps[identity]['continue-on-error']).toBeUndefined()
    expect(audit).toBeGreaterThanOrEqual(0)
    expect(install).toBeGreaterThanOrEqual(0)
    expect(install).toBeLessThan(audit)
    expect(steps[audit].if).toContain("!cancelled() && steps.dependencies.outcome == 'success'")
  })

  test('continues independent lanes after failures without masking their outcomes', () => {
    const workflow = readFileSync('.github/workflows/nightly-quality.yml', 'utf8')
    const job = workflowJobs(workflow)['full-deterministic']
    const steps = job.steps ?? []
    const ready = steps.findIndex(step => step.id === 'dependencies')
    const checks = steps.filter(step => step.run?.startsWith('bun run check:'))

    expect(ready).toBeGreaterThan(0)
    expect(steps.slice(0, ready).some(step => step['working-directory'] === 'mobile')).toBe(true)
    expect(checks.length).toBeGreaterThan(10)
    expect(job['continue-on-error']).not.toBe(true)
    for (const step of checks) {
      expect(steps.indexOf(step), step.name).toBeGreaterThan(ready)
      expect(step.id, step.name).toBeTruthy()
      expect(step['continue-on-error'], step.name).toBeUndefined()
      const prerequisite = step.id === 'native' ? 'native-dependencies' : step.id === 'coverage' ? 'coverage-base' : 'dependencies'
      expect(step.if, step.name).toContain(`!cancelled() && steps.${prerequisite}.outcome == 'success'`)
    }
    const nativeSetup = steps.find(step => step.id === 'native-dependencies')
    expect(nativeSetup?.if).toBe("${{ !cancelled() && steps.rust-toolchain.outcome == 'success' }}")
    const summary = steps.find(step => step.name === 'Summarize every nightly lane')
    expect(summary?.if).toBe('always()')
    expect(summary?.run).toContain('step.outcome')
    expect(summary?.run).toContain('GITHUB_STEP_SUMMARY')
    const upload = steps.find(step => step.name === 'Upload nightly artifacts')
    expect(upload?.if).toBe('always()')
    expect(upload?.with?.path).toContain('artifacts/nightly-summary.json')
  })

  test('runs every deterministic lane on demand without secrets or live providers', () => {
    const workflow = readFileSync('.github/workflows/nightly-quality.yml', 'utf8')
    const jobs = workflowJobs(workflow)
    const runs = (jobs['full-deterministic'].steps ?? []).map((step) => step.run ?? '')

    expect(Object.keys(parse(workflow).on).sort()).toEqual(['workflow_call', 'workflow_dispatch'])
    for (const command of [
      'bun run check:policy',
      'bun run check:release-surface',
      'bun run check:agent-flow',
      'bun run check:agent-e2e',
      'bun run check:server',
      'bun run check:provider-contract',
      'bun run check:chat-contract',
      'bun run check:adapters',
      'bun run check:desktop',
      'bun run check:mobile',
      'bun run check:electron',
      'bun run check:persistence-upgrade',
      'bun run check:quarantine',
      'bun run check:coverage',
    ]) {
      expect(runs, `full sweep must run ${command}`).toContain(command)
    }

    expect(workflow).not.toContain('--allow-live')
    expect(workflow).not.toContain('secrets.')
    expect(workflow.match(/persist-credentials: false/g)?.length).toBe(
      workflow.match(/uses: actions\/checkout@v5/g)?.length,
    )
  })

  test('installs the locked real Host harness and a supported Node before runtime and coverage suites', () => {
    const harness = JSON.parse(readFileSync('harness/package.json', 'utf8'))
    expect(harness.engines.node).toBe('>=24.9.0')
    for (const file of ['pr-quality.yml', 'nightly-quality.yml', 'release-desktop.yml']) {
      const jobs = workflowJobs(readFileSync(`.github/workflows/${file}`, 'utf8'))
      for (const [name, job] of Object.entries(jobs)) {
        const steps = job.steps ?? []
        const check = steps.findIndex(step => /\bbun run check:(server|coverage)\b/.test(step.run ?? ''))
        if (check < 0) continue
        const install = steps.findIndex(step => step.run === 'npm --prefix harness ci')
        const node = steps.findIndex(step => step.uses?.startsWith('actions/setup-node@')
          && String(step.with?.['node-version']) === '24')
        expect(node, `${file}/${name} must pin a supported Node`).toBeGreaterThanOrEqual(0)
        expect(install, `${file}/${name} must install harness from its lockfile`).toBeGreaterThan(node)
        expect(install, `${file}/${name} must install harness before tests`).toBeLessThan(check)
      }
    }
  })

  test('installs ripgrep before every runtime suite in every workflow', () => {
    // Agent and skill discovery lists files through ripgrep. A job that runs the
    // runtime suites without it reports "create agent" as a 500, which kept the
    // full sweep red on every run while the PR gate, which installs it, stayed green.
    for (const file of ['.github/workflows/pr-quality.yml', '.github/workflows/nightly-quality.yml']) {
      for (const [name, job] of Object.entries(workflowJobs(readFileSync(file, 'utf8')))) {
        const steps = job.steps ?? []
        const check = steps.findIndex(step => /\bcheck:(server|coverage|native)\b/.test(step.run ?? ''))
        if (check < 0) continue
        const ripgrep = steps.findIndex(step => step.run?.includes('apt-get install') && /\bripgrep\b/.test(step.run))
        expect(ripgrep, `${file} ${name} must install ripgrep`).toBeGreaterThanOrEqual(0)
        expect(ripgrep, `${file} ${name} must install ripgrep before its runtime suites`).toBeLessThan(check)
      }
    }
  })

  test('re-proves the dependency graph so PR selection cannot silently degrade', () => {
    const workflow = readFileSync('.github/workflows/nightly-quality.yml', 'utf8')
    const jobs = workflowJobs(workflow)
    const runs = (jobs['selection-drift'].steps ?? []).map((step) => step.run ?? '')

    expect(runs.some((run) => run.includes('module-graph.test.ts'))).toBe(true)
    expect(runs.some((run) => run.includes('scripts/pr/change-policy.ts') && run.includes('--files0') && run.includes('--plan-only'))).toBe(true)
  })

  test('plans every tracked path without truncation or filename loss and propagates failures', () => {
    const root = mkdtempSync(join(tmpdir(), 'nightly-full-tree-'))
    try {
      const repo = join(root, 'repo')
      const bin = join(root, 'bin')
      const scratch = join(root, 'runner temp')
      for (const directory of [repo, bin, scratch]) mkdirSync(directory)
      const capture = join(root, 'captured.json')
      // Execute the workflow's real shell/Git collection, but never launch a suite.
      writeFileSync(join(bin, 'bun'), `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const nul = args.indexOf('--files0')
const files = nul >= 0
  ? readFileSync(args[nul + 1], 'utf8').split('\\0').filter(Boolean)
  : (args[args.indexOf('--files') + 1] ?? '').split(',').filter(Boolean)
writeFileSync(process.env.CAPTURE, JSON.stringify({ args, files }))
process.exit(Number(process.env.FIXTURE_EXIT ?? 0))
`)
      chmodSync(join(bin, 'bun'), 0o755)
      const env = createSandboxedTestEnvironment(join(root, 'home'), {
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
        RUNNER_TEMP: scratch, CAPTURE: capture,
      })
      const git = (args: string[], input?: string) => {
        const result = spawnSync('git', args, { cwd: repo, env, input, encoding: 'utf8' })
        expect(result.status, result.stderr).toBe(0)
        return result.stdout.trim()
      }
      git(['init', '-b', 'main'])
      const blob = git(['hash-object', '-w', '--stdin'], '')
      const paths = [
        ...Array.from({ length: 405 }, (_, index) => `src/fixture-${index}.ts`),
        'desktop/src/view.tsx', 'adapters/chat.ts', 'mobile/src/screen.tsx',
        '.github/workflows/quality.yml', 'native/helper.rs', 'docs/中文.md',
        'scripts/pr/late.ts', 'src/comma,name.ts', 'src/line\nbreak.ts', 'src/tab\tquote".ts',
      ]
      git(['update-index', '--add', '-z', '--index-info'], paths.map(name => `100644 ${blob}\t${name}\0`).join(''))
      const job = workflowJobs(readFileSync('.github/workflows/nightly-quality.yml', 'utf8'))['selection-drift']
      const script = job.steps!.find(step => step.name === 'Impact report on the full tree')!.run!
      const run = (cwd: string, overrides = {}) => spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
        cwd, env: { ...env, ...overrides }, encoding: 'utf8',
      })
      const result = run(repo)
      expect(result.status, result.stderr).toBe(0)
      const collected = JSON.parse(readFileSync(capture, 'utf8'))
      expect(collected.files.length).toBe(paths.length)
      expect(new Set(collected.files)).toEqual(new Set(paths))
      expect(collected.args).toEqual(['run', 'scripts/pr/change-policy.ts', '--files0', join(scratch, 'full-tree.nul'), '--plan-only'])
      expect(run(repo, { FIXTURE_EXIT: '17' }).status).toBe(17)
      rmSync(capture)
      const missingRepo = run(scratch)
      expect(missingRepo.status).not.toBe(0)
      expect(existsSync(capture)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('docs deployment workflow', () => {
  test('builds and uploads the isolated React site', () => {
    const workflow = readFileSync('.github/workflows/deploy-docs.yml', 'utf8')

    expect(workflow).toContain('  workflow_dispatch:')
    expect(workflow).toContain('  workflow_call:')
    expect(workflow).toContain("description: 'Required release tag")
    expect(workflow).toContain('        required: true')
    expect(workflow).toContain('cache-dependency-path: site/package-lock.json')
    expect(workflow).toContain('run: npm --prefix site ci')
    expect(workflow).toContain('run: npm --prefix site run build')
    expect(workflow).toContain('path: site/dist')
    expect(workflow).not.toContain('vitepress')
    expect(workflow).not.toContain('docs/.vitepress/dist')
  })
})
