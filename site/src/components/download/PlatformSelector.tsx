import { Command, Laptop, Monitor } from 'lucide-react'

import { platformLabel } from '../../lib/releaseDownload'
import { DownloadOptions } from './DownloadOptions'
import './platform-selector.css'

export const platforms = [
  { id: 'mac', icon: Command },
  { id: 'win', icon: Monitor },
  { id: 'linux', icon: Laptop },
] as const

export type Platform = (typeof platforms)[number]['id']

const platformOptions = platforms.map(({ id, icon: Icon }) => ({
  id,
  label: <><Icon size={17} aria-hidden="true" />{platformLabel(id)}</>
}))

export function PlatformSelector({ value, onChange, label }: {
  value: Platform
  onChange: (platform: Platform) => void
  label: string
}) {
  return (
    <DownloadOptions
      className="platform-selector"
      label={label}
      options={platformOptions}
      value={value}
      onChange={onChange}
    />
  )
}
