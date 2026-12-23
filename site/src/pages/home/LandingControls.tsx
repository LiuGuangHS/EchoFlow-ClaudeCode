import { useRef } from 'react'
import { Popover } from '@base-ui/react/popover'
import type { KeyboardEvent, ReactNode } from 'react'
import { ArrowUpRight, ChevronDown, Download } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { platforms, type Platform } from '@/components/download/PlatformSelector'
import { ButtonLink, IconButton } from '@/components/ui/Button'
import { PopoverPanel } from '@/components/ui/PopoverPanel'
import { toSiteHref } from '@/content/docs'
import { downloadPagePath, platformLabel } from '@/lib/releaseDownload'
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

export function PlatformLinks({ locale }: { locale: LandingLocale }) {
  return platforms.map(({ id, icon: Icon }) => (
    <a key={id} href={toSiteHref(downloadPagePath(locale, id))}>
      <Icon size={18} />{platformLabel(id)}<ArrowUpRight size={16} />
    </a>
  ))
}

export function DesktopDownload({ locale, platform }: { locale: LandingLocale; platform: Platform | null }) {
  const anchor = useRef<HTMLDivElement>(null)
  const name = platformLabel(platform)
  const en = locale === 'en'
  const pickerLabel = en ? 'Choose a platform' : '选择下载平台'
  const label = platform
    ? (en ? `Download for ${name}` : `下载 ${name} 版`)
    : landingContent[locale].downloads.desktop

  return (
    <div className="wander-download" ref={anchor}>
      <ButtonLink href={toSiteHref(downloadPagePath(locale, platform))}>
        <Download size={18} />
        <span className="wander-download__label">{label}</span>
        <span className="wander-download__compact">{en ? 'Desktop app' : '下载桌面端'}</span>
      </ButtonLink>
      <Popover.Root>
        <Popover.Trigger render={<IconButton aria-label={pickerLabel} />}>
          <ChevronDown size={17} />
        </Popover.Trigger>
        <PopoverPanel label={pickerLabel} className="wander-popover" anchor={anchor}>
          <PlatformLinks locale={locale} />
        </PopoverPanel>
      </Popover.Root>
    </div>
  )
}
