import { useCallback, useEffect, useMemo, useState } from 'react'
import { Cable } from 'lucide-react'
import { mainStationExtApi, type ConnectorCatalogItem } from '@/api/mainStationExt'
import { ApiError } from '@/api/client'
import { useTranslation, type TranslationKey } from '@/i18n'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { Input } from '@/components/ui/Input'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { SearchField } from '@/components/ui/SearchField'
import { cx } from '@/lib/cx'
import { EXTENSION_PAGE_COLUMN } from '@/components/market/pageLayout'

const ERROR_KEY_MAP: Record<string, TranslationKey> = {
  MAIN_STATION_AUTH_REQUIRED: 'mainStationExt.authRequired',
  CONNECTOR_TOKEN_REQUIRED: 'mainStationExt.tokenRequired',
  CONNECTOR_OAUTH_UNSUPPORTED: 'mainStationExt.oauthHint',
  CONNECTOR_MCP_CONFLICT: 'mainStationExt.installConflict',
  CONNECTOR_COMMAND_UNAVAILABLE: 'mainStationExt.commandUnavailable',
  desktop_only: 'mainStationExt.desktopOnly',
}

function apiErrorCode(error: unknown): string {
  if (error instanceof ApiError && error.body && typeof error.body === 'object' && 'error' in error.body) {
    return String((error.body as { error: unknown }).error)
  }
  return ''
}

