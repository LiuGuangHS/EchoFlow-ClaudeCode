import { Command, Laptop, Monitor } from 'lucide-react'

import { platformLabel } from '../../lib/releaseDownload'
import './platform-selector.css'

export const platforms = [
  { id: 'mac', icon: Command },
  { id: 'win', icon: Monitor },
  { id: 'linux', icon: Laptop },
] as const

export type Platform = (typeof platforms)[number]['id']

export function PlatformSelector({ value, onChange, label }: {
  value: Platform
  onChange: (platform: Platform) => void
  label: string
}) {
  return (
    <div className="platform-selector" role="group" aria-label={label}>
      {platforms.map(({ id, icon: Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
        >
          <Icon size={17} aria-hidden="true" />
          {platformLabel(id)}
        </button>
      ))}
    </div>
  )
}
