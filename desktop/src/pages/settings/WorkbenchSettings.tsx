import { useEffect, useState } from 'react'
import { SettingsRow, SettingsSwitchRow } from '@/components/settings/SettingsSection'
import { Button } from '@/components/ui/Button'
import { SelectField } from '@/components/ui/SelectField'
import { getDesktopHost, type DesktopLaunchAtLogin } from '@/lib/desktopHost'
import { useTranslation } from '@/i18n'
import { playCompletionSound } from '@/lib/completionSound'
import { useWorkbenchPreferences, setWorkbenchPreference } from '@/stores/workbenchPreferences'

function LaunchSettings() {
  const t = useTranslation()
  const { runtime } = getDesktopHost()
  const [value, setValue] = useState<DesktopLaunchAtLogin | null>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!runtime?.getLaunchAtLogin || !runtime.setLaunchAtLogin) return
    let current = true
    void runtime.getLaunchAtLogin().then(result => {
      if (current) setValue(result)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [runtime])

  async function change(next: DesktopLaunchAtLogin) {
    if (pending || !runtime.setLaunchAtLogin) return
    setPending(true)
    setFailed(false)
    try {
      setValue(await runtime.setLaunchAtLogin(next))
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return <>
    {value && <>
      <SettingsSwitchRow title={t('settings.general.launchAtLogin')} disabled={pending}
        checked={value.enabled} onChange={enabled => void change({ ...value, enabled })} />
      <SettingsSwitchRow title={t('settings.general.startHidden')} disabled={pending || !value.enabled}
        checked={value.hidden} onChange={hidden => void change({ ...value, hidden })} />
    </>}
    {failed && <div className="px-4 py-2 text-sm text-[var(--color-error)]" role="alert">{t(value ? 'voice.settings.saveFailed' : 'voice.settings.actionFailed')}</div>}
  </>
}

export function WorkbenchSettings({ mobile = false }: { mobile?: boolean }) {
  const t = useTranslation()
  const { sidebarPosition, activityDisplay, completionSound } = useWorkbenchPreferences()
  const desktop = !mobile && getDesktopHost().isDesktop
  return <>
    {!mobile && <SettingsRow title={t('settings.general.sidebarPosition')}>
      <SelectField<'left' | 'right'> labelHidden label={t('settings.general.sidebarPosition')} value={sidebarPosition}
        options={[{ value: 'left', label: t('settings.general.sidebarLeft') }, { value: 'right', label: t('settings.general.sidebarRight') }]}
        onChange={position => setWorkbenchPreference('sidebarPosition', position)} />
    </SettingsRow>}
    <SettingsRow title={t('settings.general.activityDisplay')}>
      <SelectField<'compact' | 'detailed'> labelHidden label={t('settings.general.activityDisplay')} value={activityDisplay}
        options={[{ value: 'compact', label: t('settings.general.compact') }, { value: 'detailed', label: t('settings.general.detailed') }]}
        onChange={mode => setWorkbenchPreference('activityDisplay', mode)} />
    </SettingsRow>
    <SettingsSwitchRow title={t('settings.general.completionSound')} checked={completionSound}
      onChange={enabled => {
        setWorkbenchPreference('completionSound', enabled)
        if (enabled) void playCompletionSound(true)
      }}
      footer={<Button size="sm" variant="secondary" onClick={() => void playCompletionSound(true)}>{t('settings.general.previewSound')}</Button>} />
    {desktop && <LaunchSettings />}
  </>
}
