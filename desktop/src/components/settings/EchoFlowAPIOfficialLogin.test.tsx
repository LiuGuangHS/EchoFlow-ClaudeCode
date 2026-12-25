import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useProviderStore } from '../../stores/providerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { translate } from '../../i18n'
import type { EchoFlowAccount } from '../../api/echoflow'
import { ApiError } from '../../api/client'
import { setBaseUrl } from '../../api/client'

// The component routes every label through t(). Deriving the expected strings from
// translate() (and pinning a non-default locale) is what keeps these assertions
// load-bearing: hardcoding the label again would render the wrong locale and fail.
const L = (key: Parameters<typeof translate>[1]) => translate('en', key)
const userIdSummary = (id: string) => new RegExp(translate('en', 'echoflowApiOfficialLogin.userIdSummary', { id }))
const endpointTab = (endpoint: 'main' | 'dedicated') =>
  L(endpoint === 'main' ? 'echoflowApiOfficialLogin.endpointMain' : 'echoflowApiOfficialLogin.endpointDedicated')
const bindLabel = (endpoint: 'main' | 'dedicated') =>
  translate('en', 'echoflowApiOfficialLogin.bindAccount', { endpoint: endpointTab(endpoint) })

function line(endpoint: 'main' | 'dedicated') {
  return within(screen.getByRole('region', { name: L(endpoint === 'main' ? 'echoflowsihub.sihubName' : 'echoflowsihub.expressName') }))
}
function more(endpoint: 'main' | 'dedicated') {
  const name = L(endpoint === 'main' ? 'echoflowsihub.sihubName' : 'echoflowsihub.expressName')
  const button = line(endpoint).getByRole('button', { name: translate('en', 'echoflowsihub.more', { name }) })
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button)
}
function mainAction(key: 'signIn' | 'unbind' | 'updateToken' | 'manualBind') {
  if (key === 'signIn') {
    const switchName = L('echoflowsihub.switchAccount')
    const signInName = L('echoflowApiOfficialLogin.signIn')
    const current = line('main').queryAllByRole('button', { name: switchName })[0]
      ?? line('main').queryAllByRole('button', { name: signInName })[0]
    if (current) return current
    more('main')
    return line('main').getAllByRole('button', { name: switchName })[0]!
  }
  const name = L(`echoflowApiOfficialLogin.${key}`)
  if (!line('main').queryByRole('button', { name })) more('main')
  return line('main').getByRole('button', { name })
}
function manage() {
  const button = line('main').getByRole('button', { name: L('echoflowsihub.tokens') })
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button)
}
function create() {
  manage()
  const name = L('echoflowApiOfficialLogin.createToken')
  fireEvent.click(line('main').getByRole('button', { name }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }))
}

vi.mock('../../api/echoflow')
const hostMocks = vi.hoisted(() => ({
  openLogin: vi.fn(),
  checkLogin: vi.fn(),
  onEchoFlowSiHubSyncFailed: vi.fn(),
  setLoginBounds: vi.fn(),
  cancelLogin: vi.fn(),
  signOut: vi.fn(),
  whenAccountRestored: vi.fn(),
  open: vi.fn(),
  isDesktop: true,
  echoFlowAccount: true,
}))
vi.mock('@/lib/desktopHost', () => ({
  getDesktopHost: () => ({
    isDesktop: hostMocks.isDesktop,
    capabilities: { echoFlowAccount: hostMocks.echoFlowAccount },
    echoFlow: hostMocks,
    shell: { open: hostMocks.open },
  }),
}))
let EchoFlowAPIOfficialLogin: typeof import('./EchoFlowAPIOfficialLogin').EchoFlowAPIOfficialLogin
let echoflowApi: typeof import('../../api/echoflow').echoflowApi

const mainAccount = {
  userId: 'main-user',
  username: 'Main User',
  balance: 12.5,
  endpoint: 'main' as const,
  tokens: [{ id: 'shared-token-id', name: 'Main key', keyPreview: 'sk-main…1234' }],
}

const dedicatedAccount = {
  userId: 'dedicated-user',
  username: 'Dedicated refreshed',
  balance: 18.5,
  endpoint: 'dedicated' as const,
  tokens: [{ id: 'shared-token-id', name: 'Dedicated key', keyPreview: 'sk-dedicated…5678' }],
}

function mockAccounts(main: EchoFlowAccount | null = mainAccount, dedicated: EchoFlowAccount | null = dedicatedAccount) {
  vi.mocked(echoflowApi.getAccounts).mockResolvedValue({
    account: main,
    accounts: { main, dedicated },
  })
}

