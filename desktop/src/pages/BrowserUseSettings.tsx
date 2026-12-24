import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { BrowserKind, BrowserStatus } from '../../../src/server/services/browserUseService'
import { api } from '@/api/client'
import { SettingsGroup, SettingsPageHeader, SettingsRow, SettingsSection, SettingsSwitchRow } from '@/components/settings/SettingsSection'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorState } from '@/components/ui/ErrorState'
import { IconButton } from '@/components/ui/IconButton'
import { LoadingState } from '@/components/ui/LoadingState'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useTranslation } from '@/i18n'

const path = '/api/browser-use'

export function BrowserUseSettings() {
  const t = useTranslation()
  const [status, setStatus] = useState<BrowserStatus>()
  const [confirm, setConfirm] = useState<BrowserKind>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const request = useRef(0)
  const run = useCallback(async (operation: () => Promise<BrowserStatus>) => {
    const id = ++request.current
    setBusy(true)
    setFailed(false)
    try {
      const current = await operation()
      if (request.current === id) setStatus(current)
    } catch {
      if (request.current === id) setFailed(true)
    } finally {
      if (request.current === id) {
        setBusy(false)
        setConfirm(undefined)
      }
    }
  }, [])
  const load = useCallback(() => run(() => api.get<BrowserStatus>(path)), [run])
  useEffect(() => {
    void load()
    return () => { request.current++ }
  }, [load])

  const save = (enabled: boolean, driver: BrowserKind) => {
    if (!status || busy) return
    if (enabled && confirm !== driver) return setConfirm(driver)
    return run(() => api.put<BrowserStatus>(path, {
      enabled, driver, revision: status.revision, confirmed: enabled && confirm === driver,
    }))
  }
  const label = (driver: BrowserKind) => t(driver === 'system' ? 'workspace.browser.use.system' : 'workspace.browser.use.builtin')
  const chosen = status?.driver ?? 'builtin'
  const hint = chosen === 'builtin' ? 'settings.browserUse.workspace'
    : status?.headless ? 'settings.browserUse.headless' : 'settings.browserUse.profile'

  return (
    <div className="min-w-0">
      <SettingsPageHeader title={t('settings.browserUse.title')} description={t('settings.browserUse.description')}
        action={<IconButton label={t('common.retry')} disabled={busy} onClick={() => void load()}
          icon={<RefreshCw size={16} strokeWidth={1.75} aria-hidden />} />} />
      {failed && (
        <ErrorState size="sm" title={t('settings.browserUse.error')} onRetry={() => void load()} retryLabel={t('common.retry')} />
      )}
      {!status && busy && <LoadingState label={t('common.loading')} />}
      {status && (
        <SettingsSection title={t('settings.browserUse.target')}>
          <SettingsGroup>
            <SettingsSwitchRow title={t('settings.browserUse.enable')} description={t('settings.browserUse.scope')}
              disabled={busy || (!status.enabled && !status.available[chosen])}
              checked={status.enabled} onChange={enabled => void save(enabled, chosen)} />
            <SettingsRow title={label(chosen)} description={status.available[chosen] ? t(hint) : t('settings.browserUse.unavailable')}>
              <SegmentedControl<BrowserKind> label={t('settings.browserUse.target')} value={chosen}
                onChange={driver => { if (driver !== chosen) void save(status.enabled, driver) }}
                items={(['builtin', 'system'] as const).map(driver => ({
                  value: driver, label: label(driver), disabled: busy || !status.available[driver],
                  title: !status.available[driver] ? t('settings.browserUse.unavailable') : undefined,
                }))} />
            </SettingsRow>
          </SettingsGroup>
        </SettingsSection>
      )}
      <ConfirmDialog open={!!confirm} loading={busy} onClose={() => setConfirm(undefined)}
        title={t('settings.browserUse.consent', { browser: label(confirm ?? chosen) })}
        body={t('settings.browserUse.access')} confirmLabel={t('common.enable')} cancelLabel={t('common.cancel')}
        confirmVariant="primary" onConfirm={() => confirm && save(true, confirm)} />
    </div>
  )
}
