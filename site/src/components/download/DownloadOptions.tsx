import { Toggle } from '@base-ui/react/toggle'
import type { ReactNode } from 'react'

type DownloadOptionsProps<Value extends string> = {
  className: string
  label: string
  options: readonly { id: Value; label: ReactNode }[]
  value: Value
  onChange: (value: Value) => void
}

export function DownloadOptions<Value extends string>({
  className, label, options, value, onChange
}: DownloadOptionsProps<Value>) {
  return (
    <div className={className} role="group" aria-label={label}>
      {options.map(option => (
        <Toggle
          key={option.id}
          pressed={value === option.id}
          onPressedChange={() => onChange(option.id)}
        >
          {option.label}
        </Toggle>
      ))}
    </div>
  )
}
