import { api } from './client'

export type ExpertCatalogItem = {
  slug: string
  name: string
  nameEn: string
  description: string
  descriptionEn: string
  version: string
  kind: 'single' | 'team'
  iconUrl: string | null
  categoryIds: number[]
  categoryId: number | null
  tags: string[]
  tagsEn: string[]
  downloads: number
  openingPrompts: string[]
  openingPromptsEn: string[]
  installable: boolean
  installed: boolean
  installedVersion: string | null
}

export type ExpertCategory = {
  id: number
  slug: string
  nameZh: string
  nameEn: string
  sortOrder: number
}

export type ExpertShowcase = {
  id: string | number
  slug: string
  title: string
  titleEn: string
  subtitle: string
  subtitleEn: string
  coverUrl: string | null
  expertSlugs: string[]
  sortOrder: number
}

export type ExpertCatalogResponse = {
  items: ExpertCatalogItem[]
  categories: ExpertCategory[]
  showcases: ExpertShowcase[]
  stale: boolean
  fetchedAt: string | null
}

export type ExpertDetailResponse = {
  expert: ExpertCatalogItem
  detail: { prompts: string[]; bundledSkills: string[] }
  installedInfo: { version?: string } | null
  conflicts: { agentNames: string[]; skillSlugs: string[] }
}

export type ExpertInstallResponse = {
  ok: true
  slug: string
  version: string
  agentName: string
  memberAgentNames: string[]
  skills: { installed: string[]; total: number; failed: Array<{ slug: string; reason: string }> }
  prompts: string[]
  warnings: string[]
  reused: boolean
}

export type ExpertUninstallResponse = {
  ok: true
  removedAgents: string[]
  removedSkills: string[]
}

export const expertMarketApi = {
  getCatalog: (refresh = false) => api.get<ExpertCatalogResponse>(
    `/api/expert-market/catalog${refresh ? '?refresh=1' : ''}`,
    { timeout: 30_000 },
  ),
  getDetail: (slug: string) => api.get<ExpertDetailResponse>(
    `/api/expert-market/experts/${encodeURIComponent(slug)}`,
    { timeout: 30_000 },
  ),
  install: (slug: string, overwrite = false) => api.post<ExpertInstallResponse>(
    `/api/expert-market/experts/${encodeURIComponent(slug)}/install`,
    { overwrite },
    { timeout: 120_000 },
  ),
  uninstall: (slug: string) => api.post<ExpertUninstallResponse>(
    `/api/expert-market/experts/${encodeURIComponent(slug)}/uninstall`,
    {},
    { timeout: 120_000 },
  ),
}
