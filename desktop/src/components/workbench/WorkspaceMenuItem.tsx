import type { ReactNode } from 'react'
import { cx } from '@/lib/cx'

export function WorkspaceMenuItem({
  label,
  onSelect,
  disabled = false,
  current = false,
}: {
  label: ReactNode
  onSelect: () => void
  disabled?: boolean
  current?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onSelect}
      aria-current={current || undefined}
      className={cx(
        'flex h-8 w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-[13px] text-[var(--color-text-primary)] outline-none transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)] disabled:cursor-not-allowed disabled:text-[var(--color-text-tertiary)] disabled:hover:bg-transparent',
        current && 'bg-[var(--color-surface-hover)]',
      )}
    >
      {label}
    </button>
  )
}
