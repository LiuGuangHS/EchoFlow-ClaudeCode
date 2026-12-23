import { Moon, Search, Sun } from 'lucide-react'
import { toSiteHref } from '../../content/docs'
import { rememberLocale } from '../../lib/locale'
import { GITHUB_REPOSITORY } from '../../lib/releaseDownload'
import { IconButton } from '../ui/Button'
import { GitHubIcon } from '../icons'

export const GITHUB_URL = `https://github.com/${GITHUB_REPOSITORY}`

export function LocaleLink({ locale, href = undefined, onClick = undefined }) {
  const en = locale === 'en'
  return (
    <a
      className="ui-icon-button header-locale"
      href={toSiteHref(href || (en ? '/' : '/en'))}
      lang={en ? 'zh-CN' : 'en'}
      aria-label={en ? '切换为中文' : 'EN, switch to English'}
      onClick={() => {
        rememberLocale(en ? 'zh' : 'en')
        onClick?.()
      }}
    >
      {en ? '中文' : 'EN'}
    </a>
  )
}

export function SearchButton({ locale, onSearch }) {
  const label = locale === 'en' ? 'Search docs' : '搜索文档'
  return (
    <IconButton aria-label={label} title={label} onClick={onSearch} aria-keyshortcuts="Control+k Meta+k" aria-haspopup="dialog">
      <Search size={18} />
    </IconButton>
  )
}

export function HeaderActions({ locale, localeHref, onSearch, theme, toggle, onNavigate }) {
  const en = locale === 'en'
  return (
    <div className="header-tools">
      <SearchButton locale={locale} onSearch={onSearch} />
      <LocaleLink locale={locale} href={localeHref} onClick={onNavigate} />
      <IconButton aria-label={en ? 'Toggle theme' : '切换深浅色'} onClick={toggle}>
        {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
      </IconButton>
      <a className="ui-icon-button" href={GITHUB_URL} rel="noreferrer" target="_blank" aria-label="GitHub">
        <GitHubIcon />
      </a>
    </div>
  )
}
