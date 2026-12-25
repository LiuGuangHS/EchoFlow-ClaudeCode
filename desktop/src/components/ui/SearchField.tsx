import { Search, X } from 'lucide-react'
import { forwardRef, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'

import { Field } from './Field'
import { cx } from '@/lib/cx'
import { IconButton } from './IconButton'
import { FIELD_SIZE_CLASSES, fieldStateClasses, FIELD_SURFACE_CLASSES, type FieldSize } from './Input'

export type SearchFieldProps =
  Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'type' | 'value' | 'onChange'> & {
    value: string
    onChange: (value: string) => void
    /** Required. A search box rarely has a visible label, so this is its name. */
    label: string
    showLabel?: boolean
    size?: FieldSize
    /** Shows a clear button once there is text. */
    clearable?: boolean
    /**
     * Required whenever `clearable` is on. Two earlier attempts were both
     * wrong: composing `Clear ${label}` in the component hardcoded English and
     * made adoption an i18n regression, while falling back to `label` gave the
     * input and its clear button the *same* accessible name — `getByLabelText`
     * then matches two elements and throws. Only the caller can supply a
     * translated, distinct name, so it has to ask for one.
     */
    clearLabel: string
    onClear?: () => void
    /** Overrides the magnifier. */
    icon?: ReactNode
    containerClassName?: string
    /** Arrow keys move through a result list without leaving the field. */
    onNavigate?: (direction: 'up' | 'down') => void
    /** id of the listbox this field controls, for the combobox pattern. */
    controlsId?: string
    activeDescendantId?: string
  }

const ICON_PX: Record<FieldSize, number> = { sm: 13, md: 14, lg: 16, xl: 16 }
const ICON_INSET: Record<FieldSize, string> = { sm: 'left-2', md: 'left-2.5', lg: 'left-3', xl: 'left-3.5' }
const TEXT_INSET: Record<FieldSize, string> = { sm: 'pl-7', md: 'pl-8', lg: 'pl-9', xl: 'pl-10' }
/** Page-level (`xl`) search bars take the card corner; inline ones the control corner. */
const RADIUS: Record<FieldSize, string> = {
  sm: 'rounded-[var(--radius-md)]',
  md: 'rounded-[var(--radius-md)]',
  lg: 'rounded-[var(--radius-md)]',
  xl: 'rounded-[var(--radius-lg)]',
}

/**
 * The search box.
 *
 * There were 11 independent implementations, in 2 structures and with 7
 * different focus treatments — three of which had no visible focus state at
 * all, so a keyboard user could not tell the field was active.
 *
 * `role="searchbox"` comes from `type="search"`, and the clear button is a real
 * button rather than a click handler on an icon, so it is reachable by keyboard.
 */
export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField({
  value,
  onChange,
  label,
  showLabel = false,
  size = 'md',
  clearable = true,
  clearLabel,
  onClear,
  icon,
  className,
  containerClassName,
  onNavigate,
  onKeyDown,
  controlsId,
  activeDescendantId,
  disabled,
  id,
  'aria-describedby': describedBy,
  ...props
}: SearchFieldProps, ref) {
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (onNavigate && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      onNavigate(event.key === 'ArrowDown' ? 'down' : 'up')
    }
    onKeyDown?.(event)
  }

  return (
    <Field
      id={id}
      label={showLabel ? label : undefined}
      className={containerClassName}
      describedBy={describedBy}
    >
      {(control) => (
        <div className="relative">
          <span
            aria-hidden="true"
            className={cx(
              'pointer-events-none absolute top-1/2 -translate-y-1/2 text-[var(--color-text-tertiary)]',
              ICON_INSET[size],
            )}
          >
            {icon ?? <Search size={ICON_PX[size]} strokeWidth={1.75} />}
          </span>
          <input
            ref={ref}
            {...control}
            type="search"
            value={value}
            disabled={disabled}
            aria-label={showLabel ? undefined : label}
            aria-controls={controlsId}
            aria-activedescendant={activeDescendantId}
            role={controlsId ? 'combobox' : undefined}
            aria-expanded={controlsId ? true : undefined}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={handleKeyDown}
            className={cx(
              FIELD_SURFACE_CLASSES,
              RADIUS[size],
              fieldStateClasses(false),
              // Chrome renders its own clear affordance for type=search; ours is
              // a real button, so hide the native one rather than showing two.
              '[&::-webkit-search-cancel-button]:appearance-none',
              FIELD_SIZE_CLASSES[size],
              TEXT_INSET[size],
              clearable && value ? 'pr-8' : '',
              className,
            )}
            {...props}
          />
          {clearable && value && (
            <IconButton
              size="2xs"
              shape="circle"
              tone="muted"
              label={clearLabel}
              showTooltip={false}
              disabled={disabled}
              icon={<X size={12} strokeWidth={1.75} />}
              className="absolute right-1.5 top-1/2 -translate-y-1/2"
              onClick={() => {
                onChange('')
                onClear?.()
              }}
            />
          )}
        </div>
      )}
    </Field>
  )
})
