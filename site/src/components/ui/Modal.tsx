import type { ReactNode } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { X } from 'lucide-react'
import { IconButton } from './Button'
import './modal.css'

type ModalProps = {
  title: string
  closeLabel: string
  onClose: () => void
  children: ReactNode
  actions?: ReactNode
  className?: string
  initialFocus?: Dialog.Popup.Props['initialFocus']
  finalFocus?: Dialog.Popup.Props['finalFocus']
}

export function Modal({ title, closeLabel, onClose, children, actions, className = '', initialFocus, finalFocus }: ModalProps) {
  return (
    <Dialog.Root defaultOpen onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="ui-backdrop" />
        <Dialog.Popup className={`ui-modal ${className}`} initialFocus={initialFocus} finalFocus={finalFocus}>
          <div className="ui-modal__header">
            <Dialog.Title>{title}</Dialog.Title>
            {actions}
            <Dialog.Close render={<IconButton aria-label={closeLabel} />}>
              <X size={20} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
