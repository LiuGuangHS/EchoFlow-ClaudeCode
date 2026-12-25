import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, RefreshCw } from 'lucide-react'
import { IconButton } from '@/components/ui/IconButton'
import { useUIStore } from '../../stores/uiStore'
import { useTranslation } from '../../i18n'
import { useOpenTargetStore } from '../../stores/openTargetStore'
import { useDismissable } from '@/hooks/useDismissable'
import { useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useMenuKeyboard } from '@/components/workbench/menuKeyboard'
import { TargetIcon } from '@/components/composite/TargetIcon'

type Props = {
  path: string | null | undefined
}

export function OpenProjectMenu({ path }: Props) {
  const t = useTranslation()
  const targets = useOpenTargetStore((state) => state.targets)
  const primaryTargetId = useOpenTargetStore((state) => state.primaryTargetId)
  const ensureTargets = useOpenTargetStore((state) => state.ensureTargets)
  const refreshTargets = useOpenTargetStore((state) => state.refreshTargets)
  const loadFailed = useOpenTargetStore((state) => !state.loading && !!state.error && !state.targets.length)
  const openTarget = useOpenTargetStore((state) => state.openTarget)
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const hasMenu = targets.length > 1
  const menuOpen = open && hasMenu && !!path

  useEffect(() => {
    if (path) void ensureTargets()
  }, [ensureTargets, path])

  useEffect(() => {
    setOpen(false)
  }, [path, hasMenu])

  const handleDismiss = useCallback(() => setOpen(false), [])

  const position = useAnchoredPosition({
    open: menuOpen,
    anchorRef: buttonRef,
    floatingRef: menuRef,
    placement: 'bottom-end',
    viewportMargin: 12,
    // The trigger lives in the top bar. Keep it reachable above a scrolling list.
    flip: false,
    clampHeight: true,
  })
  const onKeyDown = useMenuKeyboard({
    open: menuOpen && position.ready,
    menuRef,
    triggerRef: buttonRef,
    onClose: handleDismiss,
  })
  useDismissable({
    open: menuOpen,
    closeOnViewportChange: true,
    refs: [menuRef],
    triggerRef: buttonRef,
    onDismiss: handleDismiss,
  })

  const primaryTarget = useMemo(
    () => targets.find((target) => target.id === primaryTargetId) ?? targets[0] ?? null,
    [primaryTargetId, targets],
  )

  const handleOpenTarget = async (targetId: string) => {
    if (!path) return
    handleDismiss()
    try {
      await openTarget(targetId, path)
    } catch {
      useUIStore.getState().addToast({ type: 'error', message: t('openProject.openFailed') })
    }
  }

  if (!path) return null
  if (loadFailed) {
    return (
      <IconButton
        label={t('openProject.retryTargets')}
        icon={<RefreshCw size={14} />}
        size="sm"
        onClick={() => void refreshTargets()}
      />
    )
  }
  if (!primaryTarget) return null

  const buttonLabel = hasMenu
    ? t('openProject.openProject')
    : t('openProject.openIn', { target: primaryTarget.label })

  return (
    <div className="relative flex items-center">
      <button
        ref={buttonRef}
        type="button"
        aria-label={buttonLabel}
        aria-haspopup={hasMenu ? 'menu' : undefined}
        aria-expanded={hasMenu ? menuOpen : undefined}
        title={buttonLabel}
        onClick={() => {
          if (hasMenu) {
            setOpen((value) => !value)
            return
          }
          void handleOpenTarget(primaryTarget.id)
        }}
        className={`inline-flex h-7 items-center justify-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] text-[var(--color-text-tertiary)] transition-[background-color,color,border-color,box-shadow] duration-150 ease-out hover:border-[var(--color-outline)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface)] ${
          hasMenu
            ? 'min-w-[2.75rem] px-1.5 hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
            : 'w-7 hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
        }`}
      >
        <TargetIcon target={primaryTarget} />
        {hasMenu && <ChevronDown size={12} strokeWidth={2} aria-hidden="true" />}
      </button>

      {menuOpen ? createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={buttonLabel}
          onKeyDown={onKeyDown}
          className="z-[var(--z-dropdown)] min-w-[min(220px,calc(100vw-24px))] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] p-1 shadow-[var(--shadow-dropdown)]"
          style={position.style}
        >
          {targets.map((target) => (
            <button
              key={target.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => void handleOpenTarget(target.id)}
              className="flex h-9 w-full items-center gap-2.5 rounded-[var(--radius-sm)] px-2 text-left text-[13px] text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:bg-[var(--color-surface-hover)]"
            >
              <span className="flex h-6 w-6 items-center justify-center text-[var(--color-text-secondary)]">
                <TargetIcon target={target} size={20} />
              </span>
              <span className="min-w-0 truncate">{target.label}</span>
            </button>
          ))}
        </div>,
        document.body,
      ) : null}
    </div>
  )
}
