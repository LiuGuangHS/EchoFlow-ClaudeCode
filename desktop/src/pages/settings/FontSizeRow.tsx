import { useId } from 'react'
import { SettingsRow } from '@/components/settings/SettingsSection'

type Props = {
  title: string
  description?: string
  value: number
  valueText: string
  min: number
  max: number
  disabled?: boolean
  onChange: (value: number) => void
}

export function FontSizeRow({ title, description, value, valueText, min, max, disabled, onChange }: Props) {
  const id = useId()
  return (
    <SettingsRow title={title} htmlFor={id} description={description}>
      <div className="flex min-w-0 items-center gap-2.5">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={1}
          value={value}
          aria-valuetext={valueText}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
          className="w-[150px] min-w-0 cursor-pointer rounded-[var(--radius-sm)] accent-[var(--color-brand)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--color-border-focus)] disabled:cursor-not-allowed"
        />
        <output htmlFor={id} className="min-w-[38px] shrink-0 font-mono text-xs tabular-nums text-[var(--color-text-secondary)]">
          {valueText}
        </output>
      </div>
    </SettingsRow>
  )
}
