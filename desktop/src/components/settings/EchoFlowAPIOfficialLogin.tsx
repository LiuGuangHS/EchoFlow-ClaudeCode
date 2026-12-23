import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { CirclePlus, ExternalLink, Eye, EyeOff, Plus, RefreshCw, Unlink } from 'lucide-react'
import { SettingsPageHeader } from '@/components/settings/SettingsSection'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Spinner } from '@/components/ui/Spinner'
import {
  ECHOFLOW_BASE_URLS,
  echoflowApi,
  type EchoFlowAccount,
  type EchoFlowEndpoint,
  type EchoFlowSiHubStatus,
  type EchoFlowTokenSource,
} from '../../api/echoflow'
import { DATE_LOCALES } from '@/features/tokenUsage/heatmapModel'
import { useSettingsStore } from '@/stores/settingsStore'
import { useProviderStore } from '../../stores/providerStore'
import { normalizeProviderBaseUrl } from '../../config/providerPresets'
import { useTranslation } from '../../i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import type { DesktopHost, PreviewBounds } from '@/lib/desktopHost/types'
import { ApiError } from '../../api/client'


type Props = {
  onAddFromToken: (source: EchoFlowTokenSource) => void
  onBindingChange?: (hasAccount: boolean) => void
  loginPaneHost?: RefObject<HTMLDivElement>
  onLoginActive?: (active: boolean) => void
}

type LoginAttempt = {
  id: string
  echoflowsihub: boolean
  endpoint: EchoFlowEndpoint
  run: (bounds: PreviewBounds | null) => Promise<void>
  onClose: () => void
}

const APP_OVERLAYS = [
  '[aria-modal="true"]',
  ...[
    'var(--z-scrim)', 'var(--z-drawer)', 'var(--z-dialog)', 'var(--z-sheet)',
    'var(--z-dropdown)', 'var(--z-popover)', 'var(--z-tooltip)', 'var(--z-toast)',
  ].flatMap((layer) => [`[class*="z-[${layer}]"]`, `[style*="${layer}"]`]),
].join(',')

function readLoginBounds(placeholder: HTMLElement): PreviewBounds | null {
  const rect = placeholder.getBoundingClientRect()
  if (document.hidden || !rect.width || !rect.height || placeholder.closest('[hidden], [inert]')) return null

  // The native view always paints above the renderer, even above DOM overlays.
  for (const overlay of document.querySelectorAll(APP_OVERLAYS)) {
    if (overlay.contains(placeholder) || window.getComputedStyle(overlay).visibility === 'hidden') continue
    const other = overlay.getBoundingClientRect()
    if (other.width && other.height && other.left < rect.right && other.right > rect.left &&
        other.top < rect.bottom && other.bottom > rect.top) return null
  }

  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
}

type Credentials = {
  userId: string
  managementToken: string
  userIdEdited?: boolean
}

type Accounts = Record<EchoFlowEndpoint, EchoFlowAccount | null>
type LoadAccounts = (endpoints: readonly EchoFlowEndpoint[], reportFailure?: boolean) => Promise<Partial<Accounts>>
type LineFeedback = {
  busy?: 'bind' | 'refresh' | 'disconnect' | 'createToken' | 'echoflowsihubLogout'
  loadError?: string
  error?: string
  notice?: string
}

const ENDPOINTS = ['main', 'dedicated'] as const
const ACCOUNT_RECHECK_DELAYS = [0, 250, 750]
const pendingDisconnects = new Map<EchoFlowEndpoint, Promise<unknown>>()

function isLive(account: EchoFlowAccount | null | undefined): account is EchoFlowAccount {
  return Boolean(account && account.live !== false)
}

// The gateway says why it refused; a bare "failed" leaves the user guessing.
function withReason(message: string, caught: unknown): string {
  if (!(caught instanceof ApiError) || !caught.message || /^API error \d+$/.test(caught.message)) return message
  return `${message} — ${caught.message}`
}

