import { type InputHTMLAttributes, type ReactNode } from 'react'

import { Field } from './Field'
import { cx } from '@/lib/cx'

/** `xl` is the 44px page-level tier the handoff draws for market/list search bars. */
export type FieldSize = 'sm' | 'md' | 'lg' | 'xl'

export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & {
  label?: string
  /** Guidance shown below the field while it is valid. */
  hint?: ReactNode
  /** Replaces `hint` when present and marks the field invalid. */
  error?: string
  required?: boolean
  size?: FieldSize
  /** Keep the unit beside the input while actions wrap above the feedback. */
  unit?: string
  actions?: ReactNode
  containerClassName?: string
}

export const FIELD_SIZE_CLASSES: Record<FieldSize, string> = {
  sm: 'h-7 px-2 text-xs',
  md: 'h-8 px-2.5 text-sm',
  lg: 'h-10 px-3 text-sm',
  xl: 'h-11 px-3.5 text-sm',
}

/**
 * Base classes shared by every text-entry control, so a textarea and an input
 * sitting next to each other actually match.
 */
export const FIELD_SURFACE_CLASSES = [
  'w-full border outline-none',
  'bg-[var(--color-surface)] text-[var(--color-text-primary)]',
  'placeholder:text-[var(--color-text-tertiary)]',
  'transition-colors duration-150',
  'disabled:cursor-not-allowed disabled:opacity-60 disabled:bg-[var(--color-surface-container)]',
].join(' ')

export const FIELD_BASE_CLASSES = cx(FIELD_SURFACE_CLASSES, 'rounded-[var(--radius-md)]')

export function fieldStateClasses(invalid: boolean): string {
  return invalid
    ? 'border-[var(--color-error)] focus:shadow-[var(--shadow-error-ring)]'
    : 'border-[var(--color-border)] focus:border-[var(--color-border-focus)] focus:shadow-[var(--shadow-focus-ring)]'
}

/**
 * A single-line text field with its label, hint and error wired together.
 *
 * The id now comes from `useId()`. It used to be derived from the label text
 * (`label.toLowerCase().replace(/\s+/g, '-')`), which collides for any two
 * Chinese labels — Chinese has no spaces, so the replace is a no-op and two
 * different labels can produce the same id, pointing one `<label>` at the other
 * field's input.
 *
 * Across the 76 native inputs this replaces, `aria-invalid` appeared once,
 * `disabled:` styling never, and `focus-visible:` never.
 */
export function Input({
  label,
  hint,
  error,
  required,
  size = 'lg',
  className,
  containerClassName,
  unit,
  actions,
  id,
  'aria-describedby': describedBy,
  disabled,
  ...props
}: InputProps) {
  return (
    <Field
      id={id}
      label={label}
      className={containerClassName}
      describedBy={describedBy}
      hint={hint}
      error={error}
      required={required}
    >
      {(control) => {
        const input = (
          <input
            {...control}
            disabled={disabled}
            required={required}
            aria-invalid={error ? true : undefined}
            className={cx(FIELD_BASE_CLASSES, FIELD_SIZE_CLASSES[size], fieldStateClasses(!!error), className)}
            {...props}
          />
        )
        if (!unit && !actions) return input
        return (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="flex min-w-0 grow basis-36 items-center gap-1.5">
              {input}
              {unit && <span className="shrink-0 text-xs text-[var(--color-text-tertiary)]">{unit}</span>}
            </div>
            {actions && <div className="flex gap-2">{actions}</div>}
          </div>
        )
      }}
    </Field>
  )
}
