import { useEffect, useRef, useState } from 'react'
import { Accordion } from '@base-ui/react/accordion'
import { BookOpen, Cable, ChevronDown, Code2, LifeBuoy, Monitor, Rocket, Smartphone, Zap } from 'lucide-react'
import { toSiteHref } from '../content/docs'
import { Modal } from './ui/Modal'

const shortcuts = [
  { path: '/start', zh: '快速开始', en: 'Quick start', icon: Rocket },
  { path: '/start/models', zh: '连接模型', en: 'Connect a model', icon: Cable },
  { path: '/mobile', zh: '手机连接', en: 'Phone access', icon: Smartphone },
  { path: '/start/troubleshooting', zh: '排查问题', en: 'Troubleshooting', icon: LifeBuoy }
]

const groupIcons = {
  'quick-start': Rocket,
  'models-account': Cable,
  cases: BookOpen,
  desktop: Monitor,
  automation: Zap,
  'mobile-im': Smartphone,
  'help-safety': LifeBuoy,
  developers: Code2
}

export function DocSidebar({ activeRoute, label = 'Documentation', locale = 'zh', navigation, onNavigate, onRequestClose, open }) {
  const scope = useRef(null)
  const activeGroup = navigation.find(group => group.sections.some(section =>
    section.items.some(item => item.route === activeRoute)
  ))
  const [expanded, setExpanded] = useState(() => activeGroup ? [activeGroup.id] : [])
  const en = locale === 'en'

  useEffect(() => {
    if (activeGroup) setExpanded(current => current.includes(activeGroup.id) ? current : [...current, activeGroup.id])
  }, [activeGroup?.id])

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

  const contents = (
    <nav aria-label={label} className="doc-nav" id="doc-nav" ref={scope}>
      <div className="doc-nav__shortcuts">
        {shortcuts.map(({ path, icon: Icon, ...titles }) => {
          const route = (en ? '/en' : '') + path
          return (
            <a key={route} href={toSiteHref(route)} onClick={event => navigate(event, route)}>
              <Icon size={16} strokeWidth={1.75} aria-hidden="true" />{titles[locale]}
            </a>
          )
        })}
      </div>
      <Accordion.Root
        className="doc-nav__groups"
        multiple
        value={expanded}
        onValueChange={setExpanded}
      >
        {navigation.map(group => {
          const Icon = groupIcons[group.id] || BookOpen
          return (
            <Accordion.Item
              className={`doc-nav__group${group.separate ? ' doc-nav__group--separate' : ''}`}
              key={group.id}
              value={group.id}
            >
              <Accordion.Header className="doc-nav__heading">
                <Accordion.Trigger className="doc-nav__title">
                  <Icon className="doc-nav__icon" size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span>{group.label}</span>
                  <ChevronDown className="doc-nav__chevron" size={15} aria-hidden="true" />
                </Accordion.Trigger>
              </Accordion.Header>
              <Accordion.Panel className="doc-nav__panel" hiddenUntilFound>
                {group.sections.map(section => (
                  <div className="doc-nav__section" key={section.id}>
                    {group.sections.length > 1 && <div className="doc-nav__section-title">{section.label}</div>}
                    <ul className="doc-nav__list" id={`doc-group-${group.id}-${section.id}`}>
                      {section.items.map(item => (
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
              </Accordion.Panel>
            </Accordion.Item>
          )
        })}
      </Accordion.Root>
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
