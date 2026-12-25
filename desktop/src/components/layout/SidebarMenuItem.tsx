import { Check, ChevronRight } from 'lucide-react'

/** One row of a sidebar menu: a tertiary glyph and a label, or both in error ink. */
export function SidebarMenuItem({
  icon,
  children,
  onClick,
  onMouseEnter,
  checked = false,
  submenu = false,
  disabled = false,
  danger = false,
  title,
}: {
  icon: React.ReactNode
  children: React.ReactNode
  onClick?: React.MouseEventHandler<HTMLButtonElement>
  onMouseEnter?: React.MouseEventHandler<HTMLButtonElement>
  checked?: boolean
  submenu?: boolean
  disabled?: boolean
  danger?: boolean
  /** Explains a disabled item, which has no other way to say why. */
  title?: string
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-current={checked || undefined}
      aria-haspopup={submenu ? 'menu' : undefined}
      disabled={disabled}
      onMouseEnter={disabled ? undefined : onMouseEnter}
      title={title}
      onClick={disabled ? undefined : onClick}
      className={`flex h-8 w-full items-center gap-2.5 rounded-[var(--radius-sm)] px-2.5 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:bg-[var(--color-surface-hover)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)] disabled:cursor-default disabled:opacity-45 ${checked ? 'bg-[var(--color-surface-hover)]' : ''} ${
        danger
          ? 'text-[var(--color-error)] enabled:hover:bg-[var(--color-error-container)]'
          : 'text-[var(--color-text-primary)] enabled:hover:bg-[var(--color-surface-hover)]'
      }`}
    >
      <span className={`flex h-4 w-4 shrink-0 items-center justify-center ${danger ? 'text-current' : 'text-[var(--color-text-tertiary)]'}`}>
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {checked && <Check size={14} strokeWidth={1.75} className="shrink-0 text-[var(--color-brand)]" aria-hidden="true" />}
      {submenu && !checked && <ChevronRight size={14} strokeWidth={1.75} className="shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />}
    </button>
  )
}
