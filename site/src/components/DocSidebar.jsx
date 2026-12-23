import { useEffect, useRef, useState } from 'react'
import { BookOpen, ChevronDown, LayoutGrid, Monitor, Settings } from 'lucide-react'
import { toSiteHref } from '../content/docs'
import { Modal } from './ui/Modal'

const shortcuts = [
  { path: '/start', zh: '开始使用', en: 'Get started', icon: BookOpen },
  { path: '/cases', zh: '实战案例', en: 'Cases', icon: LayoutGrid },
  { path: '/desktop/settings', zh: '配置指南', en: 'Settings', icon: Settings },
  { path: '/desktop', zh: '桌面端功能', en: 'Desktop', icon: Monitor }
]

export function DocSidebar({ activeRoute, label = 'Documentation', locale = 'zh', navigation, onNavigate, onRequestClose, open }) {
  const scope = useRef(null)
  const activeGroup = navigation.find(group => group.items.some(item => item.route === activeRoute))?.id
  const [expanded, setExpanded] = useState(() => new Set([activeGroup]))
  const en = locale === 'en'

  useEffect(() => {
    setExpanded(current => new Set([...current, activeGroup]))
  }, [activeGroup, activeRoute])

  useEffect(() => {
    const list = scope.current
    const node = list?.querySelector('[aria-current="page"]')
    if (!node) return
    const item = node.getBoundingClientRect()
    const box = list.getBoundingClientRect()
    if (item.top < box.top) list.scrollTop -= box.top - item.top
    else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom
  }, [activeRoute, expanded, open])

  function navigate(event, route) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onNavigate(route)
    onRequestClose?.()
  }

  function toggleGroup(id) {
    setExpanded(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const contents = (
    <nav aria-label={label} className="doc-nav" id="doc-nav" ref={scope}>
      <div className="doc-nav__shortcuts">
        {shortcuts.map(({ path, icon: Icon, ...titles }) => {
          const route = (en ? '/en' : '') + path
          return (
            <a key={route} href={toSiteHref(route)} onClick={event => navigate(event, route)}>
              <Icon size={16} />{titles[locale]}
            </a>
          )
        })}
      </div>
      {navigation.map(group => (
        <div className="doc-nav__group" key={group.id}>
          <button
            className="doc-nav__title"
            aria-expanded={expanded.has(group.id)}
            aria-controls={`doc-group-${group.id}`}
            onClick={() => toggleGroup(group.id)}
            type="button"
          >
            {group.label}
            <ChevronDown className="doc-nav__chevron" size={16} />
          </button>
          <ul className="doc-nav__list" id={`doc-group-${group.id}`} hidden={!expanded.has(group.id)}>
            {group.items.map(item => (
              <li key={item.route}>
                <a
                  aria-current={item.route === activeRoute ? 'page' : undefined}
                  className="doc-nav__link"
                  href={toSiteHref(item.route)}
                  onClick={event => navigate(event, item.route)}
                  title={item.title}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )

  if (!open) return contents
  return (
    <Modal
      title={label}
      closeLabel={en ? 'Close contents' : '关闭目录'}
      className="docs-site doc-drawer"
      initialFocus={() => scope.current?.querySelector('[aria-current="page"]') || true}
      onClose={onRequestClose}
    >
      {contents}
    </Modal>
  )
}

export default DocSidebar
