import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { providersApi } from '@/api/providers'
import { Button } from '@/components/ui/Button'
import { useTranslation } from '@/i18n'
import type { ProviderQuota, ProviderWallet, QuotaProviderId } from '@/types/provider'

function walletAmounts(wallets: ProviderWallet[]) {
  return wallets.map(wallet => new Intl.NumberFormat(undefined, {
    style: 'currency', currency: wallet.currency, currencyDisplay: 'code', maximumFractionDigits: 8,
  }).format(Number(wallet.balance))).join(' · ')
}

export function OfficialProviderQuota({ providerId }: { providerId: QuotaProviderId }) {
  const t = useTranslation()
  const [quota, setQuota] = useState<ProviderQuota>()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const generation = useRef(0)
  const load = useCallback(async (refresh: boolean) => {
    const current = ++generation.current
    setLoading(true)
    try {
      const result = await providersApi.quota(providerId, refresh)
      if (generation.current !== current) return
      setQuota(result)
      setFailed(result.status === 'unavailable' || result.status === 'unauthorized')
    } catch {
      if (generation.current === current) setFailed(true)
    } finally {
      if (generation.current === current) setLoading(false)
    }
  }, [providerId])

  useEffect(() => {
    void load(false)
    return () => { generation.current++ }
  }, [load])

  if (quota?.signedIn === false) return null
  const period = quota?.windows[0]
  const balance = quota?.balance
  return (
    <div className="mb-3 flex flex-wrap items-center gap-3 border-b border-[var(--color-border)] pb-3">
      <div aria-live="polite" className="min-w-0 flex-1 space-y-1 text-xs text-[var(--color-text-secondary)]">
        {quota?.planLabel && <p className="font-medium">{quota.planLabel}</p>}
        {period && <>
          <p>{t('settings.providers.quotaRemaining', { percent: Number(period.remainingPercent.toFixed(2)) })}</p>
          <p>{t('settings.providers.quotaReset', { time: new Date(period.resetsAt).toLocaleString() })}</p>
        </>}
        {quota?.onDemandCapCents !== undefined && (
          <p>{t('settings.providers.quotaCap', {
            amount: walletAmounts([{ currency: 'USD', balance: String(quota.onDemandCapCents / 100) }]),
          })}</p>
        )}
        {quota?.noticeCode === 'grok_team_no_personal_quota' && <p>{t('settings.providers.quotaTeam')}</p>}
        {balance && <>
          <p>{t('settings.providers.quotaBalance')} · {walletAmounts(balance.normalWallets) || '—'}</p>
          {balance.bonusWallets.length > 0 && <p>{t('settings.providers.quotaBonus')} · {walletAmounts(balance.bonusWallets)}</p>}
        </>}
        {quota?.rateLimitedUntil && <p>{t('settings.providers.quotaRateLimited', {
          time: new Date(quota.rateLimitedUntil).toLocaleString(),
        })}</p>}
        {failed && <p className="text-[var(--color-error)]">{t('settings.providers.quotaUnavailable')}</p>}
        {(failed || quota?.rateLimitedUntil) && quota?.fetchedAt && (
          <p>{t('session.lastUpdated', { time: new Date(quota.fetchedAt).toLocaleString() })}</p>
        )}
      </div>
      <Button variant="secondary" size="sm" loading={loading} icon={<RefreshCw size={14} aria-hidden="true" />}
        onClick={() => void load(true)}>
        {t('settings.providers.quotaRefresh')}
      </Button>
    </div>
  )
}
