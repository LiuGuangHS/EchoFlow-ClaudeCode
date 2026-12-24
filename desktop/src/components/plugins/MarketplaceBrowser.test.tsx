import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { MarketplaceBrowser } from './MarketplaceBrowser'
import { useSessionStore } from '../../stores/sessionStore'

const active = vi.hoisted(() => ({ context: undefined as string | undefined }))
const initial = useSessionStore.getState()
afterEach(() => {
  cleanup()
  useSessionStore.setState(initial)
  active.context = undefined
  vi.clearAllMocks()
})
const actions = vi.hoisted(() => ({
  fetchMarketplaceCatalog: vi.fn(),
  discoverMarketplace: vi.fn(),
  fetchMarketplacePluginDetail: vi.fn(),
  clearMarketplaceSelection: vi.fn(),
}))
vi.mock('../../i18n', () => ({ useTranslation: () => (key: string) => key }))
vi.mock('../../stores/pluginStore', () => ({
  usePluginStore: () => ({
    marketplaceContext: active.context,
    marketplacePresets: [{ id: 'preset', label: 'Preset', description: 'Preset description' }],
    registeredMarketplaces: [{ name: 'registered' }],
    discoveredMarketplace: { name: 'registered', plugins: [{ id: 'plugin@registered', name: 'plugin', description: 'Plugin description' }] },
    selectedMarketplacePlugin: { name: 'plugin', description: 'Plugin detail' },
    isMarketplaceLoading: false,
    marketplaceError: null,
    ...actions,
  }),
}))

it('uses the active work directory for first discovery and hides the old detail on a project switch', () => {
  active.context = '/project/a'
  useSessionStore.setState({
    sessions: [
      { id: 'one', workDir: '/project/a' }, { id: 'two', workDir: '/project/b' },
    ] as typeof initial.sessions,
    activeSessionId: 'one',
  })
  render(<MarketplaceBrowser />)
  expect(actions.fetchMarketplaceCatalog).toHaveBeenCalledWith('/project/a')
  fireEvent.click(screen.getByRole('button', { name: 'registered' }))
  expect(actions.discoverMarketplace).toHaveBeenCalledWith('registered', '/project/a')
  fireEvent.click(screen.getByRole('button', { name: /plugin.*Plugin description/ }))
  expect(actions.fetchMarketplacePluginDetail).toHaveBeenCalledWith('registered', 'plugin', '/project/a')
  act(() => { useSessionStore.setState({ activeSessionId: 'two' }) })
  expect(screen.queryByText('Plugin detail')).not.toBeInTheDocument()
  expect(actions.fetchMarketplaceCatalog).toHaveBeenLastCalledWith('/project/b')
})

it('保留只读预设、注册源浏览及插件详情操作', () => {
  render(<MarketplaceBrowser />)
  expect(actions.fetchMarketplaceCatalog).toHaveBeenCalledOnce()
  expect(screen.getByText('Preset description')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'registered' }))
  expect(actions.discoverMarketplace).toHaveBeenCalledWith('registered')
  fireEvent.click(screen.getByRole('button', { name: /plugin.*Plugin description/ }))
  expect(actions.fetchMarketplacePluginDetail).toHaveBeenCalledWith('registered', 'plugin')
  expect(screen.getByText('Plugin detail')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.back' }))
  expect(actions.clearMarketplaceSelection).toHaveBeenCalledTimes(2)
})