export function EchoFlowAPIOfficialLogin({ onAddFromToken, onBindingChange, loginPaneHost, onLoginActive }: Props) {
  const t = useTranslation()
  const locale = DATE_LOCALES[useSettingsStore(state => state.locale)]
  const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'CNY' })
  const loginTitleId = useId()
  const [login, setLogin] = useState<LoginAttempt | null>(null)
  const activeLoginId = useRef<string | null>(null)
  const placeholderRef = useRef<HTMLDivElement>(null)
  const signInButtonRef = useRef<HTMLButtonElement>(null)
  const echoflowsihubButton = useRef<HTMLButtonElement>(null)
  const echoflowsihubVersion = useRef(0)
  const [echoflowsihub, setEchoFlowSiHub] = useState<EchoFlowSiHubStatus | null>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)
  const restoreSignInFocus = useRef<'site' | 'echoflowsihub' | null>(null)
  const { providers } = useProviderStore()
  const [accounts, setAccounts] = useState<Partial<Accounts>>({})
  const accountVersions = useRef({ main: 0, dedicated: 0 })
  const readVersions = useRef({ main: 0, dedicated: 0 })
  const loadAccounts = useRef<LoadAccounts | null>(null)
  const [selectedEndpoint, setSelectedEndpoint] = useState<EchoFlowEndpoint>('main')
  const [credentials, setCredentials] = useState<Record<EchoFlowEndpoint, Credentials>>({
    main: { userId: '', managementToken: '' },
    dedicated: { userId: '', managementToken: '' },
  })
  const [showManagementToken, setShowManagementToken] = useState(false)
  const [credentialEditor, setCredentialEditor] = useState<EchoFlowEndpoint | null>(null)
  const [feedback, setFeedback] = useState<Record<EchoFlowEndpoint, LineFeedback>>({ main: {}, dedicated: {} })

  const { busy, error, loadError, notice } = feedback[selectedEndpoint]
  const account = accounts[selectedEndpoint]
  const currentCredentials = credentials[selectedEndpoint]
  const tokenOptions = account?.tokens ?? []
  const canSignIn = getDesktopHost().capabilities.echoFlowAccount

  const endpointLabels: Record<EchoFlowEndpoint, string> = {
    main: t('echoflowApiOfficialLogin.endpointMain'),
    dedicated: t('echoflowApiOfficialLogin.endpointDedicated'),
  }

  // Filter providers by current endpoint
  const endpointBaseUrl = normalizeProviderBaseUrl(ECHOFLOW_BASE_URLS[selectedEndpoint])
  const endpointProviders = providers.filter((provider) =>
    normalizeProviderBaseUrl(provider.baseUrl) === endpointBaseUrl
  )

  useEffect(() => {
    const load: LoadAccounts = async (endpoints, reportFailure = true) => {
      if (!endpoints.length || loadAccounts.current !== load) return {}
      const versions = { ...accountVersions.current }
      const reads = { ...readVersions.current }
      for (const endpoint of endpoints) reads[endpoint] = ++readVersions.current[endpoint]
      const currentEndpoints = () => loadAccounts.current === load ? endpoints.filter(endpoint =>
        versions[endpoint] === accountVersions.current[endpoint] && reads[endpoint] === readVersions.current[endpoint],
      ) : []

      try {
        const { account: legacyAccount, accounts: loadedAccounts } = await echoflowApi.getAccounts()
        const next = loadedAccounts ?? { main: legacyAccount, dedicated: null }
        const accepted: Partial<Accounts> = {}
        for (const endpoint of currentEndpoints()) {
          const loaded = next[endpoint]
          accepted[endpoint] = loaded
          if (loaded) setCredentials(current => current[endpoint].userIdEdited ? current : {
            ...current,
            [endpoint]: { ...current[endpoint], userId: loaded.userId },
          })
          setFeedback(current => ({
            ...current,
            [endpoint]: { ...current[endpoint], loadError: undefined },
          }))
        }
        if (Object.keys(accepted).length) {
          if (signInButtonRef.current === document.activeElement) restoreSignInFocus.current = 'site'
          setAccounts(current => ({ ...current, ...accepted }))
        }
        return accepted
      } catch {
        if (reportFailure) {
          for (const endpoint of currentEndpoints()) setFeedback(current => ({
            ...current,
            [endpoint]: { ...current[endpoint], loadError: t('echoflowApiOfficialLogin.loadFailed') },
          }))
        }
        return {}
      }
    }
    loadAccounts.current = load
    void load(ENDPOINTS)
    const host = getDesktopHost().echoFlow
    for (const endpoint of ENDPOINTS) {
      const version = accountVersions.current[endpoint]
      const disconnect = pendingDisconnects.get(endpoint)
      if (disconnect) {
        setLineFeedback(endpoint, { busy: 'disconnect' })
        void disconnect.then(() => undefined, () => t('echoflowApiOfficialLogin.disconnectFailed')).then(async error => {
          if (loadAccounts.current !== load || accountVersions.current[endpoint] !== version) return
          await load([endpoint])
          if (loadAccounts.current === load && accountVersions.current[endpoint] === version) {
            setLineFeedback(endpoint, { busy: undefined, error })
          }
        })
      }
      void host.whenAccountRestored(endpoint).then(async (changed) => {
        if (!changed) return
        // A previous mount's unknown result can leave the old account live until a delayed commit.
        for (const delay of ACCOUNT_RECHECK_DELAYS) {
          if (delay) await new Promise(resolve => setTimeout(resolve, delay))
          if (loadAccounts.current !== load || accountVersions.current[endpoint] !== version) return
          await load([endpoint], delay === 0)
        }
      }).catch(() => {})
    }
    return () => { loadAccounts.current = null }
  }, [])

  const loadEchoFlowSiHub = async () => {
    const version = ++echoflowsihubVersion.current
    const status = await echoflowApi.echoflowsihubStatus()
    if (version === echoflowsihubVersion.current) setEchoFlowSiHub(status)
  }

  useEffect(() => {
    if (canSignIn) void loadEchoFlowSiHub().catch(() => {})
    return () => { echoflowsihubVersion.current++ }
  }, [canSignIn])

  useEffect(() => {
    onBindingChange?.(isLive(accounts.main) || isLive(accounts.dedicated) || echoflowsihub?.loggedIn === true)
  }, [accounts, echoflowsihub, onBindingChange])

  const updateCredentials = (patch: Partial<Credentials>) => {
    setCredentials((current) => ({
      ...current,
      [selectedEndpoint]: {
        ...current[selectedEndpoint],
        ...patch,
        ...(patch.userId !== undefined && { userIdEdited: true }),
      },
    }))
  }

  const setLineFeedback = (endpoint: EchoFlowEndpoint, patch: LineFeedback) => {
    setFeedback(current => ({ ...current, [endpoint]: { ...current[endpoint], ...patch } }))
  }

  const startOperation = (endpoint: EchoFlowEndpoint, busy?: LineFeedback['busy']) => {
    const mount = loadAccounts.current
    const version = ++accountVersions.current[endpoint]
    setLineFeedback(endpoint, { busy, error: undefined, loadError: undefined, notice: undefined })
    return () => mount !== null && loadAccounts.current === mount && accountVersions.current[endpoint] === version
  }

  const storeAccount = (endpoint: EchoFlowEndpoint, next: EchoFlowAccount | null) => {
    readVersions.current[endpoint]++
    setAccounts(current => ({ ...current, [endpoint]: next }))
  }

  const isWriting = busy !== undefined && busy !== 'refresh'

  // An OAuth action may overlap the initial read of the legacy site account.
  const startEchoFlowSiHub = (busy?: LineFeedback['busy']) => {
    const version = ++echoflowsihubVersion.current
    setLineFeedback('dedicated', { busy, error: undefined, notice: undefined })
    return () => echoflowsihubVersion.current === version
  }

  const saveAccount = async () => {
    if (!currentCredentials.userId.trim() || !currentCredentials.managementToken.trim() || isWriting) return
    const endpoint = selectedEndpoint
    const isCurrent = startOperation(endpoint, 'bind')
    try {
      if (canSignIn) await getDesktopHost().echoFlow.whenAccountRestored(endpoint)
      if (!isCurrent()) return
      const { account: savedAccount } = await echoflowApi.bindAccount(
        endpoint,
        currentCredentials.userId,
        currentCredentials.managementToken,
      )
      if (!isCurrent()) return
      storeAccount(endpoint, savedAccount)
      setCredentials(current => ({
        ...current,
        [endpoint]: { userId: savedAccount.userId, managementToken: '' },
      }))
      setCredentialEditor(current => current === endpoint ? null : current)
    } catch {
      if (!isCurrent()) return
      setLineFeedback(endpoint, { error: t('echoflowApiOfficialLogin.bindFailed') })
      void loadAccounts.current?.([endpoint], false)
    } finally {
      if (isCurrent()) setLineFeedback(endpoint, { busy: undefined })
    }
  }

  const signIn = (viaOAuth = false) => {
    if (activeLoginId.current || isWriting) return
    const endpoint = selectedEndpoint
    const id = crypto.randomUUID()
    const isCurrent = viaOAuth ? startEchoFlowSiHub() : startOperation(endpoint)
    activeLoginId.current = id
    restoreSignInFocus.current = viaOAuth ? 'echoflowsihub' : 'site'
    onLoginActive?.(true)
    const onClose = () => onLoginActive?.(false)
    setLogin({ id, endpoint, echoflowsihub: viaOAuth, onClose, run: async (bounds) => {
      const host = getDesktopHost().echoFlow
      let outcome: Awaited<ReturnType<DesktopHost['echoFlow']['openLogin']>>
      try {
        outcome = await host.openLogin(viaOAuth ? 'echoflowsihub' : endpoint, id, bounds)
      } catch {
        outcome = 'failed'
      }
      const paneOpen = activeLoginId.current === id
      if (paneOpen) {
        activeLoginId.current = null
        onClose()
        setLogin(null)
      }
      const load = loadAccounts.current
      if (!load || !isCurrent()) return

      if (viaOAuth) {
        if (outcome === 'failed' || outcome === 'not_configured' || outcome === 'invalid_redirect_uri') {
          const messages = {
            failed: 'echoflowsihub.signInFailed',
            not_configured: 'echoflowsihub.notConfigured',
            invalid_redirect_uri: 'echoflowsihub.invalidRedirect',
          } as const
          if (paneOpen) setLineFeedback(endpoint, { error: t(messages[outcome]) })
          return
        }
        if (outcome === 'unknown') setLineFeedback(endpoint, { notice: t('echoflowApiOfficialLogin.signInUnknown') })
        await useProviderStore.getState().fetchProviders()
        if (isCurrent()) await loadEchoFlowSiHub().catch(() => setLineFeedback(endpoint, { error: t('echoflowApiOfficialLogin.loadFailed') }))
        return
      }

      if (outcome === 'unknown' || outcome === 'cancelled') {
        const unknown = outcome === 'unknown'
        if (unknown && paneOpen) setLineFeedback(endpoint, { notice: t('echoflowApiOfficialLogin.signInUnknown') })
        // A cancelled retry can race the end of an earlier write with an unknown outcome.
        if (!unknown) await host.whenAccountRestored(endpoint).catch(() => false)
        for (const delay of ACCOUNT_RECHECK_DELAYS) {
          if (delay) await new Promise(resolve => setTimeout(resolve, delay))
          if (!isCurrent()) return
          const { [endpoint]: loaded } = await load([endpoint], false)
          if (!isCurrent()) return
          // A live account alone does not confirm a new binding without a prior snapshot.
          if (unknown && account !== undefined && isLive(loaded) && (!isLive(account) || loaded.userId !== account.userId)) {
            if (paneOpen) setLineFeedback(endpoint, { notice: undefined })
            return
          }
        }
      } else if (outcome === 'authenticated' && paneOpen) {
        setLineFeedback(endpoint, { busy: 'refresh' })
        await load([endpoint])
        if (isCurrent()) void refreshLine(endpoint, isCurrent)
      } else {
        if (outcome === 'failed' && paneOpen) setLineFeedback(endpoint, { error: t('echoflowApiOfficialLogin.signInFailed') })
        void load([endpoint], false)
      }
    } })
  }

  const cancelLogin = () => {
    const id = activeLoginId.current
    if (!id) return
    activeLoginId.current = null
    void getDesktopHost().echoFlow.cancelLogin(id).catch(() => {})
    login?.onClose()
    setLogin(null)
  }

  useLayoutEffect(() => {
    if (login || !restoreSignInFocus.current) return
    const target = restoreSignInFocus.current === 'echoflowsihub' ? echoflowsihubButton : signInButtonRef
    target.current?.focus({ preventScroll: true })
    restoreSignInFocus.current = null
  }, [login, accounts, echoflowsihub])

  useLayoutEffect(() => {
    const placeholder = placeholderRef.current
    if (!login || !placeholder || activeLoginId.current !== login.id) return

    cancelButtonRef.current?.focus({ preventScroll: true })
    const host = getDesktopHost().echoFlow
    let bounds = readLoginBounds(placeholder)
    void login.run(bounds)

    const update = () => {
      if (activeLoginId.current !== login.id) return
      const next = readLoginBounds(placeholder)
      if (next?.x === bounds?.x && next?.y === bounds?.y && next?.width === bounds?.width && next?.height === bounds?.height) return
      bounds = next
      void host.setLoginBounds(login.id, next).catch(() => {})
    }
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    resize?.observe(placeholder)
    const overlays = new MutationObserver(update)
    overlays.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-modal'] })
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    document.addEventListener('visibilitychange', update)
    document.addEventListener('transitionend', update)
    return () => {
      resize?.disconnect()
      overlays.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      document.removeEventListener('visibilitychange', update)
      document.removeEventListener('transitionend', update)
      if (activeLoginId.current === login.id) {
        activeLoginId.current = null
        void host.cancelLogin(login.id).catch(() => {})
        login.onClose()
      }
    }
  }, [login])

  const refreshLine = async (endpoint: EchoFlowEndpoint, isCurrent: () => boolean) => {
    try {
      const { account: refreshed } = await echoflowApi.refreshAccount(endpoint)
      if (isCurrent()) storeAccount(endpoint, refreshed)
    } catch (caught) {
      if (!isCurrent()) return
      setLineFeedback(endpoint, { error: withReason(t('echoflowApiOfficialLogin.refreshFailed'), caught) })
      // The server can drop a rejected credential, so re-read its line locally.
      await loadAccounts.current?.([endpoint], false)
    } finally {
      if (isCurrent()) setLineFeedback(endpoint, { busy: undefined })
    }
  }

  const refreshAccount = () => {
    if (busy || !account) return
    void refreshLine(selectedEndpoint, startOperation(selectedEndpoint, 'refresh'))
  }

  const logoutEchoFlowSiHub = async () => {
    const isCurrent = startEchoFlowSiHub('echoflowsihubLogout')
    try {
      const { revoked } = await echoflowApi.echoflowsihubLogout()
      if (!isCurrent()) return
      setEchoFlowSiHub({ loggedIn: false })
      if (!revoked) setLineFeedback('dedicated', { notice: t('echoflowsihub.localLogout') })
      restoreSignInFocus.current = 'echoflowsihub'
    } catch {
      if (isCurrent()) setLineFeedback('dedicated', { error: t('echoflowApiOfficialLogin.disconnectFailed') })
    } finally {
      if (isCurrent()) setLineFeedback('dedicated', { busy: undefined })
    }
  }

  const disconnectAccount = async () => {
    const endpoint = selectedEndpoint
    if (isWriting || !account || pendingDisconnects.has(endpoint)) return
    const isCurrent = startOperation(endpoint, 'disconnect')
    try {
      // Only the Electron host can drop the partition cookies on sign-out.
      const disconnect = canSignIn
        ? getDesktopHost().echoFlow.signOut(endpoint)
        : echoflowApi.disconnectAccount(endpoint)
      pendingDisconnects.set(endpoint, disconnect)
      await disconnect
      if (!isCurrent()) return
      storeAccount(endpoint, null)
      setCredentials(current => ({
        ...current,
        [endpoint]: { userId: '', managementToken: '' },
      }))
    } catch {
      if (isCurrent()) setLineFeedback(endpoint, { error: t('echoflowApiOfficialLogin.disconnectFailed') })
    } finally {
      pendingDisconnects.delete(endpoint)
      if (isCurrent()) setLineFeedback(endpoint, { busy: undefined })
    }
  }

  // The site console creates tokens with unlimited quota and no expiry, so a
  // user who never opened the console still gets a usable key here.
  const createToken = async () => {
    if (isWriting || !account) return
    const endpoint = selectedEndpoint
    const isCurrent = startOperation(endpoint, 'createToken')
    try {
      const { account: refreshed } = await echoflowApi.createToken(endpoint)
      if (!isCurrent()) return
      storeAccount(endpoint, refreshed)
      setLineFeedback(endpoint, { notice: t('echoflowApiOfficialLogin.tokenCreated') })
    } catch (caught) {
      if (isCurrent()) setLineFeedback(endpoint, { error: withReason(t('echoflowApiOfficialLogin.createTokenFailed'), caught) })
    } finally {
      if (isCurrent()) setLineFeedback(endpoint, { busy: undefined })
    }
  }

  const openConsole = () => {
    void getDesktopHost().shell.open(`${ECHOFLOW_BASE_URLS[selectedEndpoint]}/console/token`).catch(() => {})
  }

  const accountSummary = account
    ? [
        t('echoflowApiOfficialLogin.userIdSummary', { id: account.userId }),
        account.username,
        account.balance !== undefined && `${t('echoflowApiOfficialLogin.balance')} ${currency.format(account.balance)}`,
        account.refreshedAt ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(account.refreshedAt) : t('echoflowApiOfficialLogin.neverSynced'),
      ].filter(Boolean).join(' · ')
    : t('echoflowApiOfficialLogin.neverSynced')

  const connected = (endpoint: EchoFlowEndpoint) => isLive(accounts[endpoint]) || (endpoint === 'dedicated' && echoflowsihub?.loggedIn)
  const endpointSegments = (['main', 'dedicated'] as const).map((endpoint) => ({
    value: endpoint,
    label: (
      <span className="flex items-center gap-2">
        <span
          className={`h-2 w-2 rounded-full ${connected(endpoint) ? 'bg-[var(--color-success)]' : 'bg-[var(--color-text-tertiary)]'}`}
          aria-hidden="true"
        />
        {endpointLabels[endpoint]}
      </span>
    ),
  }))

  const credentialForm = (
        <div className="flex flex-wrap items-center gap-2">
          <input value={currentCredentials.userId} onChange={(event) => updateCredentials({ userId: event.target.value })} placeholder={t('echoflowApiOfficialLogin.userId')} aria-label={t('echoflowApiOfficialLogin.userId')} className="min-w-0 flex-1 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-tertiary)] focus:border-[var(--color-brand)] focus:outline-none" />
          <div className="relative min-w-0 flex-1">
            <input type={showManagementToken ? 'text' : 'password'} value={currentCredentials.managementToken} onChange={(event) => updateCredentials({ managementToken: event.target.value })} placeholder={t('echoflowApiOfficialLogin.managementToken')} aria-label={t('echoflowApiOfficialLogin.managementToken')} className="w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 pr-10 text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-tertiary)] focus:border-[var(--color-brand)] focus:outline-none" />
            <button type="button" onClick={() => setShowManagementToken((current) => !current)} className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--color-text-tertiary)] transition-colors hover:text-[var(--color-text-secondary)]" aria-label={showManagementToken ? t('echoflowApiOfficialLogin.hideManagementToken') : t('echoflowApiOfficialLogin.showManagementToken')}>
              {showManagementToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {/* The primitive's DISABLED_FILL keeps the label legible on a solid
              ink button; `disabled:opacity-50` washed both out to 2.34:1. */}
          <Button
            variant="primary"
            size="md"
            className="shrink-0"
            onClick={() => void saveAccount()}
            loading={busy === 'bind'}
            disabled={isWriting || !currentCredentials.userId.trim() || !currentCredentials.managementToken.trim()}
          >
            {account ? t('echoflowApiOfficialLogin.updateToken') : t('echoflowApiOfficialLogin.bindAccount', { endpoint: endpointLabels[selectedEndpoint] })}
          </Button>
          {account && (
            <Button variant="secondary" size="md" className="shrink-0" onClick={() => setCredentialEditor(null)}>
              {t('echoflowApiOfficialLogin.cancel')}
            </Button>
          )}
        </div>
  )

  const loginHost = loginPaneHost?.current
  const loginPane = login && (
    <section
      aria-labelledby={loginTitleId}
      className={loginHost ? 'absolute inset-0 flex overflow-hidden bg-[var(--color-surface)]' : 'flex min-h-0 flex-1'}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        cancelLogin()
      }}
    >
      <div className="mx-auto flex min-w-0 w-full max-w-[1120px] flex-col gap-4 px-10 pt-9 pb-4">
        <SettingsPageHeader
          titleId={loginTitleId}
          title={login.echoflowsihub ? t('echoflowsihub.signIn') : t('echoflowApiOfficialLogin.signIn')}
          description={endpointLabels[login.endpoint]}
          action={<Button ref={cancelButtonRef} variant="secondary" size="base" onClick={cancelLogin}>{t('echoflowApiOfficialLogin.cancel')}</Button>}
        />
        <div ref={placeholderRef} data-testid="echoflow-login-placeholder" className="flex min-h-0 flex-1 items-center justify-center bg-[var(--color-surface-container-low)]">
          <Spinner label={t('common.loading')} />
        </div>
      </div>
    </section>
  )

  return (<>
    <div className={login && !loginHost ? 'hidden' : 'flex flex-col gap-3'} aria-hidden={login && !loginHost ? true : undefined}>
      {/* `tablist`, not the default `radiogroup`: switching endpoints swaps the
          whole panel below it — summary, credential fields, and token list are
          per-endpoint — so a screen reader should announce a tab with a
          panel, not a selected value in a set. */}
      <SegmentedControl
        items={endpointSegments}
        value={selectedEndpoint}
        onChange={(endpoint) => {
          setSelectedEndpoint(endpoint)
          setShowManagementToken(false)
        }}
        label={t('echoflowApiOfficialLogin.endpointSwitch')}
        as="tablist"
        appearance="raised"
        size="sm"
        layout="fill"
      />
      <p className="text-xs text-[var(--color-text-tertiary)]">{t('echoflowApiOfficialLogin.endpointHint')}</p>

      {canSignIn && selectedEndpoint === 'dedicated' && (
        <div className="flex flex-wrap items-center gap-2">
          <Button ref={echoflowsihubButton} size="md" onClick={() => signIn(true)} disabled={isWriting}>
            {t('echoflowsihub.signIn')}
          </Button>
          {echoflowsihub?.loggedIn && (
            <>
              <span className="text-sm text-[var(--color-text-secondary)]" role="status">
                {echoflowsihub.name || echoflowsihub.subject}
              </span>
              <Button variant="secondary" size="sm" onClick={() => void logoutEchoFlowSiHub()} disabled={isWriting} loading={busy === 'echoflowsihubLogout'}>
                {t('echoflowsihub.logout')}
              </Button>
            </>
          )}
        </div>
      )}

      {credentialEditor === selectedEndpoint ? (
        credentialForm
      ) : account ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 text-sm text-[var(--color-text-secondary)]">{accountSummary}</div>
            <div className="flex shrink-0 items-center gap-2">
              {canSignIn && (
                <Button ref={signInButtonRef} variant={selectedEndpoint === 'dedicated' ? 'secondary' : 'primary'} size="sm" onClick={() => signIn()} disabled={isWriting}>
                  {t('echoflowApiOfficialLogin.signIn')}
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={() => setCredentialEditor(selectedEndpoint)}>
                {t('echoflowApiOfficialLogin.updateToken')}
              </Button>
              {account.live !== false && (
                <Button variant="secondary" size="sm" icon={<RefreshCw className="h-4 w-4" />} onClick={refreshAccount} disabled={isWriting} loading={busy === 'refresh'}>
                  {t('echoflowApiOfficialLogin.refresh')}
                </Button>
              )}
              <Button variant="secondary" size="sm" icon={<Unlink className="h-4 w-4" />} onClick={() => void disconnectAccount()} disabled={isWriting} loading={busy === 'disconnect'}>
                {t('echoflowApiOfficialLogin.unbind')}
              </Button>
            </div>
          </div>
          {account.live === false && (
            <p className="text-xs text-[var(--color-text-tertiary)]">{t('echoflowApiOfficialLogin.needsRelogin')}</p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {canSignIn && (
              <Button ref={signInButtonRef} variant={selectedEndpoint === 'dedicated' ? 'secondary' : 'primary'} size="md" onClick={() => signIn()} disabled={isWriting}>
                {t('echoflowApiOfficialLogin.signIn')}
              </Button>
            )}
            {/* Reachable before sign-in too: this is where a new account is
                registered, so the link cannot wait for an account to exist. */}
            <Button variant="secondary" size="md" icon={<ExternalLink className="h-4 w-4" />} onClick={openConsole}>
              {t('echoflowApiOfficialLogin.openConsole')}
            </Button>
          </div>
          <details>
            <summary className="w-fit cursor-pointer text-xs text-[var(--color-text-secondary)]">
              {t('echoflowApiOfficialLogin.manualBind')}
            </summary>
            <div className="mt-2">{credentialForm}</div>
          </details>
        </div>
      )}

      {/* Feedback sits between the action that produced it and the token list,
          not at the bottom of the card where the failing button is off-screen. */}
      {[loadError, error].map((message) => message && (
        <p
          key={message}
          role="alert"
          className="rounded-[var(--radius-md)] bg-[var(--color-error-container)] px-3 py-2 text-[13px] text-[var(--color-on-error-container)]"
        >
          {message}
        </p>
      ))}
      {notice && (
        <p role="status" className="rounded-[var(--radius-md)] bg-[var(--color-surface-container-high)] px-3 py-2 text-[13px] text-[var(--color-text-secondary)]">
          {notice}
        </p>
      )}

      {account && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-baseline gap-2">
              <div className="text-sm font-medium text-[var(--color-text-primary)]">{t('echoflowApiOfficialLogin.callTokens')}</div>
              <div className="text-xs text-[var(--color-text-tertiary)]">{t('echoflowApiOfficialLogin.callTokensHint')}</div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {account.live !== false && (
                <Button variant="secondary" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => void createToken()} disabled={isWriting} loading={busy === 'createToken'}>
                  {t('echoflowApiOfficialLogin.createToken')}
                </Button>
              )}
              <Button variant="secondary" size="sm" icon={<ExternalLink className="h-4 w-4" />} onClick={openConsole}>
                {t('echoflowApiOfficialLogin.openConsole')}
              </Button>
            </div>
          </div>

          {tokenOptions.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {tokenOptions.map((token) => {
                const alreadyAdded = endpointProviders.some((p) =>
                  p.credentialSource?.kind === 'echoflow-token' &&
                  p.credentialSource.endpoint === selectedEndpoint &&
                  p.credentialSource.tokenId === token.id,
                )
                return (
                  <button
                    key={token.id}
                    type="button"
                    onClick={() => {
                      if (alreadyAdded) return
                      onAddFromToken({
                        endpoint: selectedEndpoint,
                        tokenId: token.id,
                        tokenName: token.name,
                        keyPreview: token.keyPreview,
                        remainQuota: token.remainQuota,
                        unlimitedQuota: token.unlimitedQuota,
                      })
                    }}
                    disabled={alreadyAdded}
                    className={`flex items-center gap-2.5 rounded-[var(--radius-md)] border px-3 py-2 text-left transition-colors ${
                      alreadyAdded
                        ? 'cursor-not-allowed border-[var(--color-border)] bg-[var(--color-surface-container-lowest)]'
                        : 'border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] hover:border-[var(--color-brand)] hover:bg-[var(--color-surface-hover)]'
                    }`}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="truncate text-sm text-[var(--color-text-primary)]">{token.name}</span>
                      <span className="shrink-0 font-mono text-xs text-[var(--color-text-tertiary)]">{token.keyPreview}</span>
                      {token.status && <span className="shrink-0 text-xs text-[var(--color-text-tertiary)]">{token.status}</span>}
                      {(token.unlimitedQuota || token.remainQuota !== undefined) && <span className="shrink-0 text-xs text-[var(--color-text-secondary)]">{token.unlimitedQuota ? t('echoflowApiOfficialLogin.unlimitedQuota') : currency.format(token.remainQuota!)}</span>}
                    </span>
                    {alreadyAdded ? (
                      <span className="shrink-0 text-xs text-[var(--color-text-tertiary)]">{t('echoflowApiOfficialLogin.added')}</span>
                    ) : (
                      <CirclePlus size={18} strokeWidth={1.75} className="shrink-0 text-[var(--color-brand)]" aria-hidden="true" />
                    )}
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="text-xs text-[var(--color-text-tertiary)]">{t('echoflowApiOfficialLogin.noTokens')}</p>
          )}
        </div>
      )}
    </div>
    {loginPane && (loginHost ? createPortal(loginPane, loginHost) : loginPane)}
  </>)
}
