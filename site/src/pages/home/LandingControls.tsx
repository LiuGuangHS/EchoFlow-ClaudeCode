import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { ArrowUpRight, ChevronDown, Command, Download, Laptop, Monitor } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { toSiteHref } from '@/content/docs'
import { currentDesktopPlatform } from '@/lib/platform'
import { downloadPagePath } from '@/lib/releaseDownload'
import { landingContent } from './landingContent'
import type { LandingLocale } from './landingContent'

export function GuideLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="wander-text-link" href={toSiteHref(href)}>
      {children}<ArrowUpRight size={17} />
    </a>
  )
}

type TabsProps = {
  id: string
  label: string
  options: { label: string; icon: LucideIcon }[]
  selected: number
  onSelect: (index: number) => void
}

export function ChoiceTabs({ id, label, options, selected, onSelect }: TabsProps) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([])

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = options.length
    const target: Record<string, number> = {
      ArrowRight: (index + 1) % count,
      ArrowLeft: (index + count - 1) % count,
      Home: 0,
      End: count - 1
    }
    const next = target[event.key]
    if (next === undefined) return
    event.preventDefault()
    onSelect(next)
    buttons.current[next]?.focus()
  }

  return (
    <div className="wander-tabs" role="tablist" aria-label={label}>
      {options.map(({ label, icon: Symbol }, index) => (
        <button
          key={label}
          ref={button => { buttons.current[index] = button }}
          role="tab"
          id={`${id}-${index}`}
          aria-controls={`${id}-panel`}
          aria-selected={index === selected}
          tabIndex={index === selected ? 0 : -1}
          onClick={() => onSelect(index)}
          onKeyDown={event => onKeyDown(event, index)}
        >
          <Symbol size={17} />{label}
        </button>
      ))}
    </div>
  )
}

// Both the mobile navigation and the platform picker are disclosures with ordinary links.
export function useDisclosure<T extends HTMLElement>() {
  const [open, setOpen] = useState(false)
  const root = useRef<T>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    function dismissOutside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('focusin', dismissOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('focusin', dismissOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return { open, setOpen, root, trigger }
}

export const platforms = [
  { name: 'macOS', icon: Command },
  { name: 'Windows', icon: Monitor },
  { name: 'Linux', icon: Laptop }
]

export function DesktopDownload({ locale }: { locale: LandingLocale }) {
  const { open, setOpen, root, trigger } = useDisclosure<HTMLDivElement>()
  const [platform] = useState(currentDesktopPlatform)
  const en = locale === 'en'
  const label = platform
    ? (en ? `Download for ${platform}` : `下载 ${platform} 版`)
    : landingContent[locale].downloads.desktop

  return (
    <div className="wander-download" ref={root}>
      <a href={toSiteHref(downloadPagePath(locale, platform))}>
        <Download size={18} />
        <span className="wander-download__label">{label}</span>
        <span className="wander-download__compact">{en ? 'Desktop app' : '下载桌面端'}</span>
      </a>
      <button
        ref={trigger}
        aria-expanded={open}
        aria-controls="download-platforms"
        aria-label={en ? 'Choose a platform' : '选择下载平台'}
        onClick={() => setOpen(!open)}
      >
        <ChevronDown size={17} />
      </button>
      <div hidden={!open} className="wander-popover" id="download-platforms">
        {platforms.map(({ name, icon: Symbol }) => (
          <a key={name} href={toSiteHref(downloadPagePath(locale, name))}>
            <Symbol size={18} />{name}<ArrowUpRight size={16} />
          </a>
        ))}
      </div>
    </div>
  )
}
