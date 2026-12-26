import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import type { HTMLProps } from '@base-ui/react/types'
import { useRender } from '@base-ui/react/use-render'
import { cloneElement, useEffect, useId, useRef, type ReactElement, type ReactNode } from 'react'

import type { AnchoredPlacement } from '@/hooks/useAnchoredPosition'
import { cx } from '@/lib/cx'

export type TooltipProps = {
  content: ReactNode
  /**
   * The element the tooltip describes. Receives the hover/focus handlers and
   * `aria-describedby`, so it must forward props to a DOM node.
   */
  children: ReactElement<Record<string, unknown>>
  placement?: AnchoredPlacement
  /** Hover delay, in ms. Prevents flicker when sweeping the cursor. */
  delay?: number
  disabled?: boolean
  className?: string
  appearance?: 'inverse' | 'surface'
}

function TooltipAnchor({ children, triggerProps, descriptionId }: {
  children: TooltipProps['children']
  triggerProps: HTMLProps<HTMLElement>
  descriptionId?: string
}) {
  // Base UI starts its hover delay on movement. Start it on entry so a
  // stationary pointer also gets a hint, without firing the child's mousemove.
  const { onMouseMove, ...props } = triggerProps
  // The child's own props take precedence in useRender. Append the hint to
  // existing descriptions on the child, leaving events and refs to Base UI.
  const describedBy = children.props['aria-describedby']
  return useRender({
    render: descriptionId
      ? cloneElement(children, { 'aria-describedby': [describedBy, descriptionId].filter(Boolean).join(' ') })
      : children,
    props: { ...props, onMouseEnter: onMouseMove },
  })
}

/**
 * A hover/focus tooltip.
 *
 * Replaces five implementations that differed in trigger (hover only, hover
 * plus focus, click), in z-index (four values), and in whether they were
 * reachable by keyboard at all.
 *
 * Uses `aria-describedby` rather than `aria-label`: a tooltip supplements the
 * element's name, it does not replace it. Overwriting the name is how an icon
 * button ends up announced as its tooltip text instead of its action.
 *
 * For a plain text hint on an icon button, prefer `IconButton`'s built-in
 * `title` — it costs no JavaScript. Reach for this when the content is rich or
 * the anchor needs flipping.
 */
export function Tooltip({
  content,
  children,
  placement = 'top-start',
  delay = 300,
  disabled = false,
  className,
  appearance = 'inverse',
}: TooltipProps) {
  const tooltipId = useId()
  const actionsRef = useRef<BaseTooltip.Root.Actions>(null)

  // Disabling closes a visible popup. Also cancel a pending hover so it
  // cannot open after a quick disable/enable cycle.
  useEffect(() => {
    if (disabled) actionsRef.current?.close()
  }, [disabled])

  return (
    <BaseTooltip.Root actionsRef={actionsRef} disabled={disabled} disableHoverablePopup>
      <BaseTooltip.Trigger
        delay={Math.max(0, delay)}
        render={(props, { open }) => (
          <TooltipAnchor triggerProps={props} descriptionId={open ? tooltipId : undefined}>
            {children}
          </TooltipAnchor>
        )}
      />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner
          positionMethod="fixed"
          side={placement.startsWith('top') ? 'top' : 'bottom'}
          align={placement.endsWith('end') ? 'end' : 'start'}
          sideOffset={6}
          collisionPadding={8}
          style={{ zIndex: 'var(--z-tooltip)' }}
        >
          <BaseTooltip.Popup
            id={tooltipId}
            role="tooltip"
            className={({ open }) => cx(
              'pointer-events-none max-w-xs rounded-[var(--radius-md)] px-2 py-1',
              appearance === 'surface'
                ? 'border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] text-[var(--color-text-primary)] text-[13px] leading-5'
                : 'bg-[var(--color-inverse-surface)] text-[var(--color-inverse-on-surface)] text-xs leading-5 shadow-[var(--shadow-dropdown)]',
              open ? 'animate-overlay-in' : 'hidden',
              className,
            )}
          >
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  )
}
