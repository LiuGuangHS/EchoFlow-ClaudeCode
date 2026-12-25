import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

import { Badge } from '@/components/ui/Badge'

// The trace page scrolls large blocks independently. The trajectory panel
// owns a single scroll area for the entire request.
const ContinuousDetail = createContext(false)

export function useContinuousDetail() {
  return useContext(ContinuousDetail)
}

const sectionOpenState = new Map<string, boolean>()
const TraceSectionScopeContext = createContext('default')

export function resetTraceSectionState(): void {
  sectionOpenState.clear()
}

export function TraceSectionStateProvider({
  scopeId,
  continuous = false,
  children,
}: {
  scopeId: string
  continuous?: boolean
  children: ReactNode
}) {
  return (
    <TraceSectionScopeContext.Provider value={scopeId}>
      <ContinuousDetail.Provider value={continuous}>{children}</ContinuousDetail.Provider>
    </TraceSectionScopeContext.Provider>
  )
}

export function Section({
  scopeId,
  sectionKey,
  title,
  badge,
  actions,
  defaultOpen = false,
  children,
}: {
  scopeId?: string
  sectionKey: string
  title: string
  badge?: string | number
  actions?: ReactNode
  defaultOpen?: boolean
  children: ReactNode
}) {
  const continuous = useContinuousDetail()
  const contextScopeId = useContext(TraceSectionScopeContext)
  const resolvedScopeId = scopeId ?? contextScopeId
  const stateKey = useMemo(() => `${resolvedScopeId}:${sectionKey}`, [resolvedScopeId, sectionKey])
  const [open, setOpen] = useState(() => sectionOpenState.get(stateKey) ?? defaultOpen)

  useEffect(() => {
    setOpen(sectionOpenState.get(stateKey) ?? defaultOpen)
  }, [stateKey, defaultOpen])

  const toggle = () => {
    setOpen((previous) => {
      sectionOpenState.set(stateKey, !previous)
      return !previous
    })
  }

  return (
    <section className="border-t border-[var(--color-border)] first:border-t-0">
      <div className={`flex min-h-[40px] items-center gap-2 pb-1 pt-2 ${continuous ? '' : 'px-6'}`}>
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-sm)] text-left focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
        >
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            className={`shrink-0 text-[var(--color-text-tertiary)] transition-transform ${open ? 'rotate-90' : ''}`}
          />
          <span className="truncate text-[13px] font-semibold text-[var(--color-text-primary)]">
            {title}
          </span>
          {badge !== undefined ? (
            <Badge tone="neutral" size="xs" pill={false} mono>
              {badge}
            </Badge>
          ) : null}
        </button>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
      {open ? <div className={continuous ? 'pb-4' : 'px-6 pb-4'}>{children}</div> : null}
    </section>
  )
}