describe('EchoFlowAPIOfficialLogin', () => {
  beforeAll(async () => {
    ;({ EchoFlowAPIOfficialLogin } = await import('./EchoFlowAPIOfficialLogin'))
    ;({ echoflowApi } = await import('../../api/echoflow'))
    echoflowApi.getAccounts = vi.fn()
    echoflowApi.bindAccount = vi.fn()
    echoflowApi.refreshAccount = vi.fn()
    echoflowApi.disconnectAccount = vi.fn()
    echoflowApi.getTokenKey = vi.fn()
    echoflowApi.createToken = vi.fn()
    echoflowApi.startDesktopAuth = vi.fn()
    echoflowApi.desktopAuthStatus = vi.fn()
    echoflowApi.cancelDesktopAuth = vi.fn()
    echoflowApi.echoflowsihubBrowserStart = vi.fn()
    echoflowApi.echoflowsihubBrowserCallback = vi.fn()
    echoflowApi.echoflowsihubBrowserCancel = vi.fn()
  })
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    useProviderStore.setState({ providers: [], activeId: null })
    vi.mocked(echoflowApi.personalKeys).mockResolvedValue({ keys: [] })
    vi.mocked(echoflowApi.freeTier).mockReset().mockResolvedValue({ status: {
      signedIn: false, ready: false, enabled: false, freeModels: [], chatFreeModels: [],
    } })
    vi.mocked(echoflowApi.createFreeProvider).mockReset()
    vi.mocked(echoflowApi.getAccounts).mockReset()
    vi.mocked(echoflowApi.echoflowsihubStatus).mockReset().mockResolvedValue({ loggedIn: false })
    vi.mocked(echoflowApi.echoflowsihubLogout).mockReset().mockResolvedValue({ revoked: true })
    vi.mocked(echoflowApi.bindAccount).mockReset()
    vi.mocked(echoflowApi.refreshAccount).mockReset()
    vi.mocked(echoflowApi.disconnectAccount).mockReset()
    vi.mocked(echoflowApi.getTokenKey).mockReset()
    vi.mocked(echoflowApi.createToken).mockReset()
    vi.mocked(echoflowApi.startDesktopAuth).mockReset()
    vi.mocked(echoflowApi.desktopAuthStatus).mockReset()
    vi.mocked(echoflowApi.cancelDesktopAuth).mockReset().mockResolvedValue({ status: 'cancelled' })
    vi.mocked(echoflowApi.echoflowsihubBrowserStart).mockReset()
    vi.mocked(echoflowApi.echoflowsihubBrowserCallback).mockReset()
    vi.mocked(echoflowApi.echoflowsihubBrowserCancel).mockReset().mockResolvedValue({ ok: true })
    setBaseUrl('http://127.0.0.1:3456')
    hostMocks.open.mockReset()
    hostMocks.open.mockResolvedValue(undefined)
    hostMocks.isDesktop = true
    vi.mocked(echoflowApi.getTokenKey).mockResolvedValue({ token: { id: 'shared-token-id', name: 'Main key', key: 'sk-main-secret' } })
    hostMocks.openLogin.mockReset()
    hostMocks.checkLogin.mockReset().mockResolvedValue(undefined)
    hostMocks.onEchoFlowSiHubSyncFailed.mockReset().mockResolvedValue(vi.fn())
    vi.mocked(echoflowApi.echoflowsihubSync).mockReset().mockResolvedValue({ models: [] })
    hostMocks.setLoginBounds.mockReset().mockResolvedValue(undefined)
    hostMocks.cancelLogin.mockReset().mockResolvedValue(undefined)
    hostMocks.signOut.mockReset()
    hostMocks.whenAccountRestored.mockReset()
    hostMocks.whenAccountRestored.mockResolvedValue(false)
    hostMocks.echoFlowAccount = true
    mockAccounts()
  })

  afterEach(() => {
    cleanup()
    useProviderStore.setState({ providers: [], activeId: null })
    vi.restoreAllMocks()
  })

  it.each([
    ['not_configured', 'echoflowsihub.notConfigured'],
    ['handoff_not_configured', 'echoflowsihub.handoffNotConfigured'],
    ['invalid_redirect_uri', 'echoflowsihub.invalidRedirect'],
  ] as const)('shows actionable OAuth configuration feedback on %s', async (result, key) => {
    hostMocks.openLogin.mockResolvedValueOnce(result)
    const reload = vi.spyOn(useProviderStore.getState(), 'fetchProviders').mockResolvedValue(undefined)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    const button = screen.getByRole('button', { name: L('echoflowsihub.signIn') })
    fireEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent(L(key))
    expect(screen.getByRole('button', { name: L('echoflowsihub.signIn') })).toHaveFocus()
    expect(reload).not.toHaveBeenCalled()
  })

  it('authorizes echoflowsihub in the system browser and reloads the generated provider without managing site keys', async () => {
    const reload = vi.spyOn(useProviderStore.getState(), 'fetchProviders').mockResolvedValue(undefined)
    hostMocks.openLogin.mockImplementation(async () => {
      vi.mocked(echoflowApi.echoflowsihubStatus).mockResolvedValue({ loggedIn: true, subject: 'u_7', name: 'OAuth user', expiresAt: 99999 })
      return 'authenticated'
    })
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: L('echoflowsihub.signIn') }))
    expect(await screen.findByText('OAuth user')).toBeVisible()
    expect(hostMocks.openLogin).toHaveBeenCalledExactlyOnceWith('echoflowsihub', expect.any(String), null)
    expect(reload).toHaveBeenCalledOnce()
    expect(echoflowApi.refreshAccount).not.toHaveBeenCalled()
    expect(echoflowApi.createToken).not.toHaveBeenCalled()
    more('dedicated')
    fireEvent.click(screen.getByRole('button', { name: L('echoflowsihub.logout') }))
    await waitFor(() => expect(screen.queryByText('OAuth user')).not.toBeInTheDocument())
    expect(echoflowApi.echoflowsihubLogout).toHaveBeenCalledOnce()
    expect(hostMocks.signOut).not.toHaveBeenCalled()
    expect(screen.getByText(userIdSummary(dedicatedAccount.userId))).toBeVisible()
  })

  it('retries only the failed model sync for the current browser authorization attempt', async () => {
    hostMocks.openLogin.mockReturnValue(new Promise(() => {}))
    const unsubscribe = vi.fn()
    hostMocks.onEchoFlowSiHubSyncFailed.mockResolvedValue(unsubscribe)
    const view = render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: L('echoflowsihub.signIn') }))
    const id = hostMocks.openLogin.mock.calls[0]![1]
    const notify = hostMocks.onEchoFlowSiHubSyncFailed.mock.calls[0]![0]
    act(() => notify('earlier'))
    expect(screen.getByText(L('echoflowsihub.waiting'))).toBeVisible()
    act(() => notify(id))
    expect(screen.getByText(L('echoflowsihub.syncFailed'))).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: L('common.retry') }))
    expect(hostMocks.checkLogin).toHaveBeenCalledExactlyOnceWith(id)
    expect(hostMocks.openLogin).toHaveBeenCalledOnce()
    view.unmount()
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce())
    expect(hostMocks.cancelLogin).toHaveBeenCalledExactlyOnceWith(id)
  })

  it('persists the current OAuth catalog and guides reselection if the saved model disappears', async () => {
    vi.mocked(echoflowApi.echoflowsihubStatus).mockResolvedValue({
      loggedIn: true, subject: 'user', name: 'OAuth user', bindingId: 'group', expiresAt: 99999,
    })
    const reload = vi.spyOn(useProviderStore.getState(), 'fetchProviders').mockResolvedValue(undefined)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText('OAuth user')
    const refresh = line('dedicated').getByRole('button', { name: L('echoflowApiOfficialLogin.refresh') })
    fireEvent.click(refresh)
    await waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(echoflowApi.echoflowsihubSync).toHaveBeenCalledExactlyOnceWith('user', 'group')
    await waitFor(() => expect(refresh).toBeEnabled())
    vi.mocked(echoflowApi.echoflowsihubSync).mockRejectedValueOnce(new ApiError(409, { error: 'model_unavailable' }))
    fireEvent.click(refresh)
    expect(await screen.findByRole('alert')).toHaveTextContent(L('echoflowsihub.modelUnavailable'))
    expect(reload).toHaveBeenCalledOnce()
    expect(echoflowApi.echoflowsihubStatus).toHaveBeenCalledTimes(3)
    expect(echoflowApi.refreshAccount).not.toHaveBeenCalled()
  })

  it('requires confirmation for disconnecting a legacy binding and preserves OAuth and the main account', async () => {
    hostMocks.signOut.mockResolvedValue(undefined)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary('main-user'))
    more('dedicated')
    const button = line('dedicated').getByRole('button', { name: L('echoflowsihub.legacyDisconnect') })
    fireEvent.click(button)
    expect(screen.getByRole('dialog')).toHaveTextContent(dedicatedAccount.userId)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: L('common.cancel') }))
    expect(hostMocks.signOut).not.toHaveBeenCalled()
    fireEvent.click(button)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: L('echoflowsihub.legacyDisconnect') }))
    await waitFor(() => expect(button).not.toBeInTheDocument())
    expect(hostMocks.signOut).toHaveBeenCalledExactlyOnceWith('dedicated')
    expect(echoflowApi.echoflowsihubLogout).not.toHaveBeenCalled()
    expect(line('main').getByText(userIdSummary('main-user'))).toBeVisible()
  })

  it('keeps account management focused on accounts instead of repeating the active token provider', async () => {
    const activeProvider = {
      id: 'echoflow-dedicated',
      presetId: 'echoflowai',
      name: '专线 · Code',
      apiKey: '',
      keyPreview: 'sk-mc****Dbj8',
      baseUrl: 'https://expapi.echoflowai.cc',
      apiFormat: 'anthropic' as const,
      models: { main: 'code', haiku: 'code', sonnet: 'code', opus: 'code' },
    }
    useProviderStore.setState({ providers: [activeProvider], activeId: activeProvider.id })

    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    expect(await screen.findByText(userIdSummary('main-user'))).toBeInTheDocument()
    expect(screen.getByText(/Main key.*sk-main…1234/)).toBeInTheDocument()
    expect(screen.queryByText('专线 · Code')).not.toBeInTheDocument()
    expect(screen.queryByText('sk-mc****Dbj8')).not.toBeInTheDocument()
    expect(useProviderStore.getState().providers).toContainEqual(activeProvider)
  })

  it.each(['main'] as const)('embeds sign-in for %s and only refreshes that account', async (endpoint) => {
    mockAccounts(null, null)
    let resolveLogin!: (result: 'authenticated') => void
    hostMocks.openLogin.mockReturnValue(new Promise((resolve) => { resolveLogin = resolve }))
    const signedIn = endpoint === 'main' ? mainAccount : dedicatedAccount
    vi.mocked(echoflowApi.refreshAccount).mockResolvedValue({ account: signedIn })
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    more(endpoint)
    fireEvent.click(mainAction('signIn'))
    expect(screen.getByRole('region', { name: L('echoflowApiOfficialLogin.signIn') })).toBeInTheDocument()
    expect(screen.getByText(endpointTab(endpoint), { selector: 'header p' })).toBeVisible()
    expect(screen.getByRole('button', { name: L('echoflowApiOfficialLogin.cancel') })).toHaveFocus()
    expect(hostMocks.openLogin).toHaveBeenCalledExactlyOnceWith(endpoint, expect.any(String), null)
    expect(echoflowApi.refreshAccount).not.toHaveBeenCalled()

    let resolveAccounts!: (accounts: Awaited<ReturnType<typeof echoflowApi.getAccounts>>) => void
    let rejectRefresh!: (error: Error) => void
    vi.mocked(echoflowApi.getAccounts).mockReturnValueOnce(new Promise(resolve => { resolveAccounts = resolve }))
    vi.mocked(echoflowApi.refreshAccount).mockReturnValueOnce(new Promise((_, reject) => { rejectRefresh = reject }))
    await act(async () => { resolveLogin('authenticated') })
    expect(screen.queryByRole('region', { name: L('echoflowApiOfficialLogin.signIn') })).not.toBeInTheDocument()
    expect(mainAction('signIn')).toHaveFocus()
    expect(echoflowApi.refreshAccount).not.toHaveBeenCalled()

    const accounts = endpoint === 'main' ? { main: signedIn, dedicated: null } : { main: null, dedicated: signedIn }
    mockAccounts(accounts.main, accounts.dedicated)
    await act(async () => { resolveAccounts({ account: accounts.main, accounts }) })
    expect(screen.getByText(userIdSummary(signedIn.userId))).toBeVisible()
    expect(mainAction('signIn')).toHaveFocus()
    expect(echoflowApi.refreshAccount).toHaveBeenCalledExactlyOnceWith(endpoint)
    expect(hostMocks.cancelLogin).not.toHaveBeenCalled()

    await act(async () => { rejectRefresh(new Error('offline')) })
    expect(screen.getByRole('alert')).toHaveTextContent(L('echoflowApiOfficialLogin.refreshFailed'))
    expect(screen.getByText(userIdSummary(signedIn.userId))).toBeVisible()
  })

  it('reports local account-read and remote refresh failures separately after confirmed sign-in', async () => {
    mockAccounts(null, null)
    hostMocks.openLogin.mockResolvedValue('authenticated')
    vi.mocked(echoflowApi.refreshAccount).mockRejectedValue(new Error('remote offline'))
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await act(async () => {})
    vi.mocked(echoflowApi.getAccounts).mockRejectedValue(new Error('local unavailable'))
    fireEvent.click(mainAction('signIn'))
    await waitFor(() => expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toEqual([
      L('echoflowApiOfficialLogin.loadFailed'),
      L('echoflowApiOfficialLogin.refreshFailed'),
    ]))
  })

  it('does not apply a superseded login refresh after disconnecting the same line', async () => {
    mockAccounts(mainAccount, dedicatedAccount)
    hostMocks.openLogin.mockResolvedValue('authenticated')
    hostMocks.signOut.mockResolvedValue(undefined)
    let resolveRefresh!: (result: { account: EchoFlowAccount }) => void
    vi.mocked(echoflowApi.refreshAccount).mockReturnValue(new Promise(resolve => { resolveRefresh = resolve }))
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary(mainAccount.userId))
    fireEvent.click(mainAction('signIn'))
    await waitFor(() => expect(echoflowApi.refreshAccount).toHaveBeenCalledExactlyOnceWith('main'))
    fireEvent.click(mainAction('unbind'))
    await waitFor(() => expect(screen.queryByText(userIdSummary(mainAccount.userId))).not.toBeInTheDocument())
    await act(async () => { resolveRefresh({ account: mainAccount }) })
    expect(screen.queryByText(userIdSummary(mainAccount.userId))).not.toBeInTheDocument()
    more('dedicated')
    expect(screen.getByText(userIdSummary(dedicatedAccount.userId))).toBeVisible()
  })

  it('checks an unknown outcome locally, without resubmitting or borrowing the other line’s account', async () => {
    mockAccounts(null, dedicatedAccount)
    hostMocks.openLogin.mockResolvedValue('unknown')
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await act(async () => {})
    fireEvent.click(mainAction('signIn'))
    const status = await screen.findByText(L('echoflowApiOfficialLogin.signInUnknown'))
    expect(status).toHaveRole('status')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: L('echoflowApiOfficialLogin.signIn') })).not.toBeInTheDocument()

    more('dedicated')
    expect(screen.getByText(userIdSummary(dedicatedAccount.userId))).toBeVisible()
    expect(line('dedicated').queryByRole('status')).not.toBeInTheDocument()
    mockAccounts(mainAccount, null)
    more('main')
    expect(await screen.findByText(userIdSummary(mainAccount.userId))).toBeVisible()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(hostMocks.openLogin).toHaveBeenCalledTimes(1)
    expect(echoflowApi.refreshAccount).not.toHaveBeenCalled()
    expect(echoflowApi.bindAccount).not.toHaveBeenCalled()
    more('dedicated')
    expect(screen.getByText(userIdSummary(dedicatedAccount.userId))).toBeVisible()
  })

  it('keeps checking an unknown result when the initial account read has not settled', async () => {
    mockAccounts(mainAccount, null)
    vi.mocked(echoflowApi.getAccounts).mockReturnValueOnce(new Promise(() => {}))
    hostMocks.openLogin.mockResolvedValue('unknown')
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    fireEvent.click(mainAction('signIn'))
    expect(await screen.findByText(userIdSummary(mainAccount.userId))).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent(L('echoflowApiOfficialLogin.signInUnknown'))
    mockAccounts({ ...mainAccount, userId: 'late-web-user' }, null)
    expect(await screen.findByText(userIdSummary('late-web-user'))).toBeVisible()
  })

  it.each(['pending', 'settled'] as const)('reconciles an earlier %s binding when an immediate retry is cancelled', async (phase) => {
    mockAccounts(null, null)
    let resolveLogin!: (result: 'authenticated' | 'unknown') => void
    const opening = new Promise<'authenticated' | 'unknown'>(resolve => { resolveLogin = resolve })
    hostMocks.openLogin.mockReturnValueOnce(opening).mockImplementationOnce(async () => {
      if (phase === 'settled') resolveLogin('unknown')
      return 'cancelled'
    })
    if (phase === 'pending') {
      hostMocks.whenAccountRestored.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
        .mockImplementation(endpoint => endpoint === 'main' ? opening.then(() => true) : Promise.resolve(false))
    }
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    const signIn = () => fireEvent.click(mainAction('signIn'))
    signIn()
    fireEvent.click(screen.getByRole('button', { name: L('echoflowApiOfficialLogin.cancel') }))
    await act(async () => { signIn() })
    expect(hostMocks.openLogin).toHaveBeenCalledTimes(2)

    mockAccounts(mainAccount, null)
    if (phase === 'pending') await act(async () => { resolveLogin('authenticated') })
    expect(await screen.findByText(userIdSummary(mainAccount.userId))).toBeVisible()
    expect(echoflowApi.refreshAccount).not.toHaveBeenCalled()
  })

  it('releases a failed bind while rereading the existing account', async () => {
    mockAccounts(mainAccount, null)
    type AccountSnapshot = Awaited<ReturnType<typeof echoflowApi.getAccounts>>
    let resolveInitial!: (value: AccountSnapshot) => void
    let resolveReread!: (value: AccountSnapshot) => void
    vi.mocked(echoflowApi.getAccounts)
      .mockReturnValueOnce(new Promise(resolve => { resolveInitial = resolve }))
      .mockReturnValueOnce(new Promise(resolve => { resolveReread = resolve }))
    vi.mocked(echoflowApi.bindAccount).mockRejectedValue(new Error('invalid token'))
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    fireEvent.click(mainAction('manualBind'))
    fireEvent.change(screen.getByPlaceholderText(L('echoflowApiOfficialLogin.userId')), { target: { value: 'manual-user' } })
    fireEvent.change(screen.getByPlaceholderText(L('echoflowApiOfficialLogin.managementToken')), { target: { value: 'invalid-token' } })
    fireEvent.click(screen.getByRole('button', { name: bindLabel('main') }))
    expect(await screen.findByRole('alert')).toHaveTextContent(L('echoflowApiOfficialLogin.bindFailed'))
    expect(screen.getByRole('button', { name: bindLabel('main') })).toBeEnabled()
    const snapshot = { account: mainAccount, accounts: { main: mainAccount, dedicated: null } }
    await act(async () => { resolveInitial(snapshot) })
    expect(screen.queryByText(userIdSummary(mainAccount.userId))).not.toBeInTheDocument()
    await act(async () => { resolveReread(snapshot) })
    expect(screen.getByText(userIdSummary(mainAccount.userId))).toBeVisible()
  })

  it('preserves a manually entered user ID during an unknown-result reread', async () => {
    mockAccounts(mainAccount, null)
    hostMocks.openLogin.mockResolvedValue('unknown')
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary(mainAccount.userId))
    fireEvent.click(mainAction('signIn'))
    await screen.findByText(L('echoflowApiOfficialLogin.signInUnknown'))
    fireEvent.click(mainAction('updateToken'))
    const userId = screen.getByPlaceholderText(L('echoflowApiOfficialLogin.userId'))
    fireEvent.change(userId, { target: { value: 'manually-entered' } })
    mockAccounts({ ...mainAccount, userId: 'new-web-user' }, null)

    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
    expect(userId).toHaveValue('manually-entered')
  })

  it('bounds account reads when the outcome remains unknown', async () => {
    mockAccounts(mainAccount, null)
    hostMocks.openLogin.mockResolvedValue('unknown')
    await act(async () => { render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />) })
    more('main')
    vi.useFakeTimers()
    try {
      await act(async () => { fireEvent.click(mainAction('signIn')) })
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      expect(echoflowApi.getAccounts).toHaveBeenCalledTimes(4)
      expect(screen.getByRole('status')).toHaveTextContent(L('echoflowApiOfficialLogin.signInUnknown'))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(hostMocks.openLogin).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends raw CSS bounds, hides under overlapping UI, and reconciles an unknown result after Escape', async () => {
    mockAccounts(null, null)
    let resolveLogin!: (result: 'unknown') => void
    hostMocks.openLogin.mockReturnValue(new Promise((resolve) => { resolveLogin = resolve }))
    let rect = new DOMRect(245.5, 120, 403.25, 270)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'echoflow-login-placeholder' ? rect : new DOMRect()
    })
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    const signIn = mainAction('signIn')
    fireEvent.click(signIn)
    const [, id] = hostMocks.openLogin.mock.calls[0]!
    expect(hostMocks.openLogin).toHaveBeenCalledWith('main', id, { x: 245.5, y: 120, width: 403.25, height: 270 })
    rect = new DOMRect(230, 120, 360, 270)
    fireEvent.resize(window)
    expect(hostMocks.setLoginBounds).toHaveBeenLastCalledWith(id, { x: 230, y: 120, width: 360, height: 270 })

    const overlay = document.createElement('div')
    overlay.className = 'z-[var(--z-dropdown)]'
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(new DOMRect(570, 128, 70, 32))
    document.body.append(overlay)
    await waitFor(() => expect(hostMocks.setLoginBounds).toHaveBeenLastCalledWith(id, null))
    overlay.remove()
    await waitFor(() => expect(hostMocks.setLoginBounds).toHaveBeenLastCalledWith(id, { x: 230, y: 120, width: 360, height: 270 }))

    fireEvent.keyDown(screen.getByRole('button', { name: L('echoflowApiOfficialLogin.cancel') }), { key: 'Escape' })
    expect(hostMocks.cancelLogin).toHaveBeenCalledExactlyOnceWith(id)
    expect(signIn).toHaveFocus()
    mockAccounts(mainAccount, null)
    await act(async () => { resolveLogin('unknown') })
    expect(screen.getByText(userIdSummary(mainAccount.userId))).toBeVisible()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(echoflowApi.refreshAccount).not.toHaveBeenCalled()
  })

  it.each(['authenticated', 'unknown'] as const)('rereads the account when a %s result settles from a previous mount', async (outcome) => {
    const previous = { ...mainAccount, userId: 'previous-user' }
    mockAccounts(outcome === 'unknown' ? previous : null, null)
    let resolveLogin!: (result: typeof outcome) => void
    const opening = new Promise<typeof outcome>(resolve => { resolveLogin = resolve })
    hostMocks.openLogin.mockReturnValue(opening)
    const first = render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    fireEvent.click(mainAction('signIn'))
    const [, id] = hostMocks.openLogin.mock.calls[0]!
    first.unmount()
    expect(hostMocks.cancelLogin).toHaveBeenCalledExactlyOnceWith(id)

    hostMocks.whenAccountRestored.mockImplementation(endpoint => endpoint === 'main' ? opening.then(() => true) : Promise.resolve(false))
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    if (outcome === 'authenticated') mockAccounts(mainAccount, null)
    await act(async () => { resolveLogin(outcome) })
    if (outcome === 'unknown') {
      expect(screen.getByText(userIdSummary(previous.userId))).toBeVisible()
      mockAccounts(mainAccount, null)
    }
    expect(await screen.findByText(userIdSummary(mainAccount.userId))).toBeVisible()
    expect(hostMocks.openLogin).toHaveBeenCalledTimes(1)
    expect(echoflowApi.refreshAccount).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it.each(['main', 'dedicated'] as const)('keeps web authorization available for a bound %s account without disconnecting it', async (endpoint) => {
    mockAccounts({ ...mainAccount, live: true }, { ...dedicatedAccount, live: true })
    hostMocks.openLogin.mockResolvedValue('cancelled')
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary('main-user'))

    more(endpoint)
    expect(hostMocks.openLogin).not.toHaveBeenCalled()
    const loginLabel = endpoint === 'main' ? L('echoflowsihub.switchAccount') : L('echoflowsihub.signIn')
    fireEvent.click(line(endpoint).getAllByRole('button', { name: loginLabel })[0]!)
    await waitFor(() => expect(hostMocks.openLogin).toHaveBeenCalledExactlyOnceWith(endpoint === 'main' ? 'main' : 'echoflowsihub', expect.any(String), null))
    expect(echoflowApi.disconnectAccount).not.toHaveBeenCalled()
    expect(hostMocks.signOut).not.toHaveBeenCalled()
    expect(echoflowApi.refreshAccount).not.toHaveBeenCalled()
    expect(screen.getByText(userIdSummary(endpoint === 'main' ? 'main-user' : 'dedicated-user'))).toBeInTheDocument()
  })

  it('does not let a late initial account read undo a completed login', async () => {
    let resolveInitial: (value: Awaited<ReturnType<typeof echoflowApi.getAccounts>>) => void = () => {}
    vi.mocked(echoflowApi.getAccounts).mockReturnValueOnce(new Promise((resolve) => { resolveInitial = resolve }))
    hostMocks.openLogin.mockResolvedValue('authenticated')
    vi.mocked(echoflowApi.refreshAccount).mockResolvedValue({ account: mainAccount })

    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    fireEvent.click(mainAction('signIn'))
    expect(await screen.findByText(userIdSummary('main-user'))).toBeInTheDocument()

    await act(async () => { resolveInitial({ account: null, accounts: { main: null, dedicated: dedicatedAccount } }) })
    expect(screen.getByText(userIdSummary('main-user'))).toBeInTheDocument()
    more('dedicated')
    expect(screen.getByText(userIdSummary('dedicated-user'))).toBeInTheDocument()
  })

  it.each(['desktop', 'browser', 'unmounted'] as const)('uses the manual token form with %s settlement behavior', async (mode) => {
    mockAccounts(null, null)
    hostMocks.echoFlowAccount = mode !== 'browser'
    vi.mocked(echoflowApi.bindAccount).mockResolvedValue({ account: mainAccount })
    const view = render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    fireEvent.click(mainAction('manualBind'))
    fireEvent.change(screen.getByPlaceholderText(L('echoflowApiOfficialLogin.userId')), { target: { value: 'manual-user' } })
    fireEvent.change(screen.getByPlaceholderText(L('echoflowApiOfficialLogin.managementToken')), { target: { value: 'manual-token' } })
    let resolveSettlement!: (changed: boolean) => void
    hostMocks.whenAccountRestored.mockClear().mockReturnValueOnce(new Promise(resolve => { resolveSettlement = resolve }))
    fireEvent.click(screen.getByRole('button', { name: bindLabel('main') }))

    if (mode === 'browser') {
      expect(hostMocks.whenAccountRestored).not.toHaveBeenCalled()
    } else {
      expect(hostMocks.whenAccountRestored).toHaveBeenCalledExactlyOnceWith('main')
      expect(echoflowApi.bindAccount).not.toHaveBeenCalled()
    }
    if (mode === 'unmounted') view.unmount()
    await act(async () => { resolveSettlement(true) })
    if (mode === 'unmounted') expect(echoflowApi.bindAccount).not.toHaveBeenCalled()
    else expect(echoflowApi.bindAccount).toHaveBeenCalledExactlyOnceWith('main', 'manual-user', 'manual-token')
  })

  it('asks for a new sign-in when the stored session is no longer live', async () => {
    mockAccounts({ ...mainAccount, live: false }, null)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    expect(await screen.findByText(L('echoflowApiOfficialLogin.needsRelogin'))).toBeInTheDocument()
    expect(mainAction('signIn')).toBeInTheDocument()
  })

  // The desktop restores the stored session in the background after a restart,
  // so the first read can land before the account has a live credential. The
  // card has to read again once the restore settles, or a signed-in account
  // keeps showing "sign in again" until the user reopens settings.
  it('re-reads the accounts when the startup restore finishes', async () => {
    let resolveRestore: (restored: boolean) => void = () => {}
    hostMocks.whenAccountRestored.mockReturnValue(new Promise<boolean>((resolve) => { resolveRestore = resolve }))
    const stored = { ...mainAccount, live: false }
    vi.mocked(echoflowApi.getAccounts)
      .mockResolvedValueOnce({ account: stored, accounts: { main: stored, dedicated: null } })
      .mockResolvedValue({ account: mainAccount, accounts: { main: mainAccount, dedicated: null } })

    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    expect(await screen.findByText(L('echoflowApiOfficialLogin.needsRelogin'))).toBeInTheDocument()

    resolveRestore(true)

    await waitFor(() => expect(screen.queryByText(L('echoflowApiOfficialLogin.needsRelogin'))).not.toBeInTheDocument())
    expect(screen.getByText(/Main key.*sk-main…1234/)).toBeInTheDocument()
  })

  it('ignores an earlier accounts read that lands after the restore refetch', async () => {
    let resolveFirst: (value: Awaited<ReturnType<typeof echoflowApi.getAccounts>>) => void = () => {}
    const stored = { ...mainAccount, live: false }
    vi.mocked(echoflowApi.getAccounts)
      .mockReturnValueOnce(new Promise<Awaited<ReturnType<typeof echoflowApi.getAccounts>>>((resolve) => {
        resolveFirst = resolve
      }))
      .mockResolvedValue({ account: mainAccount, accounts: { main: mainAccount, dedicated: null } })
    hostMocks.whenAccountRestored.mockResolvedValue(true)

    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    expect(await screen.findByText(/Main key.*sk-main…1234/)).toBeInTheDocument()

    await act(async () => {
      resolveFirst({ account: stored, accounts: { main: stored, dedicated: null } })
    })

    expect(screen.queryByText(L('echoflowApiOfficialLogin.needsRelogin'))).not.toBeInTheDocument()
    expect(screen.getByText(/Main key.*sk-main…1234/)).toBeInTheDocument()
  })

  it('offers sign-in again when a refresh discovers the credential was rejected', async () => {
    vi.mocked(echoflowApi.getAccounts)
      .mockResolvedValueOnce({ account: mainAccount, accounts: { main: mainAccount, dedicated: null } })
      .mockResolvedValue({ account: null, accounts: { main: { ...mainAccount, live: false }, dedicated: null } })
    vi.mocked(echoflowApi.refreshAccount).mockRejectedValue(new Error('token_invalid'))

    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary('main-user'))
    fireEvent.click(screen.getByRole('button', { name: L('echoflowApiOfficialLogin.refresh') }))

    expect(await screen.findByRole('button', { name: L('echoflowApiOfficialLogin.signIn') })).toBeInTheDocument()
    expect(screen.getByText(L('echoflowApiOfficialLogin.refreshFailed'))).toBeInTheDocument()
  })

  it('shows both lines together and isolates their credentials and actions', async () => {
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary('main-user'))
    more('dedicated')
    expect(line('dedicated').getByText(userIdSummary('dedicated-user'))).toBeVisible()
    expect(line('main').getByText(userIdSummary('main-user'))).toBeVisible()
    expect(line('dedicated').queryByText(userIdSummary('main-user'))).not.toBeInTheDocument()
    expect(line('dedicated').queryByText(L('echoflowApiOfficialLogin.manualBind'))).not.toBeInTheDocument()
    expect(screen.queryByText('management-main-secret')).not.toBeInTheDocument()
  })

  it('toggles management token visibility without losing the draft or button focus', async () => {
    mockAccounts(null, null)
    await act(async () => { render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />) })
    fireEvent.click(mainAction('manualBind'))
    const token = screen.getByLabelText(L('echoflowApiOfficialLogin.managementToken'))
    fireEvent.change(token, { target: { value: 'manual-token' } })
    expect(token).toHaveAttribute('type', 'password')
    const toggle = screen.getByRole('button', { name: L('echoflowApiOfficialLogin.showManagementToken') })
    toggle.focus()
    fireEvent.click(toggle)
    expect(token).toHaveAttribute('type', 'text')
    expect(toggle).toHaveAccessibleName(L('echoflowApiOfficialLogin.hideManagementToken'))
    expect(toggle).toHaveFocus()
    fireEvent.click(toggle)
    expect(token).toHaveAttribute('type', 'password')
    expect(token).toHaveValue('manual-token')
  })

  it('keeps the main credential draft private when managing dedicated keys', async () => {
    mockAccounts(null, null)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    fireEvent.click(mainAction('manualBind'))
    const managementToken = screen.getByPlaceholderText(L('echoflowApiOfficialLogin.managementToken'))
    fireEvent.change(managementToken, { target: { value: 'main-management-secret' } })
    fireEvent.click(line('dedicated').getByRole('button', { name: L('echoflowsihub.keys') }))
    expect(line('dedicated').queryByDisplayValue('main-management-secret')).not.toBeInTheDocument()
    expect(managementToken).toHaveValue('main-management-secret')
  })

  it('keeps an already added token readable while disabling duplicate adds', async () => {
    useProviderStore.setState({ providers: [{
      id: 'existing', presetId: 'echoflowai', name: 'Existing', baseUrl: 'https://api.echoflowai.cc',
      apiKey: '', apiFormat: 'anthropic', models: { main: 'code', haiku: 'code', sonnet: 'code', opus: 'code' },
      credentialSource: { kind: 'echoflow-token', endpoint: 'main', tokenId: 'shared-token-id', accountId: mainAccount.userId },
    }] })
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary('main-user'))
    manage()
    expect(screen.getByText(/Added/)).toBeInTheDocument()
    const token = screen.getByRole('button', { name: L('echoflowsihub.advanced') })
    expect(token).toBeDisabled()
    expect(token.className).not.toMatch(/opacity-/)
  })

  it('formats summary punctuation, station currency and sync time in the selected locale', async () => {
    const refreshedAt = new Date(2026, 1, 1, 15, 42).getTime()
    mockAccounts({ ...mainAccount, currencySymbol: '¥', currencyTokens: false, refreshedAt }, null)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    expect(await screen.findByText(/User ID: main-user/)).toHaveTextContent('Balance ¥12.50')
    act(() => useSettingsStore.setState({ locale: 'jp' }))
    const summary = screen.getByText(/main-user/)
    expect(summary.textContent).toContain('¥12.50')
    expect(summary).toHaveTextContent('15:42')
  })

  it('emits only endpoint-scoped token metadata when a key is selected', async () => {
    const onAddFromToken = vi.fn()
    render(<EchoFlowAPIOfficialLogin onAddFromToken={onAddFromToken} />)

    await screen.findByText(userIdSummary('main-user'))
    manage()
    const tokenButton = screen.getByRole('button', { name: L('echoflowsihub.advanced') })
    fireEvent.click(tokenButton)

    expect(onAddFromToken).toHaveBeenCalledWith({
      endpoint: 'main', userId: mainAccount.userId,
      tokenId: 'shared-token-id',
      tokenName: 'Main key',
      keyPreview: 'sk-main…1234',
    })
    expect(echoflowApi.getTokenKey).not.toHaveBeenCalled()
    expect(onAddFromToken.mock.calls[0]?.[0]).not.toHaveProperty('key')
    expect(onAddFromToken.mock.calls[0]?.[0]).not.toHaveProperty('managementToken')
  })

  it('keeps binding credentials scoped to the selected endpoint', async () => {
    mockAccounts(null, null)
    vi.mocked(echoflowApi.bindAccount).mockImplementation(async (endpoint: 'main' | 'dedicated', userId: string) => ({
      account: {
        userId,
        username: endpoint === 'main' ? 'Main bound' : 'Dedicated bound',
        endpoint,
        tokens: [{
          id: `${endpoint}-token-id`,
          name: `${endpoint} key`,
          keyPreview: `sk-${endpoint}…1234`,
        }],
      },
    }))
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    fireEvent.click(mainAction('manualBind'))
    const mainUserId = await screen.findByPlaceholderText(L('echoflowApiOfficialLogin.userId'))
    fireEvent.change(mainUserId, { target: { value: 'main-user' } })
    fireEvent.change(screen.getByPlaceholderText(L('echoflowApiOfficialLogin.managementToken')), { target: { value: 'main-management-secret' } })
    fireEvent.click(screen.getByRole('button', { name: bindLabel('main') }))

    await waitFor(() => expect(vi.mocked(echoflowApi.bindAccount)).toHaveBeenCalledWith('main', 'main-user', 'main-management-secret'))
    more('dedicated')
    expect(line('dedicated').queryByPlaceholderText(L('echoflowApiOfficialLogin.managementToken'))).not.toBeInTheDocument()
    expect(echoflowApi.bindAccount).toHaveBeenCalledTimes(1)
    expect(screen.getByText(userIdSummary('main-user'))).toBeInTheDocument()
    expect(screen.getByText(/main key.*sk-main…1234/)).toBeInTheDocument()
  })

  it('reconciles a pending sign-out when settings remount', async () => {
    let finishSignOut!: () => void
    hostMocks.signOut.mockImplementation(() => new Promise<void>(resolve => {
      finishSignOut = () => {
        mockAccounts(null, dedicatedAccount)
        resolve()
      }
    }))
    const first = render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary(mainAccount.userId))
    fireEvent.click(mainAction('unbind'))
    expect(hostMocks.signOut).toHaveBeenCalledExactlyOnceWith('main')
    first.unmount()
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary(mainAccount.userId))
    await act(async () => { finishSignOut() })
    await waitFor(() => expect(screen.queryByText(userIdSummary(mainAccount.userId))).not.toBeInTheDocument())
    more('dedicated')
    expect(screen.getByText(userIdSummary(dedicatedAccount.userId))).toBeVisible()
  })

  it('shows an earlier mount’s rejected sign-out on its own endpoint and enables retry', async () => {
    let rejectSignOut!: (reason: Error) => void
    hostMocks.signOut.mockReturnValueOnce(new Promise((_, reject) => { rejectSignOut = reject }))
    const first = render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary(mainAccount.userId))
    fireEvent.click(mainAction('unbind'))
    first.unmount()
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
    await screen.findByText(userIdSummary(mainAccount.userId))
    more('dedicated')
    await act(async () => { rejectSignOut(new Error('disconnect failed')) })
    expect(line('dedicated').queryByRole('alert')).not.toBeInTheDocument()
    more('main')
    expect(screen.getByRole('alert')).toHaveTextContent(L('echoflowApiOfficialLogin.disconnectFailed'))
    expect(mainAction('unbind')).toBeEnabled()
    expect(hostMocks.signOut).toHaveBeenCalledExactlyOnceWith('main')
  })

  it('disconnects only the selected endpoint account', async () => {
    hostMocks.signOut.mockResolvedValue(undefined)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    await screen.findByText(userIdSummary('main-user'))
    fireEvent.click(mainAction('unbind'))

    await waitFor(() => expect(hostMocks.signOut).toHaveBeenCalledWith('main'))
    expect(screen.queryByText(userIdSummary('main-user'))).not.toBeInTheDocument()

    more('dedicated')
    expect(screen.getByText(userIdSummary('dedicated-user'))).toBeInTheDocument()
    expect(line('dedicated').getByText(/Dedicated key.*sk-dedicated…5678/)).toBeInTheDocument()
  })

  it('still disconnects in a browser host that cannot clear the sign-in cookies', async () => {
    hostMocks.echoFlowAccount = false
    vi.mocked(echoflowApi.disconnectAccount).mockResolvedValue({ ok: true })
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    await screen.findByText(userIdSummary('main-user'))
    fireEvent.click(mainAction('unbind'))

    await waitFor(() => expect(vi.mocked(echoflowApi.disconnectAccount)).toHaveBeenCalledWith('main'))
    expect(hostMocks.signOut).not.toHaveBeenCalled()
    expect(screen.queryByText(userIdSummary('main-user'))).not.toBeInTheDocument()
  })

  it('refreshes only the selected endpoint account', async () => {
    vi.mocked(echoflowApi.refreshAccount).mockResolvedValue({
      account: {
        ...dedicatedAccount,
        username: 'Dedicated refreshed',
        balance: 18.5,
      },
    })
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    await screen.findByText(userIdSummary('main-user'))
    more('dedicated')
    fireEvent.click(line('dedicated').getByRole('button', { name: L('echoflowsihub.legacyRefresh') }))

    await waitFor(() => expect(vi.mocked(echoflowApi.refreshAccount)).toHaveBeenCalledWith('dedicated'))
    expect(screen.getByText(/Dedicated refreshed/)).toBeInTheDocument()
    more('main')
    expect(screen.getByText(/Main User/)).toBeInTheDocument()
    expect(line('main').queryByText(/Dedicated refreshed/)).not.toBeInTheDocument()
  })

  // Regression anchor. The bind button used to be a raw <button> carrying
  // `bg-brand text-white disabled:opacity-50`. Because the button starts
  // disabled — both credential fields are empty — the 50% opacity composited
  // the ink fill and its label down to 2.34:1 against the paper card, below
  // AA's 4.5. Routing it through the `Button` primitive replaces that with an
  // opaque `DISABLED_FILL`, so the label stays legible. Asserting the class
  // is gone is the only thing that stops it being reintroduced: nothing else
  // in the suite looks at this button while it is disabled.
  it('keeps the bind button legible while disabled instead of fading the whole control', async () => {
    mockAccounts(null, null)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    fireEvent.click(mainAction('manualBind'))
    const bind = await screen.findByRole('button', { name: bindLabel('main') })

    expect(bind).toBeDisabled()
    expect(bind.className).not.toMatch(/disabled:opacity/)
    expect(bind.className).not.toMatch(/text-white/)
    // The primitive pins an opaque disabled fill from the theme rather than
    // dropping alpha; that token pair is what carries the label contrast.
    expect(bind.className).toMatch(/disabled:bg-\[var\(--color-surface-hover\)\]/)
    expect(bind.className).toMatch(/disabled:text-\[var\(--color-text-tertiary\)\]/)
  })

  it('abandons the credential editor and restores the account summary on cancel', async () => {
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    expect(await screen.findByText(userIdSummary('main-user'))).toBeInTheDocument()
    fireEvent.click(mainAction('updateToken'))
    expect(screen.getByPlaceholderText(L('echoflowApiOfficialLogin.managementToken'))).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: L('echoflowApiOfficialLogin.cancel') }))

    // The invariant: cancel abandons the edit and returns to the summary view —
    // no editor fields linger, and the bound account is still presented.
    expect(screen.queryByPlaceholderText(L('echoflowApiOfficialLogin.managementToken'))).not.toBeInTheDocument()
    expect(screen.getByText(userIdSummary('main-user'))).toBeInTheDocument()
  })

  it('creates a call token from the card and lists it without a reload', async () => {
    vi.mocked(echoflowApi.createToken).mockResolvedValue({
      account: {
        ...mainAccount,
        tokens: [...mainAccount.tokens, { id: 'new-token-id', name: 'EchoFlow SiHub software token', keyPreview: 'sk-new…dcba' }],
      },
    })
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    expect(await screen.findByText(userIdSummary('main-user'))).toBeInTheDocument()
    create()

    await waitFor(() => expect(vi.mocked(echoflowApi.createToken)).toHaveBeenCalledWith('main', L('echoflowsihub.selfTokenDefaultName')))
    // The invariant: the new key is in the same list the add-to-providers click
    // reads from, so creating it is the whole job — no page reload, no console.
    expect(await screen.findByText(new RegExp(L('echoflowsihub.selfTokenDefaultName')))).toBeInTheDocument()
    expect(screen.getByText(L('echoflowApiOfficialLogin.tokenCreated'))).toBeInTheDocument()
  })

  it('reports a failed token creation next to the button that failed', async () => {
    vi.mocked(echoflowApi.createToken).mockRejectedValue(new Error('token_invalid'))
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    expect(await screen.findByText(userIdSummary('main-user'))).toBeInTheDocument()
    create()

    expect(await screen.findByRole('alert')).toHaveTextContent(L('echoflowApiOfficialLogin.createTokenFailed'))
    expect(screen.getByText(userIdSummary('main-user'))).toBeInTheDocument()
  })

  it('carries the gateway reason into the failure line', async () => {
    vi.mocked(echoflowApi.createToken).mockRejectedValue(
      new ApiError(400, { error: 'token_invalid', detail: 'Session network fingerprint changed' }),
    )
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    expect(await screen.findByText(userIdSummary('main-user'))).toBeInTheDocument()
    create()

    // The invariant: a refusal states why, so the user can act instead of guessing.
    expect(await line('main').findByRole('alert')).toHaveTextContent('Session network fingerprint changed')
  })

  it('opens the site console for the endpoint being viewed', async () => {
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    expect(await screen.findByText(userIdSummary('main-user'))).toBeInTheDocument()
    more('main')
    fireEvent.click(line('main').getByRole('button', { name: L('echoflowApiOfficialLogin.openConsole') }))
    expect(hostMocks.open).toHaveBeenLastCalledWith('https://api.echoflowai.cc/console/token')

    more('dedicated')
    fireEvent.click(line('dedicated').getByRole('button', { name: L('echoflowApiOfficialLogin.openConsole') }))
    expect(hostMocks.open).toHaveBeenLastCalledWith('https://expapi.echoflowai.cc/keys')
  })

  it('starts browser authorization, opens system browser and polls until authorized', async () => {
    vi.useFakeTimers()
    try {
      hostMocks.isDesktop = false
      hostMocks.echoFlowAccount = false
      vi.mocked(echoflowApi.getAccounts).mockResolvedValue({ account: null, accounts: { main: null, dedicated: null } })
      vi.mocked(echoflowApi.startDesktopAuth).mockResolvedValue({
        attemptId: 'attempt-1', authUrl: 'https://api.echoflowai.cc/desktop-login?request=req-1', expiresAt: Date.now() + 600000,
      })
      vi.mocked(echoflowApi.desktopAuthStatus)
        .mockResolvedValueOnce({ status: 'pending' })
        .mockResolvedValueOnce({ status: 'authorized', account: mainAccount })
      const { unmount } = render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(50) })
      const button = screen.getByRole('button', { name: L('echoflowApiOfficialLogin.browserAuthSignIn') })
      await act(async () => { fireEvent.click(button); await vi.advanceTimersByTimeAsync(20) })
      expect(echoflowApi.startDesktopAuth).toHaveBeenCalled()
      expect(hostMocks.open).toHaveBeenCalledWith('https://api.echoflowai.cc/desktop-login?request=req-1')
      expect(hostMocks.openLogin).not.toHaveBeenCalled()
      expect(hostMocks.whenAccountRestored).not.toHaveBeenCalled()
      expect(screen.getByText(L('echoflowApiOfficialLogin.browserAuthWaiting'))).toBeInTheDocument()
      await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
      await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
      expect(screen.queryByText(L('echoflowApiOfficialLogin.browserAuthWaiting'))).not.toBeInTheDocument()
      unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows and completes dedicated browser authorization on the local browser host', async () => {
    hostMocks.isDesktop = false
    hostMocks.echoFlowAccount = false
    mockAccounts(null, null)
    const state = 's'.repeat(43)
    const popup = {
      location: { href: '' },
      postMessage: vi.fn(),
      close: vi.fn(),
      closed: false,
    } as unknown as Window
    vi.spyOn(window, 'open').mockReturnValue(popup)
    vi.mocked(echoflowApi.echoflowsihubBrowserStart).mockResolvedValue({
      state,
      authorizeUrl: 'https://expapi.echoflowai.cc/app-oauth/authorize?state=' + state,
      redirectUri: 'https://code.echoflow.cn/oauth/callback',
      expiresAt: Date.now() + 300_000,
    })
    vi.mocked(echoflowApi.echoflowsihubBrowserCallback).mockResolvedValue({ ok: true })
    const reload = vi.spyOn(useProviderStore.getState(), 'fetchProviders').mockResolvedValue(undefined)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    const button = screen.getByRole('button', { name: L('echoflowsihub.signIn') })
    fireEvent.click(button)
    await waitFor(() => expect(echoflowApi.echoflowsihubBrowserStart).toHaveBeenCalledOnce())
    expect(popup.location.href).toContain('https://expapi.echoflowai.cc/app-oauth/authorize')
    expect(hostMocks.openLogin).not.toHaveBeenCalled()
    const ready = (origin: string) => new MessageEvent('message', {
      source: popup, origin, data: { source: 'echoflow-sihub-oauth-ready' },
    })
    window.dispatchEvent(ready('https://other.example'))
    expect(popup.postMessage).not.toHaveBeenCalled()
    window.dispatchEvent(ready('https://code.echoflow.cn'))
    expect(popup.postMessage).toHaveBeenCalledExactlyOnceWith({
      source: 'echoflow-sihub-oauth-request', state,
    }, 'https://code.echoflow.cn')
    expect(echoflowApi.echoflowsihubBrowserCallback).not.toHaveBeenCalled()

    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: popup,
        origin: 'https://code.echoflow.cn',
        data: {
          source: 'echoflow-sihub-oauth',
          callback: 'https://code.echoflow.cn/oauth/callback?code=fixture-code&state=' + state,
        },
      }))
    })
    await waitFor(() => expect(echoflowApi.echoflowsihubBrowserCallback).toHaveBeenCalledWith(
      'https://code.echoflow.cn/oauth/callback?code=fixture-code&state=' + state,
    ))
    expect(reload).toHaveBeenCalledOnce()
    expect(echoflowApi.echoflowsihubBrowserCancel).not.toHaveBeenCalled()
  })

  it('does not exchange two browser callbacks from the same dedicated authorization attempt', async () => {
    hostMocks.isDesktop = false
    hostMocks.echoFlowAccount = false
    mockAccounts(null, null)
    const state = 's'.repeat(43)
    const popup = {
      location: { href: '' },
      close: vi.fn(),
      closed: false,
    } as unknown as Window
    vi.spyOn(window, 'open').mockReturnValue(popup)
    vi.mocked(echoflowApi.echoflowsihubBrowserStart).mockResolvedValue({
      state,
      authorizeUrl: 'https://expapi.echoflowai.cc/app-oauth/authorize?state=' + state,
      redirectUri: 'https://code.echoflow.cn/oauth/callback',
      expiresAt: Date.now() + 300_000,
    })
    const exchange = Promise.withResolvers<{ ok: true }>()
    vi.mocked(echoflowApi.echoflowsihubBrowserCallback).mockReturnValue(exchange.promise)
    vi.spyOn(useProviderStore.getState(), 'fetchProviders').mockResolvedValue(undefined)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: L('echoflowsihub.signIn') }))
    await waitFor(() => expect(echoflowApi.echoflowsihubBrowserStart).toHaveBeenCalledOnce())
    const callback = (code: string) => new MessageEvent('message', {
      source: popup,
      origin: 'https://code.echoflow.cn',
      data: {
        source: 'echoflow-sihub-oauth',
        callback: 'https://code.echoflow.cn/oauth/callback?code=' + code + '&state=' + state,
      },
    })
    window.dispatchEvent(callback('first'))
    window.dispatchEvent(callback('second'))
    expect(echoflowApi.echoflowsihubBrowserCallback).toHaveBeenCalledOnce()

    await act(async () => { exchange.resolve({ ok: true }) })
    await waitFor(() => expect(echoflowApi.echoflowsihubBrowserCallback).toHaveBeenCalledOnce())
  })

  it('hides dedicated browser authorization for a remote H5 host', async () => {
    hostMocks.isDesktop = false
    hostMocks.echoFlowAccount = false
    setBaseUrl('https://remote.example.test')
    mockAccounts(null, null)
    render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)

    expect(screen.queryByRole('button', { name: L('echoflowsihub.signIn') })).not.toBeInTheDocument()
    expect(echoflowApi.echoflowsihubStatus).not.toHaveBeenCalled()
  })

  it('stops browser authorization after repeated status failures and reports the error', async () => {
    vi.useFakeTimers()
    try {
      hostMocks.isDesktop = false
      hostMocks.echoFlowAccount = false
      vi.mocked(echoflowApi.getAccounts).mockResolvedValue({ account: null, accounts: { main: null, dedicated: null } })
      vi.mocked(echoflowApi.startDesktopAuth).mockResolvedValue({
        attemptId: 'attempt-network', authUrl: 'https://api.echoflowai.cc/desktop-login?request=req-network', expiresAt: Date.now() + 600000,
      })
      vi.mocked(echoflowApi.desktopAuthStatus).mockRejectedValue(new TypeError('Failed to fetch'))
      const { unmount } = render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(50) })
      fireEvent.click(screen.getByRole('button', { name: L('echoflowApiOfficialLogin.browserAuthSignIn') }))
      await act(async () => { await vi.advanceTimersByTimeAsync(20) })
      await act(async () => { await vi.advanceTimersByTimeAsync(6000) })

      expect(screen.queryByText(L('echoflowApiOfficialLogin.browserAuthWaiting'))).not.toBeInTheDocument()
      expect(screen.getByRole('alert')).toHaveTextContent(L('echoflowApiOfficialLogin.browserAuthFailed'))
      expect(echoflowApi.cancelDesktopAuth).toHaveBeenCalledWith('attempt-network')
      unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels an in-flight browser authorization and hides browser sign-in when echoFlowAccount is unavailable', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(echoflowApi.getAccounts).mockResolvedValue({ account: null, accounts: { main: null, dedicated: null } })
      vi.mocked(echoflowApi.startDesktopAuth).mockResolvedValue({
        attemptId: 'attempt-2', authUrl: 'https://api.echoflowai.cc/desktop-login?request=req-2', expiresAt: Date.now() + 600000,
      })
      vi.mocked(echoflowApi.desktopAuthStatus).mockResolvedValue({ status: 'pending' })
      const { unmount } = render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(50) })
      const button = screen.getByRole('button', { name: L('echoflowApiOfficialLogin.browserAuthSignIn') })
      await act(async () => { fireEvent.click(button); await vi.advanceTimersByTimeAsync(20) })
      const cancel = screen.getByRole('button', { name: L('common.cancel') })
      fireEvent.click(cancel)
      expect(echoflowApi.cancelDesktopAuth).toHaveBeenCalledWith('attempt-2')
      unmount()
      hostMocks.echoFlowAccount = false
      const second = render(<EchoFlowAPIOfficialLogin onAddFromToken={vi.fn()} />)
      expect(screen.queryByRole('button', { name: L('echoflowApiOfficialLogin.browserAuthSignIn') })).not.toBeInTheDocument()
      second.unmount()
      hostMocks.echoFlowAccount = true
    } finally {
      vi.useRealTimers()
    }
  })
})
