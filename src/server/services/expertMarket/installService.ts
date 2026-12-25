import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getClaudeConfigHomeDir } from '../../../utils/envUtils.js'
import { parseFrontmatter } from '../../../utils/frontmatterParser.js'
import { clearAgentDefinitionsCache } from '../../../tools/AgentTool/loadAgentsDir.js'
import { clearSkillCaches } from '../../../skills/loadSkillsDir.js'
import { clearCommandsCache } from '../../../commands.js'
import { MainStationContentClient, MainStationContentError } from '../mainStationContent/contentClient.js'
import { ECHOFLOW_BASE_URLS } from '../echoflowApiService.js'
import { EXPERT_SIDECAR_FILE, readTarGz } from './targz.js'
import { adaptExpertPersonas, assertSkillArchive, parseExpertContent, sanitizeAgentSegment } from './personaAdapter.js'

export const EXPERT_MARKET_ID = 'echoflow-expert-market'
export const EXPERT_SIDECAR_NAME = 'manifest.json'
export const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/

export class ExpertMarketError extends Error {
  constructor(
    readonly code:
      | 'INVALID_SLUG'
      | 'INVALID_REQUEST'
      | 'EXPERT_MARKET_AUTH_REQUIRED'
      | 'EXPERT_NOT_FOUND'
      | 'EXPERT_NOT_INSTALLED'
      | 'EXPERT_ALREADY_INSTALLED'
      | 'AGENT_NAME_CONFLICT'
      | 'EXPERT_ARCHIVE_INVALID'
      | 'EXPERT_DIGEST_MISMATCH'
      | 'EXPERT_UPSTREAM_UNAVAILABLE',
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ExpertMarketError'
  }
}

export type ExpertArchiveSource = Pick<MainStationContentClient, 'getJson' | 'postJson' | 'downloadUnsigned'>

export type ExpertInstallMeta = {
  version?: string
  kind?: 'single' | 'team'
  name?: string
  description?: string
}

export type InstalledExpertManifest = {
  schemaVersion: 1
  source: typeof EXPERT_MARKET_ID
  slug: string
  version: string
  kind: 'single' | 'team'
  agentFiles: string[]
  memberAgentNames: string[]
  skills: Array<{ slug: string; installedByMarket: boolean }>
  assetFiles: string[]
  installedAt: string
}

type SkillSidecar = {
  schemaVersion: 1
  source: typeof EXPERT_MARKET_ID
  slug: string
  referencingExperts: string[]
}

export type InstallResult = {
  ok: true
  slug: string
  version: string
  agentName: string
  memberAgentNames: string[]
  skills: {
    installed: string[]
    total: number
    failed: Array<{ slug: string; reason: string }>
  }
  prompts: string[]
  warnings: string[]
  reused: boolean
}

export function isValidExpertSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug)
}

export function configRootDir(): string {
  return process.env.CLAUDE_CONFIG_DIR
    ? path.resolve(process.env.CLAUDE_CONFIG_DIR)
    : path.resolve(getClaudeConfigHomeDir())
}

function configPaths(root = configRootDir()) {
  return {
    root,
    marketRoot: path.join(root, 'market-experts'),
    agentsDir: path.join(root, 'agents'),
    skillsDir: path.join(root, 'skills'),
  }
}

export function clearMarketCaches(): void {
  clearAgentDefinitionsCache()
  clearSkillCaches()
  try {
    clearCommandsCache()
  } catch {
    clearSkillCaches()
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target)
    return true
  } catch {
    return false
  }
}

async function isRegularDirectory(target: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(target)
    return stat.isDirectory()
  } catch {
    return false
  }
}

async function readJsonFile<T>(file: string): Promise<T | null> {
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile()) return null
    return JSON.parse(await fs.readFile(file, 'utf8')) as T
  } catch {
    return null
  }
}

