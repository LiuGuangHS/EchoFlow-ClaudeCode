import { forwardRef, type ReactNode, type TextareaHTMLAttributes } from 'react'

import { Field } from './Field'
import { cx } from '@/lib/cx'
import { FIELD_BASE_CLASSES, fieldStateClasses } from './Input'

export type TextAreaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  label?: string
  hint?: ReactNode
  error?: string
  required?: boolean
  containerClassName?: string
}

/**
 * A multi-line text field, matching `Input` in every respect except height.
 *
 * All 13 textareas in the app were unlabeled and had no id, so clicking their
 * label — where one existed — did not focus them, and a screen reader
 * encountered them as anonymous edit boxes.
 *
 * Forwards its ref to the `<textarea>` so callers can focus it and place the
 * caret, e.g. an inline editor that opens with the cursor at the end.
 */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea({
  label,
  hint,
  error,
  required,
  rows = 4,
  className,
  containerClassName,
  id,
  'aria-describedby': describedBy,
  disabled,
  ...props
}, ref) {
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
      {(control) => (
        <textarea
          ref={ref}
          {...control}
          rows={rows}
          disabled={disabled}
          required={required}
          aria-invalid={error ? true : undefined}
          className={cx(FIELD_BASE_CLASSES, 'px-2.5 py-2 text-sm leading-6', fieldStateClasses(!!error), className)}
          {...props}
        />
      )}
    </Field>
  )
})
