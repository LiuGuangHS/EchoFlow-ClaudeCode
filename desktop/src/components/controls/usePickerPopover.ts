import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'

import { useDismissable } from '@/hooks/useDismissable'
import { resolveVerticalPlacement } from '@/lib/verticalPlacement'

type PickerOptions = {
  open: boolean
  sheet?: boolean
  capture?: boolean
  triggerRef: RefObject<HTMLElement>
  anchorRef?: RefObject<HTMLElement>
  panelRef: RefObject<HTMLElement>
  onClose: () => void
  align: 'start' | 'end'
  width: number
  gap: number
  margin: number
  preferredHeight: number
  maxHeight?: number
  preferAbove?: boolean
}

// Picker contents change height after opening (filtering, async results, folder
// navigation). Pin the near edge to the anchor independently of the list height.
export function usePickerPopover({
  open,
  sheet = false,
  capture = true,
  triggerRef,
  anchorRef = triggerRef,
  panelRef,
  onClose,
  align,
  width,
  gap,
  margin,
  preferredHeight,
  maxHeight = Infinity,
  preferAbove = false,
}: PickerOptions) {
  const [position, setPosition] = useState<CSSProperties | null>(null)

  useLayoutEffect(() => {
    if (!open || sheet) {
      setPosition(null)
      return
    }

    const measure = (event?: Event) => {
      if (event?.target instanceof Node && panelRef.current?.contains(event.target)) return
      const viewportHeight = window.innerHeight
      // A slider can outlive its trigger while the model row is replaced.
      const rect = anchorRef.current?.getBoundingClientRect() ?? {
        top: viewportHeight / 2,
        bottom: viewportHeight / 2,
        left: margin,
        right: window.innerWidth - margin,
      }
      const panelWidth = Math.min(width, Math.max(0, window.innerWidth - margin * 2))
      const left = align === 'start' ? rect.left : rect.right - panelWidth
      const roomAbove = rect.top - gap - margin
      const placement = preferAbove && roomAbove >= preferredHeight
        ? { direction: 'up', edge: rect.top - gap, maxHeight: Math.floor(roomAbove) }
        : resolveVerticalPlacement(rect, { viewportHeight, preferredHeight, gap, margin })

      setPosition({
        width: panelWidth,
        left: Math.max(margin, Math.min(left, window.innerWidth - margin - panelWidth)),
        maxHeight: Math.min(maxHeight, placement.maxHeight),
        ...(placement.direction === 'down'
          ? { top: placement.edge }
          : { bottom: viewportHeight - placement.edge }),
      })
    }

    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [open, sheet, anchorRef, panelRef, align, width, gap, margin, preferredHeight, maxHeight, preferAbove])

  const closePicker = () => {
    onClose()
    // The sheet restores its own opener, which can be outside the trigger row.
    if (!sheet && panelRef.current) triggerRef.current?.focus({ preventScroll: true })
  }

  useDismissable({
    open,
    refs: [panelRef],
    capture,
    triggerRef: anchorRef,
    stopEscapePropagation: true,
    onDismiss: (reason) => {
      if (reason === 'escape') closePicker()
      else onClose()
    },
  })

  return { position, closePicker }
}
