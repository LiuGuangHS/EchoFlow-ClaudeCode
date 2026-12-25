import { useId, type ReactNode } from 'react'
import { cx } from '@/lib/cx'

type FieldProps = {
  id?: string
  label?: string
  required?: boolean
  className?: string
  hint?: ReactNode
  error?: string
  describedBy?: string
  children: (control: { id: string; 'aria-describedby'?: string }) => ReactNode
}

/** Label and feedback shared by native controls, including externally described fields. */
export function Field({ id, label, required, hint, error, describedBy, className, children }: FieldProps) {
  const generatedId = useId()
  const controlId = id ?? generatedId
  const feedbackId = error ? `${controlId}-error` : hint ? `${controlId}-hint` : undefined
  const description = [describedBy, feedbackId].filter(Boolean).join(' ') || undefined

  return (
    <div className={cx('flex min-w-0 flex-col gap-1', className)}>
      {label && (
        <label htmlFor={controlId} className="text-sm font-medium text-[var(--color-text-primary)]">
          {label}
          {required && <span className="ml-0.5 text-[var(--color-error)]">*</span>}
        </label>
      )}
      {children({ id: controlId, 'aria-describedby': description })}
      {feedbackId && (
        <p
          id={feedbackId}
          role={error ? 'alert' : undefined}
          className={cx('break-words text-xs', error ? 'text-[var(--color-error)]' : 'text-[var(--color-text-tertiary)]')}
        >
          {error || hint}
        </p>
      )}
    </div>
  )
}
