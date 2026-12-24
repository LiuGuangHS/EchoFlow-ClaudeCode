import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { ApiRequestContext } from '../remoteBrowserPolicy.js'
import { MainStationContentClient, MainStationContentError } from '../services/mainStationContent/contentClient.js'
import { ECHOFLOW_BASE_URLS } from '../services/echoflowApiService.js'
import {
  ExpertMarketError,
  SLUG_PATTERN,
  configRootDir,
  fetchExpertDetailSafe,
  installExpert,
  isValidExpertSlug,
  listInstalledManifests,
  readInstalledManifest,
  uninstallExpert,
  type ExpertArchiveSource,
} from '../services/expertMarket/installService.js'

const CATALOG_PATH = '/api/desktop-content/catalog/expert?kernel_api=&format=expert-content.tar.gz'
const MAX_ASSET_BYTES = 2 * 1024 * 1024
const ALLOWED_IMAGE_MIME = /^image\/[a-z0-9.+-]+$/i

type RawExpertItem = {
  id?: number | string
  slug?: string
  name_zh?: string
  name_en?: string
  description_zh?: string
  description_en?: string
  version?: string | number
  category_ids?: number[]
  category_id?: number
  tag_ids?: number[]
  expert_kind?: 'single' | 'team' | string
  download_count?: number
  opening_prompts?: unknown
  opening_prompts_zh?: unknown
  opening_prompts_en?: unknown
  icon_asset?: { url?: string } | null
  artifact?: { version?: string | number } | null
}

type RawCatalog = {
  items?: RawExpertItem[]
  categories?: Array<{ id: number; slug: string; name_zh?: string; name_en?: string; sort_order?: number }>
  tags?: Array<{ id: number; slug?: string; name_zh?: string; name_en?: string }>
}

type RawShowcase = {
  id?: number | string
  slug?: string
  title_zh?: string
  title_en?: string
  subtitle_zh?: string
  subtitle_en?: string
  cover_asset?: { url?: string } | null
  sort_order?: number
  experts?: Array<{ slug?: string }>
}

export type ExpertMarketClient = ExpertArchiveSource & Partial<Pick<MainStationContentClient, 'assetUrl' | 'getBearerKey' | 'baseUrl'>>

let sharedClient: MainStationContentClient | null = null
let overrideClient: ExpertMarketClient | null = null

export function setExpertMarketClientForTests(client: ExpertMarketClient | null): void {
  overrideClient = client
}

function getClient(): ExpertMarketClient {
  if (overrideClient) return overrideClient
  if (!sharedClient) sharedClient = new MainStationContentClient()
  return sharedClient
}

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map(item => typeof item === 'string' ? item : '')
    .map(item => item.trim())
    .filter(Boolean)
}

function assetProxyUrl(client: ExpertMarketClient, raw: string | undefined | null): string | null {
  if (!raw) return null
  const absolute = typeof client.assetUrl === 'function'
    ? client.assetUrl(raw)
    : new URL(raw, ECHOFLOW_BASE_URLS.main).toString()
  return absolute ? `/api/expert-market/asset?url=${encodeURIComponent(absolute)}` : null
}