export async function readInstalledManifest(slug: string): Promise<InstalledExpertManifest | null> {
  if (!isValidExpertSlug(slug)) return null
  const expertRoot = path.join(configPaths().marketRoot, slug)
  if (!await isRegularDirectory(expertRoot)) return null
  const manifest = await readJsonFile<InstalledExpertManifest>(path.join(expertRoot, EXPERT_SIDECAR_NAME))
  if (!manifest || manifest.source !== EXPERT_MARKET_ID || !Array.isArray(manifest.agentFiles)) return null
  return manifest
}

export async function listInstalledManifests(): Promise<InstalledExpertManifest[]> {
  const { marketRoot } = configPaths()
  let entries: string[]
  try {
    entries = await fs.readdir(marketRoot)
  } catch {
    return []
  }
  const results = await Promise.all(entries.map(entry => readInstalledManifest(entry)))
  return results.filter((item): item is InstalledExpertManifest => item !== null)
}

async function downloadVerifiedArchive(
  client: ExpertArchiveSource,
  type: 'expert' | 'skill',
  slug: string,
  format: string,
): Promise<Buffer> {
  let signed: { url?: string; sha256?: string; size?: number }
  try {
    const response = await client.postJson<{ url?: string; sha256?: string; size?: number }>(
      `/api/desktop-content/catalog/${type}/${encodeURIComponent(slug)}/download-url?format=${encodeURIComponent(format)}`,
    )
    signed = response.data ?? {}
  } catch (error) {
    throw mapArchiveDownloadError(error, `Artifact not found for ${slug}`)
  }
  if (!signed.url || typeof signed.url !== 'string') {
    throw new ExpertMarketError('EXPERT_UPSTREAM_UNAVAILABLE', 'Download URL response did not include url')
  }
  const downloadUrl = new URL(signed.url, ECHOFLOW_BASE_URLS.main).toString()
  let bytes: Buffer
  try {
    const downloaded = await client.downloadUnsigned(downloadUrl, MAX_DOWNLOAD_BYTES, 60_000)
    bytes = downloaded.bytes
  } catch (error) {
    throw mapArchiveDownloadError(error, `Download failed for ${slug}`)
  }
  if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
    throw new ExpertMarketError('EXPERT_ARCHIVE_INVALID', 'Downloaded archive exceeds 32MB limit')
  }
  if (signed.sha256) {
    const actual = createHash('sha256').update(bytes).digest('hex').toLowerCase()
    if (actual !== signed.sha256.trim().toLowerCase()) {
      throw new ExpertMarketError('EXPERT_DIGEST_MISMATCH', 'Downloaded archive sha256 does not match signed digest')
    }
  }
  return bytes
}

export async function fetchExpertDetailSafe(client: ExpertArchiveSource, slug: string): Promise<{
  prompts: string[]
  bundledSkills: string[]
  defaultInitPrompt: string
}> {
  try {
    const response = await client.getJson<Record<string, unknown>>(`/api/desktop-content/catalog/expert/${encodeURIComponent(slug)}`)
    const data = response.data ?? {}
    const skillsRaw = data.skills
    const bundledSkills = Array.isArray(skillsRaw)
      ? skillsRaw
          .map(item => typeof item === 'string' ? item : (item && typeof item === 'object' && typeof (item as { slug?: unknown }).slug === 'string' ? (item as { slug: string }).slug : ''))
          .map(item => item.trim())
          .filter(item => SLUG_PATTERN.test(item))
      : []
    const promptsRaw = data.prompts
    const prompts = Array.isArray(promptsRaw)
      ? promptsRaw
          .map(item => typeof item === 'string' ? item : (item && typeof item === 'object' && typeof (item as { prompt?: unknown }).prompt === 'string' ? (item as { prompt: string }).prompt : ''))
          .map(item => item.trim())
          .filter(Boolean)
      : []
    const profile = data.expert_profile as { default_init_prompt?: unknown } | undefined
    const defaultInitPrompt = typeof profile?.default_init_prompt === 'string' ? profile.default_init_prompt.trim() : ''
    return { prompts, bundledSkills: Array.from(new Set(bundledSkills)), defaultInitPrompt }
  } catch {
    return { prompts: [], bundledSkills: [], defaultInitPrompt: '' }
  }
}

