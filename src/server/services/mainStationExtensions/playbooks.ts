import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { getEchoFlowConfigDir, getEchoFlowInternalDir } from '../echoFlowConfigRoot.js'
import { MainStationContentClient } from '../mainStationContent/contentClient.js'
import { MainStationExtensionError, isRecord, moduleItems, textField } from './errors.js'

export const PLAYBOOK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
export const PLAYBOOK_MAX_BYTES = 8 * 1024 * 1024
export const PLAYBOOK_DOWNLOAD_TIMEOUT_MS = 15_000

function isPrivateOrLocalHostname(hostname: string): boolean {
  const value = hostname.toLowerCase().replace(/\.$/, '').replace(/^\[/, '').replace(/\]$/, '')
  if (value === 'localhost' || value.endsWith('.localhost') || value.endsWith('.local') || value.endsWith('.internal')) return true
  if (value === '::1' || value.startsWith('fc') || value.startsWith('fd') || value.startsWith('fe80:')) return true
  const parts = value.split('.').map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false
  return parts[0] === 10 || parts[0] === 127 || parts[0] === 0 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
}

function parseSafeArtifactUrl(raw: string): URL {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new MainStationExtensionError('PLAYBOOK_ARTIFACT_UNAVAILABLE', 502, 'invalid artifact URL')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || isPrivateOrLocalHostname(parsed.hostname)) {
    throw new MainStationExtensionError('PLAYBOOK_ARTIFACT_UNAVAILABLE', 502, 'artifact URL must be a public HTTPS resource')
  }
  return parsed
}

export type PlaybookExpert = { id: number; slug: string; name: string; nameEn: string }
export type PlaybookItem = {
  id: number
  slug: string
  title: string
  titleEn: string
  subtitle: string
  subtitleEn: string
  description: string
  descriptionEn: string
  initPrompt: string
  initPromptEn: string
  sceneSlug: string
  cover?: string
  artifactType: string
  sortOrder: number
  experts: PlaybookExpert[]
  tags: string[]
  tagsEn: string[]
}

export type HomeScene = {
  id: number
  slug: string
  name: string
  nameEn: string
  mode: string
  iconKey: string
  prompts: Array<{ title: string; prompt: string; titleEn?: string; promptEn?: string }>
  experts: PlaybookExpert[]
}

function positiveInt(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isSafeInteger(num) && num > 0 ? num : 0
}

function nestedText(raw: unknown, key: string): string {
  return isRecord(raw) ? textField(raw[key]) : ''
}

function expertsOf(raw: unknown): PlaybookExpert[] {
  if (!Array.isArray(raw)) return []
  const out: PlaybookExpert[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const id = positiveInt(entry.id)
    const slug = textField(entry.slug)
    if (!id || !slug) continue
    out.push({ id, slug, name: textField(entry.name_zh) || textField(entry.name) || slug, nameEn: textField(entry.name_en) })
  }
  return out
}