async function fetchCatalogData(client: ExpertMarketClient, refresh = false) {
  let rawCatalog: RawCatalog
  let stale = false
  let fetchedAt: string | null = null
  try {
    const result = await client.getJson<RawCatalog>(CATALOG_PATH, { refresh })
    rawCatalog = result.data ?? {}
    stale = result.stale
    fetchedAt = result.fetchedAt
  } catch (error) {
    throw mapUpstreamError(error)
  }

  const tagMap = new Map<number, { zh: string; en: string }>()
  for (const tag of rawCatalog.tags ?? []) {
    tagMap.set(tag.id, { zh: tag.name_zh || tag.slug || '', en: tag.name_en || tag.slug || tag.name_zh || '' })
  }
  const categories = (rawCatalog.categories ?? []).map(category => ({
    id: category.id,
    slug: category.slug,
    nameZh: category.name_zh || category.slug,
    nameEn: category.name_en || category.slug,
    sortOrder: category.sort_order ?? 0,
  })).sort((left, right) => left.sortOrder - right.sortOrder)

  const installedManifests = await listInstalledManifests()
  const installedMap = new Map(installedManifests.map(item => [item.slug, item]))

  const items = (rawCatalog.items ?? [])
    .filter(item => typeof item.slug === 'string' && isValidExpertSlug(item.slug))
    .map((item) => {
      const slug = item.slug!
      const categoryIds = Array.isArray(item.category_ids) && item.category_ids.length > 0
        ? item.category_ids
        : typeof item.category_id === 'number' ? [item.category_id] : []
      const tags = (item.tag_ids ?? []).map(id => tagMap.get(id)?.zh).filter((tag): tag is string => Boolean(tag))
      const tagsEn = (item.tag_ids ?? []).map(id => tagMap.get(id)?.en).filter((tag): tag is string => Boolean(tag))
      const openingPromptsZh = toStringList(item.opening_prompts_zh)
      const openingPromptsEn = toStringList(item.opening_prompts_en)
      const openingFallback = toStringList(item.opening_prompts)
      const installed = installedMap.get(slug)
      return {
        slug,
        name: item.name_zh || item.name_en || slug,
        nameEn: item.name_en || item.name_zh || slug,
        description: item.description_zh || item.description_en || '',
        descriptionEn: item.description_en || item.description_zh || '',
        version: String(item.version ?? item.artifact?.version ?? ''),
        kind: item.expert_kind === 'team' ? 'team' as const : 'single' as const,
        iconUrl: assetProxyUrl(client, item.icon_asset?.url),
        categoryIds,
        categoryId: categoryIds[0] ?? null,
        tags: tags.slice(0, 3),
        tagsEn: tagsEn.slice(0, 3),
        allTags: tags,
        downloads: item.download_count ?? 0,
        openingPrompts: (openingPromptsZh.length > 0 ? openingPromptsZh : openingFallback).slice(0, 6),
        openingPromptsEn: (openingPromptsEn.length > 0 ? openingPromptsEn : openingFallback).slice(0, 6),
        installable: true,
        installed: Boolean(installed),
        installedVersion: installed?.version || null,
      }
    })

  let showcases: Array<{
    id: string | number
    slug: string
    title: string
    titleEn: string
    subtitle: string
    subtitleEn: string
    coverUrl: string | null
    expertSlugs: string[]
    sortOrder: number
  }> = []
  try {
    const showcaseResult = await client.getJson<RawShowcase[] | { items?: RawShowcase[] }>('/api/desktop-content/expert-showcases', { refresh })
    const rawShowcases = Array.isArray(showcaseResult.data)
      ? showcaseResult.data
      : Array.isArray(showcaseResult.data?.items) ? showcaseResult.data.items : []
    showcases = rawShowcases.map(showcase => ({
      id: showcase.id ?? showcase.slug ?? '',
      slug: showcase.slug ?? '',
      title: showcase.title_zh || showcase.title_en || showcase.slug || '',
      titleEn: showcase.title_en || showcase.title_zh || showcase.slug || '',
      subtitle: showcase.subtitle_zh || showcase.subtitle_en || '',
      subtitleEn: showcase.subtitle_en || showcase.subtitle_zh || '',
      coverUrl: assetProxyUrl(client, showcase.cover_asset?.url),
      expertSlugs: (showcase.experts ?? []).map(expert => expert.slug).filter((slug): slug is string => Boolean(slug)),
      sortOrder: showcase.sort_order ?? 0,
    })).sort((left, right) => left.sortOrder - right.sortOrder)
  } catch {
    showcases = []
  }

  return { items, categories, showcases, stale, fetchedAt }
}

export function isAllowedAssetUrl(raw: string, allowedHosts: ReadonlySet<string>): URL | null {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:') return null
    if (!allowedHosts.has(parsed.host)) return null
    if (!/^\/api\/desktop-content\/assets\/\d+\/content$/.test(parsed.pathname)) return null
    return parsed
  } catch {
    return null
  }
}