function safeChildPath(base: string, relative: string): string {
  const target = path.resolve(base, relative)
  const resolvedBase = path.resolve(base)
  if (!target.startsWith(`${resolvedBase}${path.sep}`)) {
    throw new ExpertMarketError('EXPERT_ARCHIVE_INVALID', `Archive path escapes target directory: ${relative}`)
  }
  return target
}

async function writeSkillTree(targetDir: string, entries: ReturnType<typeof assertSkillArchive>, slug: string): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true, mode: 0o700 })
  const ordered = [...entries].sort((left, right) => {
    if (left.path === 'SKILL.md') return 1
    if (right.path === 'SKILL.md') return -1
    return left.kind === right.kind ? 0 : left.kind === 'directory' ? -1 : 1
  })
  for (const entry of ordered) {
    const target = safeChildPath(targetDir, entry.path)
    if (entry.kind === 'directory') {
      await fs.mkdir(target, { recursive: true })
    } else {
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, entry.body, { mode: 0o600 })
    }
  }
  const sidecar: SkillSidecar = {
    schemaVersion: 1,
    source: EXPERT_MARKET_ID,
    slug,
    referencingExperts: [],
  }
  await fs.writeFile(path.join(targetDir, EXPERT_SIDECAR_FILE), JSON.stringify(sidecar, null, 2), { mode: 0o600 })
}

