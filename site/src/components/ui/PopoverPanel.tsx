import { Popover } from '@base-ui/react/popover'
import type { ReactNode } from 'react'
import './popover.css'

type PanelProps = {
  label: string
  className: string
  anchor?: Popover.Positioner.Props['anchor']
  children: ReactNode
}

export function PopoverPanel({ label, className, anchor, children }: PanelProps) {
  return (
    <Popover.Portal>
      <Popover.Positioner
        className="ui-positioner"
        anchor={anchor}
        align="end"
        sideOffset={10}
        collisionPadding={12}
      >
        <Popover.Popup aria-label={label} className={`ui-popover ${className}`}>
          {children}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  )
}