async function proxyAsset(rawUrl: string | null, client: ExpertMarketClient): Promise<Response> {
  if (!rawUrl) {
    return Response.json({ error: 'INVALID_REQUEST', message: 'url query parameter is required' }, { status: 400 })
  }
  const defaultHost = new URL(ECHOFLOW_BASE_URLS.main).host
  const clientBaseUrl = (client as { baseUrl?: string }).baseUrl
  const allowedHosts = new Set(['api.echoflowai.cc', defaultHost])
  if (clientBaseUrl) {
    try { allowedHosts.add(new URL(clientBaseUrl).host) } catch { /* ignore invalid custom host */ }
  }
  const parsed = isAllowedAssetUrl(rawUrl, allowedHosts)
  if (!parsed) {
    return Response.json({ error: 'INVALID_REQUEST', message: 'Asset URL is not on the allowed host or path' }, { status: 400 })
  }

  const doFetch = (key: string | null) => fetch(parsed.toString(), {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    ...(key ? { headers: { Authorization: `Bearer ${key}` } } : {}),
  })

  let response: Response
  try {
    response = await doFetch(null)
    if (response.status === 401) {
      const sk = typeof client.getBearerKey === 'function' ? await client.getBearerKey() : null
      if (sk) response = await doFetch(sk)
    }
  } catch {
    return Response.json({ error: 'EXPERT_UPSTREAM_UNAVAILABLE', message: 'Asset download failed' }, { status: 502 })
  }
  if (!response.ok || !response.body) {
    return Response.json({ error: 'EXPERT_UPSTREAM_UNAVAILABLE', message: `Asset upstream returned ${response.status}` }, { status: response.status === 404 ? 404 : 502 })
  }
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim()
  if (!ALLOWED_IMAGE_MIME.test(contentType)) {
    return Response.json({ error: 'INVALID_REQUEST', message: 'Asset is not an image' }, { status: 415 })
  }
  const length = Number(response.headers.get('content-length') ?? 0)
  if (length > MAX_ASSET_BYTES) {
    return Response.json({ error: 'INVALID_REQUEST', message: 'Asset exceeds size limit' }, { status: 413 })
  }
  const chunks: Buffer[] = []
  let total = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_ASSET_BYTES) {
        return Response.json({ error: 'INVALID_REQUEST', message: 'Asset exceeds size limit' }, { status: 413 })
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  return new Response(new Uint8Array(Buffer.concat(chunks)), {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=86400',
    },
  })
}

function mapUpstreamError(error: unknown): unknown {
  if (error instanceof MainStationContentError) {
    if (error.code === 'auth_required') {
      return new ExpertMarketError('EXPERT_MARKET_AUTH_REQUIRED', 'Bind a main-station key to browse the expert market')
    }
    if (error.code === 'not_found') return new ExpertMarketError('EXPERT_NOT_FOUND', 'Expert not found')
  }
  return error
}

function statusForCode(code: string): number {
  switch (code) {
    case 'INVALID_SLUG':
    case 'INVALID_REQUEST':
      return 400
    case 'EXPERT_MARKET_AUTH_REQUIRED':
      return 401
    case 'EXPERT_NOT_FOUND':
    case 'EXPERT_NOT_INSTALLED':
      return 404
    case 'EXPERT_ALREADY_INSTALLED':
    case 'AGENT_NAME_CONFLICT':
      return 409
    case 'EXPERT_ARCHIVE_INVALID':
    case 'EXPERT_DIGEST_MISMATCH':
      return 422
    default:
      return 502
  }
}

function errorPayload(error: unknown): { status: number; body: Record<string, unknown> } {
  const mapped = mapUpstreamError(error)
  if (mapped instanceof ExpertMarketError) {
    return {
      status: statusForCode(mapped.code),
      body: { error: mapped.code, message: mapped.message, ...(mapped.details ?? {}) },
    }
  }
  return {
    status: 502,
    body: { error: 'EXPERT_UPSTREAM_UNAVAILABLE', message: error instanceof Error ? error.message : String(error) },
  }
}