export async function installExpert(options: {
  slug: string
  client: ExpertArchiveSource
  overwrite?: boolean
  skillSlugs?: string[]
  meta?: ExpertInstallMeta
}): Promise<InstallResult> {
  const { slug, client, overwrite = false, meta = {} } = options
  if (!isValidExpertSlug(slug)) {
    throw new ExpertMarketError('INVALID_SLUG', `Invalid expert slug: ${slug}`)
  }
  const paths = configPaths()
  const existingManifest = await readInstalledManifest(slug)
  if (existingManifest && !overwrite) {
    throw new ExpertMarketError('EXPERT_ALREADY_INSTALLED', `Expert is already installed: ${slug}`)
  }
  const assetRoot = path.join(paths.marketRoot, slug)
  if (!existingManifest && await pathExists(assetRoot)) {
    throw new ExpertMarketError('EXPERT_ALREADY_INSTALLED', `Expert market path is already occupied: ${slug}`)
  }

  let archiveBytes: Buffer
  try {
    archiveBytes = await downloadVerifiedArchive(client, 'expert', slug, 'expert-content.tar.gz')
  } catch (error) {
    throw mapArchiveDownloadError(error, 'expert archive download failed')
  }

  let content: ReturnType<typeof parseExpertContent>
  try {
    content = parseExpertContent(readTarGz(archiveBytes))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new ExpertMarketError('EXPERT_ARCHIVE_INVALID', `Expert archive is invalid: ${detail}`)
  }

  const detail = await fetchExpertDetailSafe(client, slug)
  const requestedSkillSlugs = options.skillSlugs ?? detail.bundledSkills
  const skillWarnings: string[] = []
  const skillFailed: Array<{ slug: string; reason: string }> = []
  const availableSkills: string[] = []
  const skillsToTrack: Array<{ slug: string; installedByMarket: boolean }> = []

  await fs.mkdir(paths.skillsDir, { recursive: true, mode: 0o700 })
  await fs.mkdir(paths.marketRoot, { recursive: true, mode: 0o700 })
  const stagingRoot = path.join(paths.marketRoot, `.staging-${randomUUID()}`)
  await fs.mkdir(stagingRoot, { recursive: true, mode: 0o700 })

  const newlyCreatedSkills: string[] = []
  const touchedSkillSidecars: Array<{ path: string; before: string | null }> = []

  try {
    for (const rawSkillSlug of requestedSkillSlugs) {
      const skillSlug = sanitizeAgentSegment(rawSkillSlug)
      if (!SLUG_PATTERN.test(skillSlug) || rawSkillSlug !== skillSlug) {
        skillFailed.push({ slug: rawSkillSlug, reason: 'INVALID_SKILL_SLUG' })
        skillWarnings.push(`Skipped bundled skill ${rawSkillSlug}: invalid skill slug`)
        continue
      }
      const skillDir = path.join(paths.skillsDir, skillSlug)
      const sidecarPath = path.join(skillDir, EXPERT_SIDECAR_FILE)
      if (await pathExists(skillDir)) {
        const skillStat = await fs.lstat(skillDir)
        if (!skillStat.isDirectory()) {
          skillFailed.push({ slug: skillSlug, reason: 'SKILL_CONFLICT' })
          skillWarnings.push(`Skipped bundled skill ${skillSlug}: an unsafe non-directory path already exists`)
          continue
        }
        const sidecar = await readJsonFile<SkillSidecar>(sidecarPath)
        if (sidecar && sidecar.source === EXPERT_MARKET_ID && Array.isArray(sidecar.referencingExperts)) {
          touchedSkillSidecars.push({ path: sidecarPath, before: await fs.readFile(sidecarPath, 'utf8') })
          const refs = new Set(sidecar.referencingExperts)
          refs.add(slug)
          await fs.writeFile(sidecarPath, JSON.stringify({ ...sidecar, referencingExperts: Array.from(refs).sort() }, null, 2), { mode: 0o600 })
          availableSkills.push(skillSlug)
          skillsToTrack.push({ slug: skillSlug, installedByMarket: true })
          continue
        }
        skillFailed.push({ slug: skillSlug, reason: 'SKILL_CONFLICT' })
        skillWarnings.push(`Skipped bundled skill ${skillSlug}: a non-market skill with the same name already exists`)
        continue
      }

      try {
        const skillBytes = await downloadVerifiedArchive(client, 'skill', skillSlug, 'skill-dir.tar.gz')
        const skillEntries = assertSkillArchive(readTarGz(skillBytes))
        const stagedSkillDir = path.join(stagingRoot, `skill-${skillSlug}`)
        await writeSkillTree(stagedSkillDir, skillEntries, skillSlug)
        try {
          await fs.rename(stagedSkillDir, skillDir)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'EEXIST' || code === 'ENOTEMPTY') {
            skillFailed.push({ slug: skillSlug, reason: 'SKILL_CONFLICT' })
            skillWarnings.push(`Skipped bundled skill ${skillSlug}: directory was created concurrently`)
            continue
          }
          throw error
        }
        newlyCreatedSkills.push(skillDir)
        await fs.writeFile(path.join(skillDir, EXPERT_SIDECAR_FILE), JSON.stringify({
          schemaVersion: 1,
          source: EXPERT_MARKET_ID,
          slug: skillSlug,
          referencingExperts: [slug],
        } satisfies SkillSidecar, null, 2), { mode: 0o600 })
        availableSkills.push(skillSlug)
        skillsToTrack.push({ slug: skillSlug, installedByMarket: true })
      } catch (error) {
        const reason = error instanceof ExpertMarketError ? error.code : (error as { code?: string })?.code || 'SKILL_INSTALL_FAILED'
        skillFailed.push({ slug: skillSlug, reason })
        skillWarnings.push(`Bundled skill ${skillSlug} could not be installed: ${reason}`)
      }
    }

    const adapted = adaptExpertPersonas({
      expertSlug: slug,
      displayName: meta.name || slug,
      description: meta.description || slug,
      persona: content.persona,
      members: content.members,
      assetRoot,
      skills: Array.from(new Set(availableSkills)),
    })

    const agentFiles = adapted.members.map(member => member.agentType)
    const existingManagedAgents = new Set(existingManifest?.agentFiles ?? [])
    const conflicts: string[] = []
    for (const agentType of agentFiles) {
      const target = path.join(paths.agentsDir, `${agentType}.md`)
      if (await pathExists(target) && !existingManagedAgents.has(agentType)) {
        conflicts.push(agentType)
      }
    }
    if (conflicts.length > 0) {
      throw new ExpertMarketError('AGENT_NAME_CONFLICT', 'One or more agent names already exist outside this market expert', { agentNames: conflicts })
    }

    const stagedAssetsDir = path.join(stagingRoot, 'assets')
    await fs.mkdir(stagedAssetsDir, { recursive: true, mode: 0o700 })
    const assetFiles: string[] = []
    for (const asset of content.assets) {
      const target = safeChildPath(stagedAssetsDir, asset.path)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, asset.body)
      assetFiles.push(asset.path)
    }

    await fs.mkdir(paths.agentsDir, { recursive: true, mode: 0o700 })
    const backupsDir = path.join(stagingRoot, 'backups')
    await fs.mkdir(backupsDir, { recursive: true })
    const backedUpAgents: Array<{ target: string; backup: string }> = []
    const createdAgents: string[] = []
    const tempFiles: string[] = []
    let oldAssetDirBackup: string | null = null
    let newAssetsPlaced = false

    try {
      for (const member of adapted.members) {
        const target = path.join(paths.agentsDir, `${member.agentType}.md`)
        const tmp = path.join(paths.agentsDir, `.tmp-${randomUUID()}.md`)
        tempFiles.push(tmp)
        await fs.writeFile(tmp, member.markdown, { mode: 0o600 })
        if (existingManagedAgents.has(member.agentType) && await pathExists(target)) {
          const stat = await fs.lstat(target)
          if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new ExpertMarketError('AGENT_NAME_CONFLICT', `Refusing to overwrite non-regular agent file: ${member.agentType}`, { agentNames: [member.agentType] })
          }
          const backup = path.join(backupsDir, `${member.agentType}.md`)
          await fs.copyFile(target, backup)
          backedUpAgents.push({ target, backup })
          await fs.unlink(target)
        }
        try {
          await fs.link(tmp, target)
          createdAgents.push(target)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
            throw new ExpertMarketError('AGENT_NAME_CONFLICT', `Agent file appeared concurrently: ${member.agentType}`, { agentNames: [member.agentType] })
          }
          throw error
        }
      }

      if (await pathExists(assetRoot)) {
        oldAssetDirBackup = path.join(backupsDir, 'previous-assets')
        await fs.rename(assetRoot, oldAssetDirBackup)
      }
      await fs.rename(stagedAssetsDir, assetRoot)
      newAssetsPlaced = true

      const version = meta.version ?? ''
      const manifest: InstalledExpertManifest = {
        schemaVersion: 1,
        source: EXPERT_MARKET_ID,
        slug,
        version,
        kind: adapted.members.length > 1 ? 'team' : 'single',
        agentFiles,
        memberAgentNames: adapted.members.slice(1).map(member => member.agentType),
        skills: skillsToTrack.map(item => ({ slug: item.slug, installedByMarket: item.installedByMarket })),
        assetFiles,
        installedAt: new Date().toISOString(),
      }
      await fs.writeFile(path.join(assetRoot, EXPERT_SIDECAR_NAME), JSON.stringify(manifest, null, 2), { mode: 0o600 })

      // Remove agent files from a previous market-managed version that are no longer part of the team.
      for (const oldAgent of existingManagedAgents) {
        if (agentFiles.includes(oldAgent)) continue
        const staleTarget = path.join(paths.agentsDir, `${oldAgent}.md`)
        try {
          const st = await fs.lstat(staleTarget)
          if (!st.isSymbolicLink() && st.isFile()) {
            const { frontmatter } = parseFrontmatter(await fs.readFile(staleTarget, 'utf8'))
            if (frontmatter.name === oldAgent) await fs.unlink(staleTarget)
          }
        } catch { /* ignore cleanup errors for already-removed files */ }
      }

      clearMarketCaches()
      return {
        ok: true,
        slug,
        version,
        agentName: adapted.agentType,
        memberAgentNames: manifest.memberAgentNames,
        skills: {
          installed: Array.from(new Set(availableSkills)),
          total: requestedSkillSlugs.length,
          failed: skillFailed,
        },
        prompts: detail.prompts,
        warnings: [...adapted.warnings, ...skillWarnings],
        reused: Boolean(existingManifest),
      }
    } catch (innerError) {
      for (const target of createdAgents) {
        await fs.rm(target, { force: true }).catch(() => {})
      }
      for (const backup of backedUpAgents) {
        await fs.rename(backup.backup, backup.target).catch(() => {})
      }
      if (newAssetsPlaced) await fs.rm(assetRoot, { recursive: true, force: true }).catch(() => {})
      if (oldAssetDirBackup && await pathExists(oldAssetDirBackup)) {
        await fs.rename(oldAssetDirBackup, assetRoot).catch(() => {})
      }
      throw innerError
    } finally {
      for (const tmp of tempFiles) {
        await fs.rm(tmp, { force: true }).catch(() => {})
      }
    }
  } catch (error) {
    for (const skillDir of newlyCreatedSkills) {
      await fs.rm(skillDir, { recursive: true, force: true }).catch(() => {})
    }
    for (const sidecar of touchedSkillSidecars) {
      if (sidecar.before !== null) await fs.writeFile(sidecar.path, sidecar.before, { mode: 0o600 }).catch(() => {})
    }
    clearMarketCaches()
    throw error
  } finally {
    await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => {})
  }
}

