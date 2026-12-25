import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { DocCardGroup, type DocCard } from './DocCardGroup'

type CardMount = {
  placeholder: HTMLElement
  cards: DocCard[]
}

type DocEnhancementsProps = {
  container: HTMLElement | null
  revision: unknown
  locale: string
  onNavigate: (route: string) => void
}

function parseCards(element: HTMLElement): DocCard[] {
  return [...element.querySelectorAll(':scope > ul > li, :scope > ol > li')].map(item => {
    const anchor = item.querySelector('a[href]')
    const title = item.querySelector('strong')
    const description = [...item.querySelectorAll(':scope > p')].find(paragraph =>
      !paragraph.contains(title) && !paragraph.contains(anchor)
    )
    const meta = item.querySelector('em')
    const route = anchor?.dataset.docRoute
    return {
      href: anchor?.getAttribute('href') || '#',
      route: route?.startsWith('/') ? route : undefined,
      title: title?.textContent || anchor?.textContent || '',
      description: description?.textContent || undefined,
      meta: meta?.textContent || undefined,
      external: anchor?.getAttribute('target') === '_blank'
    }
  }).filter(card => card.title && card.href !== '#')
}

export function DocEnhancements({ container, revision, locale, onNavigate }: DocEnhancementsProps) {
  const [mounts, setMounts] = useState<CardMount[]>([])

  useEffect(() => {
    const current: CardMount[] = []
    for (const element of container?.querySelectorAll('.doc-cards') || []) {
      const cards = parseCards(element as HTMLElement)
      if (!cards.length) continue
      const placeholder = document.createElement('div')
      placeholder.className = 'doc-cards-mount'
      element.replaceWith(placeholder)
      current.push({ placeholder, cards })
    }
    setMounts(current)
    return () => {
      for (const mount of current) mount.placeholder.remove()
    }
  }, [container, revision, locale])

  return mounts.map(({ placeholder, cards }, index) => createPortal(
    <DocCardGroup
      label={locale === 'en' ? 'Related documentation' : '相关文档'}
      cards={cards}
      onNavigate={onNavigate}
    />,
    placeholder,
    `doc-cards-${index}`
  ))
}

export default DocEnhancements