export function ConnectorMarket() {
  const t = useTranslation()
  const locale = useSettingsStore(state => state.locale)
  const addToast = useUIStore(state => state.addToast)
  const [items, setItems] = useState<ConnectorCatalogItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [installingSlug, setInstallingSlug] = useState<string | null>(null)
  const [tokenTarget, setTokenTarget] = useState<ConnectorCatalogItem | null>(null)
  const [tokenInput, setTokenInput] = useState('')
  const [modalError, setModalError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const result = await mainStationExtApi.listConnectors()
      setItems(result.items ?? [])
    } catch (error) {
      const code = apiErrorCode(error)
      setLoadError(code in ERROR_KEY_MAP ? t(ERROR_KEY_MAP[code]!) : t('mainStationExt.loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => { void load() }, [load])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return items
    return items.filter(item =>
      [item.name, item.nameEn, item.description, item.descriptionEn, item.slug]
        .some(value => value?.toLowerCase().includes(needle)))
  }, [items, query])

  const performInstall = async (item: ConnectorCatalogItem, tokenValue?: string) => {
    setInstallingSlug(item.slug)
    setModalError(null)
    try {
      const result = await mainStationExtApi.installConnector(item.slug, tokenValue ? { tokenValue } : {})
      setTokenTarget(null)
      setTokenInput('')
      addToast({
        type: 'success',
        message: t('mainStationExt.installSuccess', { name: result.mcpName }),
      })
    } catch (error) {
      const code = apiErrorCode(error)
      const message = code === 'CONNECTOR_COMMAND_UNAVAILABLE'
        ? t('mainStationExt.commandUnavailable')
        : code in ERROR_KEY_MAP
          ? t(ERROR_KEY_MAP[code]!)
          : t('mainStationExt.installFailed', { message: error instanceof Error ? error.message : String(error) })
      if (tokenTarget) setModalError(message)
      else addToast({ type: 'error', message })
    } finally {
      setInstallingSlug(null)
    }
  }

  const handleInstallClick = (item: ConnectorCatalogItem) => {
    void (async () => {
      setModalError(null)
      setTokenInput('')
      try {
        const detail = await mainStationExtApi.getConnector(item.slug)
        if (detail.authMode === 'oauth' || detail.requiresOAuth) {
          addToast({ type: 'info', message: t('mainStationExt.oauthHint') })
          return
        }
        if (detail.authMode === 'token' || detail.requiresToken) {
          setTokenTarget({ ...item, name: detail.name || item.name })
          return
        }
        await performInstall(item)
      } catch (error) {
        const code = apiErrorCode(error)
        addToast({
          type: 'error',
          message: code in ERROR_KEY_MAP ? t(ERROR_KEY_MAP[code]!) : t('mainStationExt.detailFailed'),
        })
      }
    })()
  }

  const localizedName = (item: ConnectorCatalogItem) =>
    locale === 'zh' || locale === 'zh-TW' ? item.name : item.nameEn || item.name
  const localizedDescription = (item: ConnectorCatalogItem) =>
    locale === 'zh' || locale === 'zh-TW' ? item.description : item.descriptionEn || item.description

  return (
    <div className={cx(EXTENSION_PAGE_COLUMN, 'flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto py-5')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-[13px] leading-5 text-[var(--color-text-tertiary)]">{t('mainStationExt.connectorsSubtitle')}</p>
        <SearchField
          label={t('mainStationExt.searchConnectors')}
          clearLabel={t('mainStationExt.clearSearch')}
          clearable
          value={query}
          onChange={setQuery}
          placeholder={t('mainStationExt.searchConnectorsPlaceholder')}
          containerClassName="w-72"
        />
      </div>
      {loading ? <LoadingState label={t('mainStationExt.loadingConnectors')} variant="block" /> : null}
      {!loading && loadError ? (
        <EmptyState title={loadError} action={{ label: t('mainStationExt.retry'), onClick: () => void load(), variant: 'secondary' }} />
      ) : null}
      {!loading && !loadError && filtered.length === 0 ? (
        <EmptyState title={t('mainStationExt.noConnectors')} />
      ) : null}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {filtered.map(item => (
          <Card key={item.slug} padding="md" radius="lg" className="flex flex-col justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-surface-container-high)] text-[var(--color-text-secondary)]">
                <Cable size={18} strokeWidth={1.75} aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[15px] font-semibold text-[var(--color-text-primary)]">{localizedName(item)}</h3>
                  <Badge tone="neutral" size="sm">
                    {item.version ? `v${item.version}` : t('mainStationExt.mcp')}
                  </Badge>
                </div>
                <p className="mt-1 line-clamp-2 text-[13px] leading-5 text-[var(--color-text-secondary)]">
                  {localizedDescription(item) || item.slug}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-mono text-xs text-[var(--color-text-tertiary)]">{item.slug}</span>
              <Button
                size="sm"
                variant="primary"
                loading={installingSlug === item.slug}
                onClick={() => handleInstallClick(item)}
              >
                {t('mainStationExt.install')}
              </Button>
            </div>
          </Card>
        ))}
      </div>

      <Modal
        open={tokenTarget !== null}
        onClose={() => { if (!installingSlug) setTokenTarget(null) }}
        title={tokenTarget ? t('mainStationExt.tokenDialogTitle', { name: localizedName(tokenTarget) }) : t('mainStationExt.install')}
        footer={(
          <>
            <Button variant="secondary" disabled={!!installingSlug} onClick={() => setTokenTarget(null)}>
              {t('mainStationExt.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={!!installingSlug}
              disabled={!tokenInput.trim()}
              onClick={() => { if (tokenTarget) void performInstall(tokenTarget, tokenInput.trim()) }}
            >
              {t('mainStationExt.confirmInstall')}
            </Button>
          </>
        )}
      >
        <div className="flex flex-col gap-3">
          <Input
            type="password"
            label={t('mainStationExt.tokenLabel')}
            value={tokenInput}
            onChange={event => setTokenInput(event.target.value)}
            placeholder={t('mainStationExt.tokenPlaceholder')}
            error={modalError ?? undefined}
          />
          <p className="text-xs leading-5 text-[var(--color-warning)]">{t('mainStationExt.tokenStorageWarning')}</p>
          <p className="text-xs leading-5 text-[var(--color-text-tertiary)]">{t('mainStationExt.userScopeNote')}</p>
        </div>
      </Modal>
    </div>
  )
}
