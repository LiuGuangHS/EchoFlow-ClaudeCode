import { create } from 'zustand'
import {
  expertMarketApi,
  type ExpertCatalogItem,
  type ExpertCategory,
  type ExpertDetailResponse,
  type ExpertShowcase,
} from '@/api/expertMarket'

export type ExpertKindFilter = 'all' | 'single' | 'team'

type ExpertMarketState = {
  items: ExpertCatalogItem[]
  categories: ExpertCategory[]
  showcases: ExpertShowcase[]
  loading: boolean
  error: string | null
  errorCode: string | null
  errorStatus: number | null
  search: string
  categoryId: number | null
  kind: ExpertKindFilter
  installing: Set<string>
  details: Record<string, ExpertDetailResponse>
  detailLoading: Set<string>

  fetchCatalog: (refresh?: boolean) => Promise<void>
  setSearch: (search: string) => void
  setCategoryId: (categoryId: number | null) => void
  setKind: (kind: ExpertKindFilter) => void
  fetchDetail: (slug: string) => Promise<ExpertDetailResponse | null>
  installExpert: (slug: string, overwrite?: boolean) => Promise<void>
  uninstallExpert: (slug: string) => Promise<void>
}

function extractErrorInfo(error: unknown): { message: string; code: string | null; status: number | null } {
  if (error && typeof error === 'object') {
    const candidate = error as { message?: unknown; status?: unknown; body?: unknown }
    const body = candidate.body as { error?: unknown; agentNames?: unknown } | undefined
    return {
      message: typeof candidate.message === 'string' ? candidate.message : String(error),
      code: typeof body?.error === 'string' ? body.error : null,
      status: typeof candidate.status === 'number' ? candidate.status : null,
    }
  }
  return { message: String(error), code: null, status: null }
}

export const useExpertMarketStore = create<ExpertMarketState>((set, get) => ({
  items: [],
  categories: [],
  showcases: [],
  loading: false,
  error: null,
  errorCode: null,
  errorStatus: null,
  search: '',
  categoryId: null,
  kind: 'all',
  installing: new Set<string>(),
  details: {},
  detailLoading: new Set<string>(),

  fetchCatalog: async (refresh = false) => {
    if (get().loading) return
    set({ loading: true, error: null, errorCode: null, errorStatus: null })
    try {
      const result = await expertMarketApi.getCatalog(refresh)
      set({
        items: result.items ?? [],
        categories: result.categories ?? [],
        showcases: result.showcases ?? [],
        loading: false,
      })
    } catch (error) {
      const info = extractErrorInfo(error)
      set({ loading: false, error: info.message, errorCode: info.code, errorStatus: info.status })
    }
  },

  setSearch: (search) => set({ search }),
  setCategoryId: (categoryId) => set({ categoryId }),
  setKind: (kind) => set({ kind }),

  fetchDetail: async (slug) => {
    if (get().detailLoading.has(slug)) return get().details[slug] ?? null
    set(state => ({ detailLoading: new Set(state.detailLoading).add(slug) }))
    try {
      const detail = await expertMarketApi.getDetail(slug)
      set(state => {
        const nextLoading = new Set(state.detailLoading)
        nextLoading.delete(slug)
        return { details: { ...state.details, [slug]: detail }, detailLoading: nextLoading }
      })
      return detail
    } catch {
      set(state => {
        const nextLoading = new Set(state.detailLoading)
        nextLoading.delete(slug)
        return { detailLoading: nextLoading }
      })
      return null
    }
  },

  installExpert: async (slug, overwrite = false) => {
    set(state => ({ installing: new Set(state.installing).add(slug) }))
    try {
      const result = await expertMarketApi.install(slug, overwrite)
      set(state => ({
        items: state.items.map(item => item.slug === slug ? { ...item, installed: true, installedVersion: result.version } : item),
        details: state.details[slug]
          ? { ...state.details, [slug]: { ...state.details[slug], expert: { ...state.details[slug].expert, installed: true, installedVersion: result.version }, installedInfo: { version: result.version } } }
          : state.details,
      }))
    } finally {
      set(state => {
        const next = new Set(state.installing)
        next.delete(slug)
        return { installing: next }
      })
    }
  },

  uninstallExpert: async (slug) => {
    set(state => ({ installing: new Set(state.installing).add(slug) }))
    try {
      await expertMarketApi.uninstall(slug)
      set(state => ({
        items: state.items.map(item => item.slug === slug ? { ...item, installed: false, installedVersion: null } : item),
        details: state.details[slug]
          ? { ...state.details, [slug]: { ...state.details[slug], expert: { ...state.details[slug].expert, installed: false, installedVersion: null }, installedInfo: null } }
          : state.details,
      }))
    } finally {
      set(state => {
        const next = new Set(state.installing)
        next.delete(slug)
        return { installing: next }
      })
    }
  },
}))

export function selectFilteredExperts(state: Pick<ExpertMarketState, 'items' | 'search' | 'categoryId' | 'kind'>, isZh: boolean): ExpertCatalogItem[] {
  const query = state.search.trim().toLowerCase()
  return state.items.filter((item) => {
    if (state.kind !== 'all' && item.kind !== state.kind) return false
    if (state.categoryId !== null && !(item.categoryIds ?? [item.categoryId]).includes(state.categoryId)) return false
    if (!query) return true
    const tags = isZh ? item.tags : item.tagsEn
    return [item.slug, item.name, item.nameEn, item.description, item.descriptionEn, ...tags]
      .join(' ')
      .toLowerCase()
      .includes(query)
  })
}
