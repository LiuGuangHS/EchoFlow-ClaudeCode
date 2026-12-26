import { Menu } from '@base-ui/react/menu'
import { Plus } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { useTranslation } from '@/i18n'
import type { WorkspaceDock } from '@/lib/workspace/types'
import { WorkspaceLauncher, type WorkspaceLauncherProps } from './WorkspaceLauncher'

export type WorkspaceAddMenuProps = Omit<WorkspaceLauncherProps, 'variant' | 'dock'> & {
  dock: WorkspaceDock
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** The empty dock owns a launcher; the + button owns a menu over its current content. */
export function WorkspaceAddMenu({ open, onOpenChange, ...launcher }: WorkspaceAddMenuProps) {
  const t = useTranslation()
  const label = t('workspace.tabAdd')
  const menuRef = useRef<HTMLDivElement>(null)
  const returnToTrigger = useRef(false)

  useEffect(() => {
    if (!open) return
    const close = () => {
      returnToTrigger.current = !!menuRef.current?.contains(document.activeElement)
      onOpenChange(false)
    }
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      close()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [open, onOpenChange])

  return (
    <Menu.Root
      open={open}
      onOpenChange={(nextOpen, { reason }) => {
        // Escape and a second press can precede the first focus frame. A resource
        // selection or an outside press already has its own focus destination.
        returnToTrigger.current = !nextOpen && (reason === 'escape-key' || reason === 'trigger-press')
        onOpenChange(nextOpen)
      }}
      modal={false}
      loopFocus={false}
    >
      <Menu.Trigger render={
        <IconButton
          icon={<Plus size={16} strokeWidth={1.75} />}
          label={label}
          size="sm"
          tone="muted"
          data-testid={`workspace-add-tab-${launcher.dock}`}
          pressed={open}
        />
      } />
      <Menu.Portal>
        <Menu.Positioner
          positionMethod="fixed"
          align="start"
          sideOffset={1}
          collisionPadding={6}
          collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
          className="z-[var(--z-dropdown)]"
        >
          <Menu.Popup
            ref={menuRef}
            finalFocus={() => returnToTrigger.current}
            aria-label={label}
            data-testid="workspace-add-menu"
            onFocus={(event) => {
              // Pointer opens can focus the popup itself. Keyboard opens already target an item.
              if (event.target === event.currentTarget) {
                event.currentTarget.querySelector<HTMLElement>('[role="menuitem"]:enabled')?.focus({ preventScroll: true })
              }
            }}
            className="w-[260px] max-w-[calc(100vw-12px)] max-h-[var(--available-height)] overflow-y-auto overscroll-contain rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] p-1 shadow-[var(--shadow-dropdown)]"
          >
            <WorkspaceLauncher variant="menu" {...launcher} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
