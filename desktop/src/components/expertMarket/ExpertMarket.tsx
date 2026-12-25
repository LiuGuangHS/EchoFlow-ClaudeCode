import { useEffect, useState } from 'react'
import { Users } from 'lucide-react'
import { useTranslation } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { useExpertMarketStore, selectFilteredExperts } from '@/stores/expertMarketStore'
import type { ExpertCatalogItem } from '@/api/expertMarket'
import { EXTENSION_CARD_GRID, EXTENSION_PAGE_COLUMN } from '@/components/market/pageLayout'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { SearchField } from '@/components/ui/SearchField'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { ExpertAvatar } from './ExpertAvatar'
import { ExpertDetailModal } from './ExpertDetailModal'

export function ExpertMarket() {
  const t = useTranslation()
  const locale = useSettingsStore(state => state.locale)
  const isZh = locale === 'zh' || locale === 'zh-TW'
  const store = useExpertMarketStore()
  const [detailSlug, setDetailSlug] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ slug: string; message: string; status?: number } | null>(null)
  const [installConfirmSlug, setInstallConfirmSlug] = useState<string | null>(null)

  useEffect(() => {
    if (store.items.length === 0) void store.fetchCatalog()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const filtered = selectFilteredExperts(store, isZh)
  const itemBySlug = new Map(store.items.map(item => [item.slug, item]))

  const handleUse = (expert: ExpertCatalogItem, prompt: string) => {
    setDetailSlug(null)
    useUIStore.getState().requestExpertLaunch({
      agentType: expert.slug,
      prompt: prompt || (isZh ? expert.openingPrompts[0] : expert.openingPromptsEn[0]) || expert.slug,
      displayName: isZh ? expert.name : expert.nameEn || expert.name,
    })
  }

  const handleInstall = async (item: ExpertCatalogItem, overwrite = false) => {
    setActionError(null)
    try {
      await store.installExpert(item.slug, overwrite)
      setInstallConfirmSlug(null)
    } catch (err) {
      const candidate = err as { message?: string; status?: number; body?: { error?: string } }
      if (candidate?.status === 409 && candidate?.body?.error === 'EXPERT_ALREADY_INSTALLED') {
        setInstallConfirmSlug(item.slug)
        return
      }
      setInstallConfirmSlug(null)
      setActionError({ slug: item.slug, message: candidate?.message || String(err), status: candidate?.status })
    }
  }

  return (
    <div className={`${EXTENSION_PAGE_COLUMN} flex-1 space-y-6 overflow-y-auto py-6`}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-[240px] flex-1">
            <SearchField
              value={store.search}
              onChange={store.setSearch}
              label={t('expertMarket.searchLabel')}
              placeholder={t('expertMarket.searchPlaceholder')}
              clearable
              clearLabel={t('expertMarket.clearSearch')}
            />
          </div>
          <SegmentedControl
            label={t('expertMarket.kindFilterLabel')}
            value={store.kind}
            onChange={store.setKind}
            items={[
              { value: 'all', label: t('expertMarket.kindAll') },
              { value: 'single', label: t('expertMarket.kindSingle') },
              { value: 'team', label: t('expertMarket.kindTeam') },
            ]}
          />
        </div>

        {store.categories.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('expertMarket.categoriesLabel')}>
            <button
              type="button"
              onClick={() => store.setCategoryId(null)}
              aria-pressed={store.categoryId === null}
              className={`rounded-[var(--radius-lg)] px-3 py-1 text-xs focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${store.categoryId === null ? 'bg-[var(--color-brand-soft)] text-[var(--color-on-brand-soft)]' : 'bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]'}`}
            >
              {t('expertMarket.categoryAll')}
            </button>
            {store.categories.map(cat => (
              <button
                key={cat.id}
                type="button"
                onClick={() => store.setCategoryId(store.categoryId === cat.id ? null : cat.id)}
                aria-pressed={store.categoryId === cat.id}
                className={`rounded-[var(--radius-lg)] px-3 py-1 text-xs focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${store.categoryId === cat.id ? 'bg-[var(--color-brand-soft)] text-[var(--color-on-brand-soft)]' : 'bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]'}`}
              >
                {isZh ? cat.nameZh : cat.nameEn}
              </button>
            ))}
          </div>
        )}
      </div>

      {store.error && (
        <ErrorState
          title={store.errorStatus === 401 || store.errorCode === 'EXPERT_MARKET_AUTH_REQUIRED' ? t('expertMarket.authRequired') : t('expertMarket.loadFailed')}
          detail={store.error}
          onRetry={() => void store.fetchCatalog(true)}
          retryLabel={t('expertMarket.retry')}
        />
      )}

      {store.loading && store.items.length === 0 && <LoadingState label={t('expertMarket.loadingCatalog')} variant="block" />}

      {!store.loading && !store.error && store.items.length === 0 && (
        <EmptyState title={t('expertMarket.emptyCatalog')} description={t('expertMarket.emptyCatalogHint')} />
      )}

      {store.showcases.length > 0 && store.search === '' && store.categoryId === null && store.kind === 'all' && (
        <section className="space-y-3">
          <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">{t('expertMarket.showcasesTitle')}</h2>
          <div className="flex gap-3 overflow-x-auto pb-2">
            {store.showcases.map(showcase => {
              const chips = showcase.expertSlugs.slice(0, 3).map(slug => itemBySlug.get(slug)).filter((item): item is ExpertCatalogItem => Boolean(item))
              return (
                <Card key={showcase.id} className="flex w-[280px] shrink-0 flex-col gap-2 p-4" surface="container">
                  <div className="text-sm font-semibold text-[var(--color-text-primary)]">{isZh ? showcase.title : showcase.titleEn || showcase.title}</div>
                  {(isZh ? showcase.subtitle : showcase.subtitleEn || showcase.subtitle) && (
                    <p className="line-clamp-2 text-xs text-[var(--color-text-tertiary)]">{isZh ? showcase.subtitle : showcase.subtitleEn}</p>
                  )}
                  {chips.length > 0 && (
                    <div className="mt-auto flex flex-wrap gap-1.5 pt-1">
                      {chips.map(item => (
                        <button
                          key={item.slug}
                          type="button"
                          onClick={() => setDetailSlug(item.slug)}
                          className="rounded-[var(--radius-md)] border border-[var(--color-border)] px-2 py-0.5 text-xs text-[var(--color-text-primary)] hover:bg-[var(--color-surface-container-high)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                        >
                          {isZh ? item.name : item.nameEn || item.name}
                        </button>
                      ))}
                    </div>
                  )}
                </Card>
              )
            })}
          </div>
        </section>
      )}

      {!store.loading && store.items.length > 0 && (
        filtered.length === 0 ? (
          <EmptyState title={t('expertMarket.emptyFilter')} description={t('expertMarket.emptyFilterHint')} />
        ) : (
          <div className={EXTENSION_CARD_GRID}>
            {filtered.map((item) => {
              const name = isZh ? item.name : item.nameEn || item.name
              const description = isZh ? item.description : item.descriptionEn || item.description
              const tags = isZh ? item.tags : item.tagsEn
              const busy = store.installing.has(item.slug)
              const itemErr = actionError?.slug === item.slug ? actionError : null
              return (
                <Card key={item.slug} className="flex flex-col gap-3 p-4" surface="low">
                  <div className="flex items-start gap-3">
                    <ExpertAvatar iconUrl={item.iconUrl} name={name} slug={item.slug} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="truncate text-sm font-semibold text-[var(--color-text-primary)]">{name}</h3>
                        {item.kind === 'team' && (
                          <Badge tone="brand" size="xs">
                            <span className="inline-flex items-center gap-1">
                              <Users size={11} strokeWidth={1.75} aria-hidden="true" />
                              {t('expertMarket.teamBadge')}
                            </span>
                          </Badge>
                        )}
                        {item.installed && <Badge tone="success" size="xs">{t('expertMarket.installedBadge')}</Badge>}
                      </div>
                    </div>
                  </div>
                  <p className="line-clamp-2 min-h-[2.5rem] text-xs text-[var(--color-text-secondary)]">{description}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {tags.slice(0, 3).map(tag => <Badge key={tag} variant="outline" size="xs">{tag}</Badge>)}
                  </div>
                  {itemErr && (
                    <div role="alert" className="text-xs text-[var(--color-error)]">
                      {itemErr.status === 401 ? t('expertMarket.authRequired') : itemErr.message}
                    </div>
                  )}
                  {installConfirmSlug === item.slug ? (
                    <div className="space-y-2">
                      <p className="text-xs text-[var(--color-text-secondary)]">{t('expertMarket.overwritePrompt')}</p>
                      <div className="flex gap-2">
                        <Button size="sm" variant="primary" onClick={() => void handleInstall(item, true)}>{t('expertMarket.confirmOverwrite')}</Button>
                        <Button size="sm" variant="secondary" onClick={() => setInstallConfirmSlug(null)}>{t('expertMarket.cancel')}</Button>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                      {item.installed ? (
                        <>
                          <Button size="sm" variant="primary" onClick={() => handleUse(item, '')} disabled={busy}>
                            {t('expertMarket.useExpert')}
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => setDetailSlug(item.slug)}>
                            {t('expertMarket.details')}
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button size="sm" variant="primary" onClick={() => void handleInstall(item)} loading={busy}>
                            {busy ? t('expertMarket.installing') : t('expertMarket.install')}
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => setDetailSlug(item.slug)}>
                            {t('expertMarket.details')}
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </Card>
              )
            })}
          </div>
        )
      )}

      <ExpertDetailModal slug={detailSlug} onClose={() => setDetailSlug(null)} onUse={handleUse} />
    </div>
  )
}
