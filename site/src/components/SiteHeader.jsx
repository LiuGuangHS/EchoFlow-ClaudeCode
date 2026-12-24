import { lazy, Suspense, useEffect, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { Download, Menu, X } from 'lucide-react'
import { toSiteHref } from '../content/docs'
import { currentDesktopPlatform } from '../lib/platform'
import { downloadPagePath } from '../lib/releaseDownload'
import { useTheme } from '../lib/theme'
import { Brand } from './navigation/Brand'
import { HeaderActions } from './navigation/HeaderActions'
import { ButtonLink, IconButton } from './ui/Button'
import { PopoverPanel } from './ui/PopoverPanel'
import './navigation/header.css'

const SearchDialog = lazy(() => import('./SearchDialog'))

function Navigation({ locale, homePage, active, onNavigate }) {
  const en = locale === 'en'
  const home = homePage ? '' : (en ? '/en' : '/')
  const links = [
    ['discover', home + '#discover', en ? 'Features' : '产品功能'],
    ['mobile', home + '#mobile', en ? 'Phone access' : '手机接力'],
    ['docs', en ? '/en/start' : '/start', en ? 'Docs' : '使用文档'],
    ['faqs', homePage ? '#faqs' : (en ? '/en/start/faq' : '/start/faq'), en ? 'FAQs' : '常见问题']
  ]
  return (
    <nav className="site-nav" aria-label={en ? 'Main navigation' : '主导航'}>
      {links.map(([id, href, label]) => (
        <a
          key={id}
          href={toSiteHref(href)}
          aria-current={active === id ? 'location' : undefined}
          onClick={onNavigate}
        >
          {label}
        </a>
      ))}
    </nav>
  )
}

function useHeaderPosition(homePage) {
  const [position, setPosition] = useState('top')

  useEffect(() => {
    if (!homePage) return
    const sections = ['discover', 'mobile', 'how-it-works', 'faqs', 'download']
      .map(id => document.getElementById(id)).filter(Boolean)

    function update() {
      const current = sections.findLast(section => section.getBoundingClientRect().top <= window.innerHeight / 3)
      setPosition(current?.id ?? (window.scrollY > 8 ? 'scrolled' : 'top'))
    }

    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [homePage])

  return position
}

/**
 * @param {{
 *   locale?: string, localeHref?: string, homePage?: boolean, downloadPage?: boolean,
 *   platform?: string | null, renderToolbar?: (openSearch: () => void) => import('react').ReactNode
 * }} props
 */
export default function SiteHeader({ locale = 'zh', localeHref, homePage = false, downloadPage = false, platform, renderToolbar }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const { theme, toggle } = useTheme()
  const position = useHeaderPosition(homePage)
  const en = locale === 'en'
  const menuLabel = en ? 'Main navigation' : '主导航'
  const downloadHref = downloadPage
    ? '#download-main'
    : toSiteHref(downloadPagePath(locale, platform ?? currentDesktopPlatform()))

  function showSearch() {
    setMenuOpen(false)
    setSearchOpen(true)
  }

  useEffect(() => {
    function onKeyDown(event) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k' || event.isComposing) return
      if (document.querySelector('.ui-modal')) return
      event.preventDefault()
      showSearch()
    }
    const compact = window.matchMedia('(max-width: 900px)')
    const dismiss = () => setMenuOpen(false)
    compact.addEventListener('change', dismiss)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      compact.removeEventListener('change', dismiss)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const navigation = (
    <Navigation
      locale={locale}
      homePage={homePage}
      active={homePage ? position : downloadPage ? null : 'docs'}
      onNavigate={() => setMenuOpen(false)}
    />
  )
  const actions = (
    <HeaderActions
      locale={locale}
      localeHref={localeHref}
      theme={theme}
      toggle={toggle}
      onSearch={showSearch}
      onNavigate={() => setMenuOpen(false)}
    />
  )

  return (
    <>
      <header className="site-header" data-transparent={homePage && position === 'top'}>
        <div className="site-header__inner">
          <Brand href={homePage ? '#top' : toSiteHref(en ? '/en' : '/')} />
          {navigation}
          <div className="site-header__actions">
            {actions}
            <ButtonLink className="header-download" size="small" href={downloadHref} aria-current={downloadPage ? 'page' : undefined}>
              <Download size={17} />{en ? 'Download' : '下载'}
            </ButtonLink>
            <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
              <Popover.Trigger
                render={<IconButton className="header-menu-btn" />}
                aria-label={en ? 'Toggle navigation' : '切换导航'}
              >
                {menuOpen ? <X size={21} /> : <Menu size={21} />}
              </Popover.Trigger>
              <PopoverPanel label={menuLabel} className="site-menu">
                {navigation}
                {actions}
              </PopoverPanel>
            </Popover.Root>
          </div>
        </div>
      </header>
      {renderToolbar?.(showSearch)}
      {searchOpen && (
        <Suspense fallback={null}>
          <SearchDialog locale={locale} onClose={() => setSearchOpen(false)} />
        </Suspense>
      )}
    </>
  )
}
