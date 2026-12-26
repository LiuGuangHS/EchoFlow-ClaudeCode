import { useRef } from 'react'
import { Popover } from '@base-ui/react/popover'
import { Tabs } from '@base-ui/react/tabs'
import type { ReactNode } from 'react'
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
  return (
    <Tabs.Root
      value={selected}
      onValueChange={value => {
        if (typeof value === 'number') onSelect(value)
      }}
      render={<Tabs.List className="wander-tabs" aria-label={label} activateOnFocus loopFocus />}
    >
      {/* Each group updates one persistent panel in its parent. */}
      {options.map(({ label, icon: Symbol }, index) => (
        <Tabs.Tab
          key={label}
          value={index}
          id={`${id}-${index}`}
          aria-controls={`${id}-panel`}
          onKeyDown={event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
            // Base UI prevents page scrolling only when it moves focus.
            if ((event.key === 'Home' && index === 0) || (event.key === 'End' && index === options.length - 1)) {
              event.preventDefault()
            }
          }}
          onMouseDown={event => {
            // A press can still be dragged away. Leave touch gestures to the browser.
            if (event.button === 0) event.preventDefault()
          }}
          onClick={event => {
            const tab = event.currentTarget
            if (tab === tab.ownerDocument.activeElement) return
            tab.focus({ preventScroll: true })
            // activateOnFocus already handles this click.
            event.preventBaseUIHandler()
          }}
        >
          <Symbol size={17} />{label}
        </Tabs.Tab>
      ))}
    </Tabs.Root>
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
