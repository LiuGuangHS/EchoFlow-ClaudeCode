import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Menu } from '@base-ui/react/menu'
import { ChevronDown, RefreshCw } from 'lucide-react'
import { IconButton } from '@/components/ui/IconButton'
import { Spinner } from '@/components/ui/Spinner'
import { useUIStore } from '../../stores/uiStore'
import { useTranslation } from '../../i18n'
import { useOpenTargetStore } from '../../stores/openTargetStore'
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
  const loadFailed = useOpenTargetStore((state) => !!state.error && !state.targets.length)
  const openTarget = useOpenTargetStore((state) => state.openTarget)
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const firstItemRef = useRef<HTMLElement>(null)
  const retryFocused = useRef(false)
  const [retrying, setRetrying] = useState(false)
  const hasMenu = targets.length > 1
  const primaryTarget = targets.find((target) => target.id === primaryTargetId) ?? targets[0]

  useEffect(() => {
    if (path) void ensureTargets()
  }, [ensureTargets, path])

  useEffect(() => {
    setOpen(false)
  }, [path, hasMenu])

  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    window.addEventListener('resize', close)
    return () => window.removeEventListener('resize', close)
  }, [open])

  // A successful discovery can replace the retry button with a new menu trigger.
  useLayoutEffect(() => {
    if (retryFocused.current && primaryTarget) buttonRef.current?.focus({ preventScroll: true })
    if (primaryTarget || !path) retryFocused.current = false
  }, [primaryTarget, path])

  const retry = async () => {
    if (retrying) return
    setRetrying(true)
    try {
      await refreshTargets()
    } finally {
      setRetrying(false)
    }
  }

  const handleOpenTarget = async (targetId: string) => {
    if (!path) return
    try {
      await openTarget(targetId, path)
    } catch {
      useUIStore.getState().addToast({ type: 'error', message: t('openProject.openFailed') })
    }
  }

  if (!path) return null
  if (loadFailed || (retrying && !primaryTarget)) {
    return (
      <IconButton
        label={t('openProject.retryTargets')}
        icon={retrying ? <Spinner size={14} /> : <RefreshCw size={14} />}
        size="sm"
        aria-busy={retrying || undefined}
        aria-disabled={retrying || undefined}
        onFocus={() => { retryFocused.current = true }}
        onBlur={() => { retryFocused.current = false }}
        onClick={() => void retry()}
      />
    )
  }
  if (!primaryTarget) return null

  if (!hasMenu) {
    return (
      <IconButton
        ref={buttonRef}
        label={t('openProject.openIn', { target: primaryTarget.label })}
        size="sm"
        tone="muted"
        bordered
        icon={<TargetIcon target={primaryTarget} />}
        onClick={() => void handleOpenTarget(primaryTarget.id)}
      />
    )
  }

  const buttonLabel = t('openProject.openProject')
  return (
    <Menu.Root modal={false} open={open} onOpenChange={setOpen}>
      <Menu.Trigger
        ref={buttonRef}
        type="button"
        aria-label={buttonLabel}
        title={buttonLabel}
        className="inline-flex h-7 min-w-[2.75rem] items-center justify-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-1.5 text-[var(--color-text-tertiary)] transition-[background-color,color,border-color,box-shadow] duration-150 ease-out hover:border-[var(--color-outline)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface)]"
      >
        <TargetIcon target={primaryTarget} />
        <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          positionMethod="fixed"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          collisionAvoidance={{ side: 'none', align: 'shift' }}
          className="z-[var(--z-dropdown)]"
        >
          <Menu.Popup
            aria-label={buttonLabel}
            onFocus={(event) => {
              // Pointer opens focus the popup itself. Start on the first command.
              if (event.target === event.currentTarget) firstItemRef.current?.focus({ preventScroll: true })
            }}
            className="max-h-[var(--available-height)] min-w-[min(220px,calc(100vw-24px))] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] p-1 shadow-[var(--shadow-dropdown)]"
          >
            {targets.map((target, index) => (
              <Menu.Item
                key={target.id}
                ref={index === 0 ? firstItemRef : undefined}
                label={target.label}
                onClick={() => void handleOpenTarget(target.id)}
                className="flex h-9 w-full items-center gap-2.5 rounded-[var(--radius-sm)] px-2 text-left text-[13px] text-[var(--color-text-primary)] focus:outline-hidden data-[highlighted]:bg-[var(--color-surface-hover)] focus-visible:bg-[var(--color-surface-hover)] forced-colors:data-[highlighted]:underline"
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center text-[var(--color-text-secondary)]">
                  <TargetIcon target={target} size={20} />
                </span>
                <span className="min-w-0 truncate">{target.label}</span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