function mapArchiveDownloadError(error: unknown, fallback: string): unknown {
  if (error instanceof ExpertMarketError) return error
  if (error instanceof MainStationContentError) {
    if (error.code === 'auth_required') return new ExpertMarketError('EXPERT_MARKET_AUTH_REQUIRED', 'Bind a main-station key before installing')
    if (error.code === 'not_found') return new ExpertMarketError('EXPERT_NOT_FOUND', fallback)
  }
  return new ExpertMarketError('EXPERT_UPSTREAM_UNAVAILABLE', error instanceof Error ? error.message : fallback)
}

export async function uninstallExpert(slug: string): Promise<{ ok: true; removedAgents: string[]; removedSkills: string[] }> {
  if (!isValidExpertSlug(slug)) {
    throw new ExpertMarketError('INVALID_SLUG', `Invalid expert slug: ${slug}`)
  }
  const paths = configPaths()
  const manifest = await readInstalledManifest(slug)
  if (!manifest) {
    throw new ExpertMarketError('EXPERT_NOT_INSTALLED', `Expert is not installed: ${slug}`)
  }

  const removedAgents: string[] = []
  for (const agentType of manifest.agentFiles) {
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(agentType) || agentType.length > 64) continue
    const target = path.join(paths.agentsDir, `${agentType}.md`)
    try {
      const stat = await fs.lstat(target)
      if (stat.isSymbolicLink() || !stat.isFile()) continue
      const { frontmatter } = parseFrontmatter(await fs.readFile(target, 'utf8'))
      if (frontmatter.name !== agentType) continue
      await fs.unlink(target)
      removedAgents.push(agentType)
    } catch {
      // Already absent or unreadable; continue removing the remaining files.
    }
  }

  const removedSkills: string[] = []
  for (const skill of manifest.skills ?? []) {
    const skillSlug = skill.slug
    if (!isValidExpertSlug(skillSlug)) continue
    const skillDir = path.join(paths.skillsDir, skillSlug)
    if (!await isRegularDirectory(skillDir)) continue
    const sidecarPath = path.join(skillDir, EXPERT_SIDECAR_FILE)
    const sidecar = await readJsonFile<SkillSidecar>(sidecarPath)
    if (!sidecar || sidecar.source !== EXPERT_MARKET_ID) continue
    const remaining = sidecar.referencingExperts.filter(ref => ref !== slug)
    if (remaining.length === 0) {
      try {
        await fs.rm(skillDir, { recursive: true, force: true })
        removedSkills.push(skillSlug)
      } catch {
        // Leave the directory if removal fails.
      }
    } else {
      await fs.writeFile(sidecarPath, JSON.stringify({ ...sidecar, referencingExperts: remaining }, null, 2), { mode: 0o600 })
    }
  }

  await fs.rm(path.join(paths.marketRoot, slug), { recursive: true, force: true })
  clearMarketCaches()
  return { ok: true, removedAgents, removedSkills }
}
