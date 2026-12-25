import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExpertMarket } from './ExpertMarket'
import { useExpertMarketStore } from '@/stores/expertMarketStore'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { expertMarketApi } from '@/api/expertMarket'
import type { ExpertCatalogResponse } from '@/api/expertMarket'

vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => key }))
vi.mock('@/api/client', () => ({ apiGetBlob: vi.fn().mockRejectedValue(new Error('no image')) }))
vi.mock('@/api/expertMarket', () => ({
  expertMarketApi: {
    getCatalog: vi.fn(),
    getDetail: vi.fn(),
    install: vi.fn(),
    uninstall: vi.fn(),
  },
}))

const mockedApi = vi.mocked(expertMarketApi)

const catalog: ExpertCatalogResponse = {
  items: [
    {
      slug: 'alpha-expert', name: '阿尔法专家', nameEn: 'Alpha Expert', description: '写代码高手', descriptionEn: 'Coding master',
      version: '1.0', kind: 'single', iconUrl: null, categoryIds: [1], categoryId: 1,
      tags: ['编程', 'TS', '重构'], tagsEn: ['code', 'TS', 'refactor'], downloads: 10,
      openingPrompts: ['帮我写代码'], openingPromptsEn: ['Write code for me'],
      installable: true, installed: false, installedVersion: null,
    },
    {
      slug: 'beta-team', name: '贝塔团队', nameEn: 'Beta Team', description: '专家团队', descriptionEn: 'Expert team',
      version: '2.0', kind: 'team', iconUrl: 'https://api.echoflowai.cc/api/desktop-content/assets/1/content', categoryIds: [2], categoryId: 2,
      tags: ['协作'], tagsEn: ['team'], downloads: 20,
      openingPrompts: ['做项目'], openingPromptsEn: ['Build project'],
      installable: true, installed: true, installedVersion: '2.0',
    },
  ],
  categories: [
    { id: 2, slug: 'ops', nameZh: '运维', nameEn: 'Ops', sortOrder: 2 },
    { id: 1, slug: 'dev', nameZh: '研发', nameEn: 'Dev', sortOrder: 1 },
  ],
  showcases: [
    { id: 1, slug: 'scene-1', title: '场景一', titleEn: 'Scene One', subtitle: '场景副标题', subtitleEn: 'Subtitle', coverUrl: null, expertSlugs: ['alpha-expert', 'beta-team'], sortOrder: 1 },
  ],
  stale: false,
  fetchedAt: null,
}

describe('ExpertMarket', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useExpertMarketStore.setState({
      items: [], categories: [], showcases: [], loading: false, error: null, errorCode: null, errorStatus: null,
      search: '', categoryId: null, kind: 'all', installing: new Set(), details: {}, detailLoading: new Set(),
    })
    useUIStore.setState({ pendingExpertLaunch: null })
    useSettingsStore.setState({ locale: 'zh' })
    mockedApi.getCatalog.mockResolvedValue(catalog)
    mockedApi.getDetail.mockImplementation(async (slug: string) => {
      const item = catalog.items.find(i => i.slug === slug)!
      return { expert: item, detail: { prompts: ['提示词一'], bundledSkills: [] }, installedInfo: null, conflicts: { agentNames: [], skillSlugs: [] } }
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('renders cards sorted-filtered by search, kind and category, and shows showcases', async () => {
    render(<ExpertMarket />)
    await screen.findAllByText('阿尔法专家')
    expect(screen.getAllByText('贝塔团队').length).toBeGreaterThan(0)
    expect(screen.getByText('场景一')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('expertMarket.searchLabel'), { target: { value: '阿尔法' } })
    expect(screen.getAllByText('阿尔法专家').length).toBeGreaterThan(0)
    expect(screen.queryByRole('heading', { name: '贝塔团队' })).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('expertMarket.searchLabel'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('radio', { name: 'expertMarket.kindTeam' }))
    expect(screen.getAllByText('贝塔团队').length).toBeGreaterThan(0)
    expect(screen.queryByRole('heading', { name: '阿尔法专家' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'expertMarket.kindAll' }))

    fireEvent.click(screen.getByRole('button', { name: '研发' }))
    expect(screen.getAllByText('阿尔法专家').length).toBeGreaterThan(0)
    expect(screen.queryByRole('heading', { name: '贝塔团队' })).not.toBeInTheDocument()
    const selected = screen.getByRole('button', { name: '研发', pressed: true })
    await act(async () => { fireEvent.click(selected) })
    expect(selected).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'expertMarket.categoryAll', pressed: true })).toBeEnabled()
    expect(screen.getByRole('heading', { name: '贝塔团队' })).toBeVisible()
  })

  it('opens expert detail from showcase expert chip', async () => {
    render(<ExpertMarket />)
    await screen.findByText('场景一')
    fireEvent.click(screen.getByRole('button', { name: '阿尔法专家' }))
    expect(screen.getByRole('status')).toHaveTextContent('expertMarket.loadingDetail')
    await waitFor(() => expect(mockedApi.getDetail).toHaveBeenCalledWith('alpha-expert'))
    const prompt = await screen.findByRole('button', { name: '提示词一', pressed: false })
    expect(screen.queryByText('expertMarket.loadingDetail')).toBeNull()
    fireEvent.click(prompt)
    expect(prompt).toHaveAttribute('aria-pressed', 'true')
  })

  it('handles 401 auth error from catalog', async () => {
    mockedApi.getCatalog.mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { status: 401, body: { error: 'EXPERT_MARKET_AUTH_REQUIRED' } }))
    render(<ExpertMarket />)
    await screen.findByText('expertMarket.authRequired')
  })

  it('installs from card and handles AGENT_NAME_CONFLICT 409 in detail modal', async () => {
    render(<ExpertMarket />)
    await screen.findAllByText('阿尔法专家')
    mockedApi.install.mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409, body: { error: 'AGENT_NAME_CONFLICT', agentNames: ['alpha-expert'] } }))

    const installButtons = screen.getAllByRole('button', { name: 'expertMarket.install' })
    fireEvent.click(installButtons[0]!)
    await screen.findAllByRole('alert')
    expect(useExpertMarketStore.getState().installing.has('alpha-expert')).toBe(false)

    // Now detail modal conflict listing
    fireEvent.click(screen.getAllByRole('button', { name: 'expertMarket.details' })[0]!)
    await screen.findByText('提示词一')
    mockedApi.install.mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409, body: { error: 'AGENT_NAME_CONFLICT', agentNames: ['alpha-expert'] } }))
    fireEvent.click(screen.getAllByRole('button', { name: 'expertMarket.install' }).pop()!)
    await screen.findByText('alpha-expert')
  })

  it('writes pendingExpertLaunch and requests new draft when Use expert clicked', async () => {
    render(<ExpertMarket />)
    await screen.findAllByText('贝塔团队')
    fireEvent.click(screen.getAllByRole('button', { name: 'expertMarket.useExpert' })[0]!)
    const state = useUIStore.getState()
    expect(state.pendingExpertLaunch?.agentType).toBe('beta-team')
    expect(state.pendingExpertLaunch?.prompt).toBeTruthy()
    expect(state.newSessionDraft).not.toBeNull()
  })
})
