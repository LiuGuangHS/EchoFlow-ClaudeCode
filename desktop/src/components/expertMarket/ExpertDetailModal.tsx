import { useEffect, useState } from 'react'
import { useTranslation } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { useExpertMarketStore } from '@/stores/expertMarketStore'
import type { ExpertCatalogItem } from '@/api/expertMarket'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { LoadingState } from '@/components/ui/LoadingState'
import { ErrorState } from '@/components/ui/ErrorState'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ExpertAvatar } from './ExpertAvatar'

type Props = {
  slug: string | null
  onClose: () => void
  onUse: (expert: ExpertCatalogItem, prompt: string) => void
}

export function ExpertDetailModal({ slug, onClose, onUse }: Props) {
  const t = useTranslation()
  const locale = useSettingsStore(state => state.locale)
  const isZh = locale === 'zh' || locale === 'zh-TW'
  const items = useExpertMarketStore(state => state.items)
  const details = useExpertMarketStore(state => state.details)
  const detailLoading = useExpertMarketStore(state => state.detailLoading)
  const installing = useExpertMarketStore(state => state.installing)
  const fetchDetail = useExpertMarketStore(state => state.fetchDetail)
  const installExpert = useExpertMarketStore(state => state.installExpert)
  const uninstallExpert = useExpertMarketStore(state => state.uninstallExpert)

  const [error, setError] = useState<{ message: string; status?: number; agentNames?: string[]; code?: string | null } | null>(null)
  const [confirmUninstall, setConfirmUninstall] = useState(false)
  const [selectedPrompt, setSelectedPrompt] = useState<string>('')

  useEffect(() => {
    setError(null)
    setSelectedPrompt('')
    if (slug) void fetchDetail(slug)
  }, [slug, fetchDetail])

  const item = slug ? items.find(entry => entry.slug === slug) ?? details[slug]?.expert : undefined
  if (!slug || !item) return null

  const detail = details[slug]?.detail
  const busy = installing.has(slug)
  const prompts = detail?.prompts.length
    ? detail.prompts
    : (isZh ? item.openingPrompts : item.openingPromptsEn).length
      ? (isZh ? item.openingPrompts : item.openingPromptsEn)
      : []
  const name = isZh ? item.name : item.nameEn || item.name
  const description = isZh ? item.description : item.descriptionEn || item.description
  const tags = isZh ? item.tags : item.tagsEn

  const handleInstall = async (overwrite = false) => {
    setError(null)
    try {
      await installExpert(slug, overwrite)
    } catch (err) {
      const candidate = err as { message?: string; status?: number; body?: { agentNames?: string[]; error?: string } }
      setError({
        message: candidate?.message || String(err),
        status: candidate?.status,
        agentNames: candidate?.body?.agentNames,
        code: candidate?.body?.error ?? null,
      })
    }
  }

  return (
    <Modal
      open={Boolean(slug)}
      onClose={onClose}
      width={680}
      title={name}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            {item.installed && (
              <Button variant="danger-ghost" size="base" onClick={() => setConfirmUninstall(true)} disabled={busy}>
                {t('expertMarket.uninstall')}
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {item.installed ? (
              <>
                <Button variant="secondary" size="base" onClick={() => void handleInstall(true)} loading={busy}>
                  {t('expertMarket.reinstallOrUpdate')}
                </Button>
                <Button variant="primary" size="base" onClick={() => onUse(item, selectedPrompt || prompts[0] || '')} disabled={busy}>
                  {t('expertMarket.useExpert')}
                </Button>
              </>
            ) : (
              <Button variant="primary" size="base" onClick={() => void handleInstall(false)} loading={busy}>
                {busy ? t('expertMarket.installing') : t('expertMarket.install')}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="flex items-start gap-3">
          <ExpertAvatar iconUrl={item.iconUrl} name={name} slug={item.slug} size={48} />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {item.kind === 'team' && <Badge tone="brand">{t('expertMarket.teamBadge')}</Badge>}
              {item.installed && <Badge tone="success">{t('expertMarket.installedBadge')}</Badge>}
              <span className="text-xs text-[var(--color-text-tertiary)]">v{item.version}</span>
            </div>
            <p className="text-sm text-[var(--color-text-secondary)]">{description}</p>
            <div className="flex flex-wrap gap-1.5">
              {tags.map(tag => <Badge key={tag} variant="outline" size="sm">{tag}</Badge>)}
            </div>
          </div>
        </div>

        {item.kind === 'team' && (
          <p className="text-xs text-[var(--color-text-secondary)]">{t('expertMarket.teamInstallHint')}</p>
        )}
        {detail?.bundledSkills && detail.bundledSkills.length > 0 && (
          <div>
            <h4 className="mb-1.5 text-xs font-semibold text-[var(--color-text-primary)]">{t('expertMarket.bundledSkills')}</h4>
            <div className="flex flex-wrap gap-1.5">
              {detail.bundledSkills.map(skill => <Badge key={skill} size="sm">{skill}</Badge>)}
            </div>
          </div>
        )}

        {prompts.length > 0 && (
          <div>
            <h4 className="mb-2 text-xs font-semibold text-[var(--color-text-primary)]">{t('expertMarket.openingPrompts')}</h4>
            <div className="space-y-1.5">
              {prompts.map(prompt => (
                <button
                  key={prompt}
                  type="button"
                  aria-pressed={selectedPrompt === prompt}
                  onClick={() => setSelectedPrompt(prompt)}
                  className={`w-full rounded-[var(--radius-md)] border px-3 py-2 text-left text-xs text-[var(--color-text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
                    selectedPrompt === prompt
                      ? 'border-[var(--color-brand)] bg-[var(--color-brand-soft)]'
                      : 'border-[var(--color-border)] bg-[var(--color-surface)]'
                  }`}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {detailLoading.has(slug) && !detail && <LoadingState variant="inline" size="sm" label={t('expertMarket.loadingDetail')} />}

        {error && (
          <div className="space-y-2">
            <ErrorState
              title={error.status === 401 || error.code === 'EXPERT_MARKET_AUTH_REQUIRED' ? t('expertMarket.authRequired') : t('expertMarket.actionFailed')}
              detail={error.message}
            />
            {error.agentNames && error.agentNames.length > 0 && (
              <div className="text-xs text-[var(--color-text-secondary)]">
                <span>{t('expertMarket.conflictAgents')}</span>
                {error.agentNames.join(', ')}
              </div>
            )}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirmUninstall}
        onClose={() => setConfirmUninstall(false)}
        onConfirm={async () => {
          setConfirmUninstall(false)
          await uninstallExpert(slug)
        }}
        title={t('expertMarket.uninstallConfirmTitle')}
        body={t('expertMarket.uninstallConfirmBody')}
        confirmLabel={t('expertMarket.uninstall')}
        cancelLabel={t('expertMarket.cancel')}
      />
    </Modal>
  )
}
