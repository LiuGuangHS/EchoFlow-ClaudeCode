import { useId, useRef, useState } from 'react'
import { SearchField } from '@/components/ui/SearchField'
import { useDismissable } from '@/hooks/useDismissable'
import { useTranslation, type TranslationKey } from '@/i18n'
import type { SettingsTab } from '@/stores/uiStore'

type Group = 'models' | 'preferences' | 'capabilities' | 'access' | 'tools'
const entries: [Group, SettingsTab, TranslationKey, ...TranslationKey[]][] = [
  ['models', 'providers', 'settings.tab.providers'],
  ['models', 'runtime', 'settings.tab.runtime', 'settings.runtime.antigravity.missing'],
  ['preferences', 'general', 'settings.tab.general', 'settings.general.appearanceTitle', 'settings.general.languageTitle',
    'settings.general.responseLangTitle', 'settings.general.outputStyleTitle', 'settings.general.thinkingEnabled',
    'settings.general.notificationsTitle', 'settings.general.sidebarPosition', 'settings.general.activityDisplay',
    'settings.general.completionSound', 'settings.general.launchAtLogin', 'settings.general.startHidden'],
  ['preferences', 'network', 'settings.tab.network'],
  ['preferences', 'data', 'settings.tab.data'],
  ['preferences', 'voice', 'settings.tab.voice'],
  ['preferences', 'pets', 'settings.tab.pets'],
  ['capabilities', 'agents', 'settings.tab.agents'],
  ['capabilities', 'skills', 'settings.tab.skills'],
  ['capabilities', 'plugins', 'settings.tab.plugins'],
  ['capabilities', 'mcp', 'settings.tab.mcp'],
  ['capabilities', 'memory', 'settings.tab.memory'],
  ['capabilities', 'computerUse', 'settings.tab.computerUse'],
  ['capabilities', 'browserUse', 'settings.browserUse.title'],
  ['access', 'remoteHosts', 'remoteHost.title'],
  ['access', 'h5Access', 'settings.tab.h5Access'],
  ['access', 'adapters', 'settings.tab.adapters'],
  ['tools', 'terminal', 'settings.tab.terminal'],
  ['tools', 'activity', 'settings.tab.activity'],
  ['tools', 'trace', 'settings.tab.trace'],
  ['tools', 'diagnostics', 'settings.tab.diagnostics'],
  ['tools', 'about', 'settings.tab.about'],
]

export function SettingsSearch({ onSelect }: { onSelect: (tab: SettingsTab) => void }) {
  const t = useTranslation()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const open = !!query.trim()
  useDismissable({ open, refs: [root], closeOnEscape: false, onDismiss: () => setQuery('') })
  const terms = query.toLocaleLowerCase().trim().split(/\s+/)
  const matches = open ? entries.flatMap(([group, tab, title, ...keys]) => {
    const heading = t(`settings.navGroup.${group}`)
    const label = t(title)
    const controls = keys.map(key => t(key))
    const haystack = [heading, label, tab, ...controls].join(' ').toLocaleLowerCase()
    if (!terms.every(term => haystack.includes(term))) return []
    const control = controls.find(text => terms.some(term => text.toLocaleLowerCase().includes(term)))
    return [{ tab, heading, label: control ?? label }]
  }) : []
  const active = Math.max(0, Math.min(index, matches.length - 1))

  function select(tab: SettingsTab) {
    setQuery('')
    onSelect(tab)
    input.current?.focus()
  }

  return <div ref={root} className="relative min-w-0">
    <SearchField
      ref={input}
      label={t('settings.search')}
      placeholder={t('settings.search')}
      clearLabel={t('common.clearSearch')}
      value={query}
      onChange={text => { setQuery(text); setIndex(0) }}
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      aria-activedescendant={matches[active] ? listId + '-' + active : undefined}
      onKeyDown={event => {
        if (!open || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          setQuery('')
          return
        }
        if (event.key === 'Enter' && matches[active]) {
          event.preventDefault()
          select(matches[active].tab)
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        const next = Math.max(0, Math.min(matches.length - 1, active + (event.key === 'ArrowUp' ? -1 : 1)))
        setIndex(next)
        document.getElementById(listId + '-' + next)?.scrollIntoView?.({ block: 'nearest' })
      }}
    />
    {open && <div id={listId} role="listbox" aria-label={t('settings.search')}
      className="absolute inset-x-0 top-full z-[var(--z-dropdown)] mt-1 max-h-[55vh] overflow-y-auto rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] p-1 shadow-[var(--shadow-dropdown)]">
      {matches.map(({ tab, heading, label }, i) => (
        <div key={tab} id={listId + '-' + i} role="option" aria-selected={active === i}
          className="cursor-pointer rounded-[var(--radius-sm)] px-2 py-1.5 text-[13px] aria-selected:bg-[var(--color-surface-selected)]"
          onPointerMove={() => setIndex(i)} onClick={() => select(tab)}>
          <div className="text-xs text-[var(--color-text-secondary)]">{heading}</div>
          {label}
        </div>
      ))}
      {!matches.length && <div role="option" aria-disabled="true" aria-selected="false" className="p-2 text-sm">{t('search.global.noResults')}</div>}
    </div>}
  </div>
}
