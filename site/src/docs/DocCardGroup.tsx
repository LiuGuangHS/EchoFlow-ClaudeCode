import type { ReactNode } from 'react'
import { ArrowRight, ArrowUpRight } from 'lucide-react'

export type DocCard = {
  href: string
  title: string
  description?: string
  meta?: string
  external?: boolean
}

type DocCardGroupProps = {
  label: string
  cards: DocCard[]
  onNavigate?: (route: string) => void
}

export function DocCardGroup({ label, cards, onNavigate }: DocCardGroupProps) {
  return (
    <nav className="doc-card-group" aria-label={label}>
      {cards.map(card => (
        <a
          key={card.href}
          className="doc-card"
          href={card.href}
          target={card.external ? '_blank' : undefined}
          rel={card.external ? 'noreferrer noopener' : undefined}
          onClick={event => {
            if (card.external || !onNavigate || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            onNavigate(card.href)
          }}
        >
          <span className="doc-card__body">
            <span className="doc-card__title">{card.title}</span>
            {card.description && <span className="doc-card__description">{card.description}</span>}
            {card.meta && <span className="doc-card__meta">{card.meta}</span>}
          </span>
          {card.external
            ? <ArrowUpRight className="doc-card__arrow" size={18} strokeWidth={1.75} aria-hidden="true" />
            : <ArrowRight className="doc-card__arrow" size={18} strokeWidth={1.75} aria-hidden="true" />}
        </a>
      ))}
    </nav>
  )
}

export default DocCardGroup
