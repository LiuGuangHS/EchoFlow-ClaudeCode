import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { installExpert, uninstallExpert, readInstalledManifest, type ExpertArchiveSource } from './installService.js'
import { EXPERT_SIDECAR_FILE } from './targz.js'
import { buildSimpleArchive } from './testTarBuilder.js'
import { MainStationContentError } from '../mainStationContent/contentClient.js'

let configDir: string
let cwdDir: string
const prevEnv: Record<string, string | undefined> = {}

beforeEach(async () => {
  configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'expert-install-test-'))
  cwdDir = await fs.mkdtemp(path.join(os.tmpdir(), 'expert-install-cwd-'))
  prevEnv.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR
  prevEnv.HOME = process.env.HOME
  prevEnv.ECHOFLOW_DATA_ENV = process.env.ECHOFLOW_DATA_ENV
  process.env.CLAUDE_CONFIG_DIR = configDir
  process.env.HOME = path.join(configDir, 'home')
  process.env.ECHOFLOW_DATA_ENV = configDir
})

afterEach(async () => {
  for (const [key, value] of Object.entries(prevEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  const { clearAgentDefinitionsCache } = await import('../../../tools/AgentTool/loadAgentsDir.js')
  clearAgentDefinitionsCache()
  await fs.rm(configDir, { recursive: true, force: true })
  await fs.rm(cwdDir, { recursive: true, force: true })
})

function makeMockClient(archives: Record<string, Buffer>, skillsDetail: string[] = []): ExpertArchiveSource {
  return {
    async getJson<T>(pathname: string) {
      if (pathname.includes('/catalog/expert/')) {
        return { data: { skills: skillsDetail, prompts: [{ prompt: '开场提示A' }, '开场提示B'], expert_profile: { default_init_prompt: 'init' } } as unknown as T, stale: false, fromCache: false, fetchedAt: null }
      }
      throw new MainStationContentError('not_found', 404)
    },
    async postJson<T>(pathname: string) {
      const match = /\/catalog\/(expert|skill)\/([^/]+)\/download-url/.exec(pathname)!
      const kind = match[1]!
      const slug = decodeURIComponent(match[2]!)
      const archive = archives[`${kind}:${slug}`]
      if (!archive) throw new MainStationContentError('not_found', 404)
      return { data: { url: `https://signed.invalid/${kind}/${slug}.tar.gz`, sha256: createHash('sha256').update(archive).digest('hex') } as unknown as T, fetchedAt: null }
    },
    async downloadUnsigned(url: string) {
      const match = /\/(expert|skill)\/([^/]+)\.tar\.gz$/.exec(new URL(url).pathname)!
      const archive = archives[`${match[1]}:${match[2]}`]
      if (!archive) throw new MainStationContentError('not_found', 404)
      return { bytes: archive, contentType: 'application/gzip' }
    },
  }
}

describe('installService', () => {
  test('installs single expert and team with skills outside agents/ and real agent loader resolves them', async () => {
    const singleArchive = buildSimpleArchive([
      { path: 'SKILL.md', content: '# Solo\n你是资深顾问。' },
      { path: 'references/guide.md', content: '# Guide reference\n参考资料' },
    ])
    const teamArchive = buildSimpleArchive([
      { path: 'SKILL.md', content: '# Lead\n协调团队。' },
      { path: 'members/researcher.md', content: '# Researcher\n负责调研。' },
      { path: 'members/sub/notes.md', content: '# Nested asset' },
    ])
    const skillArchive = buildSimpleArchive([
      { path: 'SKILL.md', content: '---\nname: alpha-skill\ndescription: demo skill\n---\n# Alpha skill\n' },
      { path: 'scripts/run.py', content: 'print(1)' },
    ])
    const client = makeMockClient({
      'expert:solo': singleArchive,
      'expert:my-team': teamArchive,
      'skill:alpha-skill': skillArchive,
    }, ['alpha-skill'])

    const solo = await installExpert({ slug: 'solo', client, meta: { version: '1.2.0', name: '单人专家', description: '资深顾问' } })
    expect(solo.agentName).toBe('solo')
    expect(solo.skills.installed).toEqual(['alpha-skill'])
    expect(solo.prompts).toEqual(['开场提示A', '开场提示B'])
    await fs.access(path.join(configDir, 'agents', 'solo.md'))
    await fs.access(path.join(configDir, 'market-experts', 'solo', 'references', 'guide.md'))
    await expect(fs.access(path.join(configDir, 'agents', 'references'))).rejects.toThrow()
    await fs.access(path.join(configDir, 'skills', 'alpha-skill', 'SKILL.md'))

    const team = await installExpert({ slug: 'my-team', client, meta: { version: '2.0.0' } })
    expect(team.agentName).toBe('my-team')
    expect(team.memberAgentNames).toEqual(['my-team--researcher'])
    expect(team.skills.installed).toEqual(['alpha-skill'])

    const sidecarRaw = JSON.parse(await fs.readFile(path.join(configDir, 'skills', 'alpha-skill', EXPERT_SIDECAR_FILE), 'utf8'))
    expect(sidecarRaw.referencingExperts.sort()).toEqual(['my-team', 'solo'])

    const { getAgentDefinitionsWithOverrides } = await import('../../../tools/AgentTool/loadAgentsDir.js')
    const { clearAgentDefinitionsCache } = await import('../../../tools/AgentTool/loadAgentsDir.js')
    clearAgentDefinitionsCache()
    const defs = await getAgentDefinitionsWithOverrides(cwdDir)
    const types = defs.allAgents.map(a => a.agentType)
    expect(types).toContain('solo')
    expect(types).toContain('my-team')
    expect(types).toContain('my-team--researcher')

    // Uninstall solo decrements ref but keeps shared skill
    const u1 = await uninstallExpert('solo')
    expect(u1.removedAgents).toContain('solo')
    expect(u1.removedSkills).toEqual([])
    await fs.access(path.join(configDir, 'skills', 'alpha-skill', 'SKILL.md'))

    const u2 = await uninstallExpert('my-team')
    expect(u2.removedSkills).toEqual(['alpha-skill'])
    await expect(fs.access(path.join(configDir, 'skills', 'alpha-skill'))).rejects.toThrow()
    await expect(fs.access(path.join(configDir, 'market-experts', 'my-team'))).rejects.toThrow()
  })

  test('sha256 mismatch fails with EXPERT_DIGEST_MISMATCH and leaves zero files', async () => {
    const archive = buildSimpleArchive([{ path: 'SKILL.md', content: 'persona' }])
    const base = makeMockClient({ 'expert:bad': archive })
    const client: ExpertArchiveSource = {
      ...base,
      postJson: (async () => ({ data: { url: 'https://signed.invalid/expert/bad.tar.gz', sha256: 'deadbeef' }, fetchedAt: null })) as ExpertArchiveSource['postJson'],
    }
    await expect(installExpert({ slug: 'bad', client })).rejects.toMatchObject({ code: 'EXPERT_DIGEST_MISMATCH' })
    expect(await fs.readdir(configDir)).not.toContain('agents')
    await expect(readInstalledManifest('bad')).resolves.toBeNull()
  })

  test('existing user agent file causes 409 AGENT_NAME_CONFLICT even with overwrite and stays untouched', async () => {
    await fs.mkdir(path.join(configDir, 'agents'), { recursive: true })
    await fs.writeFile(path.join(configDir, 'agents', 'solo.md'), '---\nname: solo\ndescription: user own agent\n---\nuser body')
    const archive = buildSimpleArchive([{ path: 'SKILL.md', content: 'market persona' }])
    await expect(installExpert({ slug: 'solo', client: makeMockClient({ 'expert:solo': archive }), overwrite: true }))
      .rejects.toMatchObject({ code: 'AGENT_NAME_CONFLICT', details: { agentNames: ['solo'] } })
    expect(await fs.readFile(path.join(configDir, 'agents', 'solo.md'), 'utf8')).toContain('user own agent')
  })

  test('refuses to replace an occupied market path, including a symbolic link', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'expert-market-outside-'))
    await fs.mkdir(path.join(configDir, 'market-experts'), { recursive: true })
    await fs.symlink(outside, path.join(configDir, 'market-experts', 'solo'), 'dir')
    const archive = buildSimpleArchive([{ path: 'SKILL.md', content: 'market persona' }])
    await expect(installExpert({ slug: 'solo', client: makeMockClient({ 'expert:solo': archive }) }))
      .rejects.toMatchObject({ code: 'EXPERT_ALREADY_INSTALLED' })
    await fs.access(outside)
    await fs.rm(outside, { recursive: true, force: true })
  })

  test('repeated install without overwrite gives EXPERT_ALREADY_INSTALLED; overwrite updates only market files', async () => {
    const v1 = buildSimpleArchive([{ path: 'SKILL.md', content: 'v1 body' }])
    const v2 = buildSimpleArchive([{ path: 'SKILL.md', content: 'v2 body' }])
    const client = makeMockClient({ 'expert:rep': v1, 'expert:rep2': v2 })
    await installExpert({ slug: 'rep', client, meta: { version: '1' } })
    await expect(installExpert({ slug: 'rep', client })).rejects.toMatchObject({ code: 'EXPERT_ALREADY_INSTALLED' })
    const result = await installExpert({ slug: 'rep', client: makeMockClient({ 'expert:rep': v2 }), overwrite: true, meta: { version: '2' } })
    expect(result.reused).toBe(true)
    expect(result.version).toBe('2')
    expect(await fs.readFile(path.join(configDir, 'agents', 'rep.md'), 'utf8')).toContain('v2 body')
  })

  test('non-market skill with same name is not overwritten and recorded in skills.failed while expert installs', async () => {
    const skillSlug = 'existing-skill'
    await fs.mkdir(path.join(configDir, 'skills', skillSlug), { recursive: true })
    await fs.writeFile(path.join(configDir, 'skills', skillSlug, 'SKILL.md'), '---\nname: user-skill\ndescription: mine\n---\nuser skill')
    const archive = buildSimpleArchive([{ path: 'SKILL.md', content: 'solo persona' }])
    const client = makeMockClient({ 'expert:skex': archive }, [skillSlug])
    const result = await installExpert({ slug: 'skex', client })
    expect(result.skills.installed).toEqual([])
    expect(result.skills.failed).toEqual([{ slug: skillSlug, reason: 'SKILL_CONFLICT' }])
    expect(result.warnings.length).toBeGreaterThan(0)
    expect(await fs.readFile(path.join(configDir, 'skills', skillSlug, 'SKILL.md'), 'utf8')).toContain('user skill')
    const agentMd = await fs.readFile(path.join(configDir, 'agents', 'skex.md'), 'utf8')
    expect(agentMd).not.toContain('skills:')
  })

  test('partial skill download failure degrades without blocking main expert', async () => {
    const archive = buildSimpleArchive([{ path: 'SKILL.md', content: 'solo persona' }])
    const client = makeMockClient({ 'expert:partial': archive }, ['missing-skill'])
    const result = await installExpert({ slug: 'partial', client })
    expect(result.skills.failed[0]?.slug).toBe('missing-skill')
    await fs.access(path.join(configDir, 'agents', 'partial.md'))
  })
})
