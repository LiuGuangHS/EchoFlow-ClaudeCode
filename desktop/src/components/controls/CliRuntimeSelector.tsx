import { useState } from 'react'
import type { PerSessionState } from '@/stores/chatStore'
import { Input } from '../ui/Input'
import { SelectField } from '../ui/SelectField'
import { Dropdown } from '../ui/Dropdown'
import { Button } from '../ui/Button'
import { useTranslation } from '@/i18n'
import type { ClaudeCodeRuntimeId } from '@/lib/desktopHost'

type CliRuntimeStatus = 'pending' | 'applied' | 'failed'

type CliRuntimeSelectorProps = {
  effectiveRuntime: ClaudeCodeRuntimeId | undefined
  requestedRuntime: ClaudeCodeRuntimeId | undefined
  status: CliRuntimeStatus | undefined
  hasInstalledRuntime: boolean
  disabled?: boolean
  antigravity?: PerSessionState['antigravity']
  configuration?: NonNullable<PerSessionState['runtimeSnapshot']>['configuration']
  onConfig?: (key: 'model' | 'effort', value: string) => void
  onOpenAntigravity?: (modelId?: string) => void
  onChange: (runtimeId: ClaudeCodeRuntimeId) => void
}

export function AntigravityControls({
  antigravity, configuration, onConfig, disabled,
}: Pick<CliRuntimeSelectorProps, 'antigravity' | 'configuration' | 'onConfig' | 'disabled'>) {
  const t = useTranslation()
  const engine = t('settings.runtime.antigravity.name')
  if (!antigravity?.canConfigure || !configuration || !onConfig ||
      (!configuration.model && !configuration.effort)) {
    return <span role="status" className="text-sm break-all">{[engine, antigravity?.modelId].filter(Boolean).join(' · ')}</span>
  }
  const status = antigravity.configStatus
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="text-sm text-[var(--color-text-secondary)]">{engine}</span>
      {(['model', 'effort'] as const).map(key => {
        const choice = configuration[key]
        if (!choice) return null
        return (
          <SelectField
            key={key}
            label={key === 'model' ? t('settings.agents.model') : t('model.effort')}
            labelHidden
            size="sm"
            containerClassName="min-w-0 max-w-full"
            disabled={disabled || status === 'pending' || choice.options.length === 1}
            options={choice.options.map(item => ({ value: item.value, label: item.name }))}
            value={choice.current}
            onChange={value => onConfig(key, value)}
          />
        )
      })}
      <span role="status" className="text-xs text-[var(--color-text-secondary)]">
        {status === 'pending' && t('settings.runtime.applying')}
        {status === 'deferred' && t('delegation.pendingSwitch.afterTurn')}
      </span>
    </div>
  )
}

export function CliRuntimeSelector({
  effectiveRuntime,
  requestedRuntime,
  status,
  hasInstalledRuntime,
  disabled,
  antigravity,
  configuration,
  onConfig,
  onOpenAntigravity,
  onChange,
}: CliRuntimeSelectorProps) {
  const t = useTranslation()
  const [editing, setEditing] = useState(false)
  const [model, setModel] = useState('')
  const engine = t('settings.runtime.antigravity.name')
  if (antigravity?.state === 'active') {
    return <AntigravityControls antigravity={antigravity} configuration={configuration} onConfig={onConfig} disabled={disabled} />
  }
  if (antigravity?.state === 'pending') return <span role="status">{t('settings.runtime.applying')}</span>
  if (antigravity?.state === 'resume') {
    return <Button size="sm" disabled={disabled} onClick={() => onOpenAntigravity?.(antigravity.modelId)}>{t('settings.runtime.antigravity.open')}</Button>
  }
  if (antigravity && editing) {
    return (
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault()
        if (disabled) return
        setEditing(false)
        onOpenAntigravity?.(model.trim() || undefined)
      }}>
        <Input label={t('settings.runtime.antigravity.model')} value={model} maxLength={512}
          disabled={disabled} onChange={event => setModel(event.target.value)} />
        <Button size="sm" type="submit" disabled={disabled}>{t('settings.runtime.antigravity.open')}</Button>
        <Button size="sm" type="button" variant="secondary" onClick={() => setEditing(false)}>{t('common.cancel')}</Button>
        {antigravity.state === 'failed' && <span role="alert">{t('settings.runtime.changeFailed')}</span>}
      </form>
    )
  }
  // The local default and an unacknowledged request do not establish the session runtime.
  const value = (status === 'pending' ? requestedRuntime : undefined) ?? effectiveRuntime ?? ''
  const label = t('settings.runtime.cliLabel')
  const items = [
    { value: 'bundled' as const, label: t('settings.runtime.managed') },
    ...(hasInstalledRuntime ? [{ value: 'installed' as const, label: t('settings.runtime.external') }] : []),
  ]
  const statusLabel = status === 'pending'
    ? t('settings.runtime.applying')
    : status === 'failed'
      ? t('settings.runtime.changeFailed')
      : value === 'installed' ? t('settings.runtime.external') : value === 'bundled' ? t('settings.runtime.managed') : label

  return (
    <div className="flex items-center gap-2">
      <Dropdown<ClaudeCodeRuntimeId | ''>
        items={items}
        value={value}
        onChange={(next) => { if (next) onChange(next) }}
        portal
        trigger={(
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-label={label}
            disabled={disabled || status === 'pending'}
          >
            {statusLabel}
          </Button>
        )}
      />
      {antigravity && onOpenAntigravity && (
        <Button type="button" variant="secondary" size="sm" disabled={disabled || status === 'pending'} onClick={() => setEditing(true)}>{engine}</Button>
      )}
      <span aria-live="polite" className="sr-only">{statusLabel === label ? '' : statusLabel}</span>
    </div>
  )
}
