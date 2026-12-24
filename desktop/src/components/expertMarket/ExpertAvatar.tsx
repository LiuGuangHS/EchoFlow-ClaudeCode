import { useEffect, useState } from 'react'
import { apiGetBlob } from '@/api/client'

const FALLBACK_TONES = [
  'var(--color-brand-soft)',
  'var(--color-surface-container-high)',
  'var(--color-info-container)',
  'var(--color-success-container)',
]

export function ExpertAvatar({ iconUrl, name, slug, size = 40 }: { iconUrl: string | null; name: string; slug: string; size?: number }) {
  const [failed, setFailed] = useState(false)
  const [blobUrl, setBlobUrl] = useState<string | null>(null)

  useEffect(() => {
    setFailed(false)
    setBlobUrl(null)
    if (!iconUrl) return
    let active = true
    let created: string | null = null
    apiGetBlob(iconUrl, { timeout: 15_000 }).then((blob) => {
      if (!active) return
      created = URL.createObjectURL(blob)
      setBlobUrl(created)
    }).catch(() => {
      if (active) setFailed(true)
    })
    return () => {
      active = false
      if (created && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(created)
    }
  }, [iconUrl])

  const initial = (name || slug).trim().slice(0, 1).toUpperCase() || 'E'
  const paletteIndex = Array.from(slug).reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % FALLBACK_TONES.length

  if (!iconUrl || failed || !blobUrl) {
    return (
      <div
        data-testid="expert-avatar-fallback"
        aria-hidden="true"
        className="flex shrink-0 items-center justify-center rounded-[var(--radius-lg)] text-[18px] font-semibold text-[var(--color-text-primary)]"
        style={{ width: size, height: size, background: FALLBACK_TONES[paletteIndex] }}
      >
        {initial}
      </div>
    )
  }

  return (
    <img
      src={blobUrl}
      alt=""
      data-testid="expert-avatar-image"
      onError={() => setFailed(true)}
      className="shrink-0 rounded-[var(--radius-lg)] object-cover"
      style={{ width: size, height: size }}
    />
  )
}