export async function handleExpertMarketApi(
  req: Request,
  url: URL,
  segments: string[],
  context: ApiRequestContext = {},
): Promise<Response> {
  if (context.remoteBrowser && req.method !== 'GET') {
    return Response.json({ error: 'desktop_only' }, { status: 403 })
  }

  try {
    const client = getClient()
    const sub = segments[2]
    const method = req.method

    if (method === 'GET' && sub === 'catalog' && !segments[3]) {
      const result = await fetchCatalogData(client, url.searchParams.get('refresh') === '1')
      return Response.json(result)
    }

    if (method === 'GET' && sub === 'asset' && !segments[3]) {
      return await proxyAsset(url.searchParams.get('url'), client)
    }

    if (sub === 'experts' && segments[3] && !segments[4]) {
      let slug: string
      try {
        slug = decodeURIComponent(segments[3])
      } catch {
        return Response.json({ error: 'INVALID_SLUG', message: 'Invalid slug encoding' }, { status: 400 })
      }
      if (!SLUG_PATTERN.test(slug)) {
        return Response.json({ error: 'INVALID_SLUG', message: `Invalid expert slug: ${slug}` }, { status: 400 })
      }
      if (method === 'GET') {
        const catalog = await fetchCatalogData(client)
        const expert = catalog.items.find(item => item.slug === slug)
        if (!expert) {
          return Response.json({ error: 'EXPERT_NOT_FOUND', message: `Expert not found: ${slug}` }, { status: 404 })
        }
        const detail = await fetchExpertDetailSafe(client, slug)
        const installedInfo = await readInstalledManifest(slug)
        const agentNames: string[] = []
        try {
          const files = await fs.readdir(path.join(configRootDir(), 'agents'))
          const owned = new Set(installedInfo?.agentFiles ?? [])
          for (const file of files) {
            if (!file.endsWith('.md')) continue
            const name = file.slice(0, -3)
            if ((name === slug || name.startsWith(`${slug}--`)) && !owned.has(name)) agentNames.push(name)
          }
        } catch { /* no agents dir yet */ }
        const skillSlugs: string[] = []
        for (const skillSlug of detail.bundledSkills) {
          try {
            const stat = await fs.lstat(path.join(configRootDir(), 'skills', skillSlug))
            if (stat.isDirectory() && !installedInfo?.skills.some(skill => skill.slug === skillSlug)) {
              skillSlugs.push(skillSlug)
            }
          } catch { /* absent */ }
        }
        return Response.json({
          expert,
          detail: { prompts: detail.prompts, bundledSkills: detail.bundledSkills },
          installedInfo,
          conflicts: { agentNames, skillSlugs },
        })
      }
    }

    if (sub === 'experts' && segments[3] && segments[4] && !segments[5] && method === 'POST') {
      let slug: string
      try {
        slug = decodeURIComponent(segments[3])
      } catch {
        return Response.json({ error: 'INVALID_SLUG', message: 'Invalid slug encoding' }, { status: 400 })
      }
      if (!isValidExpertSlug(slug)) {
        return Response.json({ error: 'INVALID_SLUG', message: `Invalid expert slug: ${slug}` }, { status: 400 })
      }
      const action = segments[4]
      if (action === 'install') {
        let overwrite = false
        const rawText = await req.text()
        if (rawText.trim()) {
          let body: unknown
          try {
            body = JSON.parse(rawText)
          } catch {
            return Response.json({ error: 'INVALID_REQUEST', message: 'Invalid JSON body' }, { status: 400 })
          }
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return Response.json({ error: 'INVALID_REQUEST', message: 'Body must be an object' }, { status: 400 })
          }
          overwrite = (body as { overwrite?: unknown }).overwrite === true
        }
        let meta: { version?: string; kind?: 'single' | 'team'; name?: string; description?: string } = {}
        try {
          const catalog = await fetchCatalogData(client)
          const item = catalog.items.find(entry => entry.slug === slug)
          if (!item) {
            return Response.json({ error: 'EXPERT_NOT_FOUND', message: `Expert not found: ${slug}` }, { status: 404 })
          }
          meta = { version: item.version, kind: item.kind, name: item.name, description: item.description }
        } catch (error) {
          if (error instanceof ExpertMarketError && error.code === 'EXPERT_MARKET_AUTH_REQUIRED') throw error
        }
        const result = await installExpert({ slug, client, overwrite, meta })
        return Response.json(result)
      }
      if (action === 'uninstall') {
        const result = await uninstallExpert(slug)
        return Response.json(result)
      }
    }

    return Response.json({ error: 'INVALID_REQUEST', message: 'Not found' }, { status: 404 })
  } catch (error) {
    const { status, body } = errorPayload(error)
    return Response.json(body, { status })
  }
}