function tagsOf(raw: unknown): { tags: string[]; tagsEn: string[] } {
  if (!Array.isArray(raw)) return { tags: [], tagsEn: [] }
  return {
    tags: raw.map(entry => nestedText(entry, 'name_zh') || (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean),
    tagsEn: raw.map(entry => nestedText(entry, 'name_en')).filter(Boolean),
  }
}

function parsePlaybooks(raw: unknown, assetUrl: (value?: string) => string | null): PlaybookItem[] {
  const rows = moduleItems(raw) ?? []
  const out: PlaybookItem[] = []
  for (const entry of rows) {
    if (!isRecord(entry)) continue
    const id = positiveInt(entry.id)
    const slug = textField(entry.slug)
    if (!id || !slug) continue
    const cover = nestedText(entry.cover_asset, 'url') || textField(entry.cover) || undefined
    const { tags, tagsEn } = tagsOf(entry.tags)
    out.push({
      id,
      slug,
      title: textField(entry.title_zh) || textField(entry.title) || textField(entry.title_en) || slug,
      titleEn: textField(entry.title_en),
      subtitle: textField(entry.subtitle_zh) || textField(entry.subtitle),
      subtitleEn: textField(entry.subtitle_en),
      description: textField(entry.description_zh) || textField(entry.description) || textField(entry.description_en),
      descriptionEn: textField(entry.description_en),
      initPrompt: textField(entry.init_prompt_zh) || textField(entry.init_prompt),
      initPromptEn: textField(entry.init_prompt_en),
      sceneSlug: textField(entry.scene_slug),
      ...(cover ? { cover: assetUrl(cover) ?? cover } : {}),
      artifactType: nestedText(entry.current_revision, 'artifact_type') || textField(entry.artifact_type),
      sortOrder: positiveInt(entry.sort_order),
      experts: expertsOf(entry.experts),
      tags,
      tagsEn,
    })
  }
  return out
}

export async function listPlaybooks(client: MainStationContentClient, expertSlug?: string) {
  const slug = expertSlug?.trim().toLowerCase()
  if (slug && !PLAYBOOK_ID_RE.test(slug)) {
    throw new MainStationExtensionError('PLAYBOOK_INVALID_EXPERT_SLUG', 400)
  }
  const pathname = slug
    ? `/api/desktop-content/playbooks?expert_slug=${encodeURIComponent(slug)}`
    : '/api/desktop-content/playbooks'
  const result = await client.getJson(pathname)
  return { items: parsePlaybooks(result.data, value => client.assetUrl(value)), stale: result.stale, fetchedAt: result.fetchedAt }
}

export async function listHomeScenes(client: MainStationContentClient, refresh = false) {
  const result = await client.getJson('/api/desktop-content/home-scenes', { refresh })
  const rows = moduleItems(result.data) ?? []
  const scenes: HomeScene[] = []
  for (const entry of rows) {
    if (!isRecord(entry)) continue
    const id = positiveInt(entry.id)
    const slug = textField(entry.slug)
    if (!id || !slug) continue
    const prompts: HomeScene['prompts'] = []
    if (Array.isArray(entry.prompts)) {
      for (const item of entry.prompts) {
        if (!isRecord(item)) continue
        const prompt = textField(item.prompt)
        if (!prompt) continue
        const titleEn = textField(item.title_en)
        const promptEn = textField(item.prompt_en)
        prompts.push({
          title: textField(item.title),
          prompt,
          ...(titleEn ? { titleEn } : {}),
          ...(promptEn ? { promptEn } : {}),
        })
      }
    }
    scenes.push({
      id,
      slug,
      name: textField(entry.name_zh) || textField(entry.name) || slug,
      nameEn: textField(entry.name_en),
      mode: textField(entry.mode),
      iconKey: textField(entry.icon_key),
      prompts,
      experts: expertsOf(entry.experts),
    })
  }
  return { scenes, stale: result.stale, fetchedAt: result.fetchedAt }
}

export async function preparePlaybook(
  client: MainStationContentClient,
  rawId: string,
  options: { timeoutMs?: number; maxBytes?: number } = {},
) {
  if (!PLAYBOOK_ID_RE.test(rawId)) {
    throw new MainStationExtensionError('PLAYBOOK_INVALID_ID', 400)
  }
  const listResult = await client.getJson('/api/desktop-content/playbooks')
  const playbooks = parsePlaybooks(listResult.data, value => client.assetUrl(value))
  const matched = playbooks.find(item => String(item.id) === rawId || item.slug === rawId)
  const artifactId = matched ? String(matched.id) : rawId

  const artifactResult = await client.getJson(`/api/desktop-content/playbooks/${encodeURIComponent(artifactId)}/artifact-url`)
  const artifactData = isRecord(artifactResult.data) && isRecord(artifactResult.data.data) ? artifactResult.data.data : artifactResult.data
  const url = isRecord(artifactData) ? textField(artifactData.url) : ''
  const artifactType = isRecord(artifactData) ? textField(artifactData.artifact_type) : ''
  if (!url || !artifactType) throw new MainStationExtensionError('PLAYBOOK_ARTIFACT_UNAVAILABLE', 502)
  if (artifactType !== 'html') {
    throw new MainStationExtensionError('PLAYBOOK_UNSUPPORTED_ARTIFACT', 400, artifactType)
  }
  const parsedUrl = parseSafeArtifactUrl(url)

  const downloaded = await client.downloadUnsigned(
    url,
    options.maxBytes ?? PLAYBOOK_MAX_BYTES,
    options.timeoutMs ?? PLAYBOOK_DOWNLOAD_TIMEOUT_MS,
  )
  const contentType = (downloaded.contentType ?? '').toLowerCase()
  const looksHtml = contentType.includes('html') || parsedUrl.pathname.toLowerCase().endsWith('.html')
  if (!looksHtml || downloaded.bytes.byteLength === 0) {
    throw new MainStationExtensionError('PLAYBOOK_INVALID_ARTIFACT', 502, 'artifact is not HTML')
  }

  const cacheDir = path.join(getEchoFlowInternalDir(getEchoFlowConfigDir()), 'playbooks')
  await fs.mkdir(cacheDir, { recursive: true, mode: 0o700 })
  const hash = createHash('sha256').update(`${artifactId}:${url}`).digest('hex').slice(0, 12)
  const filePath = path.join(cacheDir, `${artifactId}-${hash}.html`)
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await fs.writeFile(tmpPath, downloaded.bytes, { mode: 0o600 })
    await fs.rename(tmpPath, filePath)
    await fs.chmod(filePath, 0o600)
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }

  const basePrompt = matched?.initPrompt || ''
  const referenceBlock = [
    '【做同款参考】参考案例 HTML 已保存到本地文件（请先用文件读取工具完整读取）：',
    filePath,
    '请参考该案例的结构与风格，结合我的需求重新创作内容。标题、文案与示例数据均为演示内容，请替换为我的实际业务内容；不要复刻预览壳注入的脚本或标签。',
  ].join('\n')
  const prompt = basePrompt ? `${basePrompt}\n\n${referenceBlock}` : referenceBlock
  return { prompt, referencePath: filePath, artifactType: 'html' as const }
}
