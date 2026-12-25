import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

import { supportsClaudeFast, supportsClaudeXHigh, type FastModeStatus } from '../../../../src/shared/runtimeModes'
import { usePickerPopover } from './usePickerPopover'
import { useTranslation } from '../../i18n'
import type { ReasoningEffortLevel } from '../../types/settings'
import { COMPOSER_MENU_SECTION, COMPOSER_POPOVER } from '@/components/chat/composerMenuStyles'
import { Switch } from '@/components/ui/Switch'

type Props<T extends string> = {
  open: boolean
  anchorRef: React.RefObject<HTMLElement>
  /** Effort levels, optionally led by a non-level stop such as "inherit". */
  options: T[]
  /** `null` when nothing is chosen yet: no stop is highlighted. */
  value: T | null
  labels: Record<T, string>
  onChange: (value: T) => void
  claudeModel?: string
  ultracode?: boolean
  onUltracodeChange?: (enabled: boolean) => void
  fastMode?: boolean
  fastModeStatus?: FastModeStatus
  onFastModeChange?: (enabled: boolean) => void
  onClose: () => void
  ariaLabel?: string
}

export function ReasoningEffortPopover<T extends string = ReasoningEffortLevel>({
  open,
  anchorRef,
  options,
  value,
  labels,
  onChange,
  claudeModel,
  ultracode = false,
  onUltracodeChange,
  fastMode = false,
  fastModeStatus,
  onFastModeChange,
  onClose,
  ariaLabel,
}: Props<T>) {
  const t = useTranslation()
  // The default used to be a hardcoded Chinese literal, so a caller that left
  // `ariaLabel` off announced the slider in Chinese under every locale.
  const label = ariaLabel ?? t('model.effort')
  const popoverRef = useRef<HTMLDivElement>(null)
  const sliderRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)
  const selectedIndex = value === null ? -1 : options.indexOf(value)
  const maxIndex = Math.max(0, options.length - 1)
  const { position } = usePickerPopover({
    open: open && options.length > 0,
    triggerRef: anchorRef,
    panelRef: popoverRef,
    onClose,
    align: 'end',
    width: 320,
    margin: 16,
    gap: 8,
    preferredHeight: 180,
    preferAbove: true,
    capture: false,
  })

  const visible = open && !!position && options.length > 0
  useLayoutEffect(() => {
    if (visible) sliderRef.current?.focus({ preventScroll: true })
    else draggingRef.current = false
  }, [visible])

  if (!visible) return null

  const selectFromClientX = (clientX: number) => {
    const rect = sliderRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0) return
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    const nextIndex = Math.round(ratio * maxIndex)
    const nextValue = options[nextIndex]
    if (nextValue && nextValue !== value) onChange(nextValue)
  }

  const moveBy = (offset: number) => {
    const nextIndex = Math.min(maxIndex, Math.max(0, selectedIndex + offset))
    const nextValue = options[nextIndex]
    if (nextValue && nextValue !== value) onChange(nextValue)
  }

  return createPortal(
    <div
      ref={popoverRef}
      data-testid="reasoning-effort-popover"
      className={`fixed z-[var(--z-popover)] ${COMPOSER_POPOVER}`}
      style={{ ...position, overflowY: 'auto' }}
    >
      <div data-testid="reasoning-effort-header" className={COMPOSER_MENU_SECTION}>
        <span data-testid="reasoning-effort-context-label">{label}</span>
      </div>

      {/* A five-way segmented control that keeps the slider semantics: one
          tab stop, arrow keys step, Home/End jump, and a press or drag picks
          the nearest segment. The segments are its visual, so they are not
          separate controls. */}
      <div
        ref={sliderRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={maxIndex}
        aria-valuenow={selectedIndex >= 0 ? selectedIndex : undefined}
        aria-valuetext={value === null ? undefined : labels[value]}
        className="mx-1 mb-1 mt-0.5 grid h-[30px] touch-none cursor-pointer gap-0.5 rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
        onClick={(event) => selectFromClientX(event.clientX)}
        onPointerDown={(event) => {
          draggingRef.current = true
          event.currentTarget.setPointerCapture?.(event.pointerId)
          selectFromClientX(event.clientX)
        }}
        onPointerMove={(event) => {
          if (draggingRef.current) selectFromClientX(event.clientX)
        }}
        onPointerUp={(event) => {
          if (!draggingRef.current) return
          draggingRef.current = false
          selectFromClientX(event.clientX)
          event.currentTarget.releasePointerCapture?.(event.pointerId)
        }}
        onPointerCancel={() => {
          draggingRef.current = false
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
            event.preventDefault()
            moveBy(-1)
          } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
            event.preventDefault()
            moveBy(1)
          } else if (event.key === 'Home') {
            event.preventDefault()
            const firstValue = options[0]
            if (firstValue && firstValue !== value) onChange(firstValue)
          } else if (event.key === 'End') {
            event.preventDefault()
            const lastValue = options[maxIndex]
            if (lastValue && lastValue !== value) onChange(lastValue)
          }
        }}
      >
        {options.map((option, index) => {
          const selected = index === selectedIndex
          return (
            <span
              key={option}
              data-testid="reasoning-effort-stop"
              data-selected={selected || undefined}
              title={labels[option]}
              // The lifted segment of `SegmentedControl`: the selected step sits
              // on the popover's own white with the segment shadow; the rest are
              // tertiary type on the sunken track.
              className={`flex min-w-0 items-center justify-center truncate rounded-[var(--radius-xs)] px-1 text-xs transition-colors ${
                selected
                  ? 'bg-[var(--color-surface-container-lowest)] font-medium text-[var(--color-text-primary)] shadow-[var(--shadow-segment)]'
                  : 'text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              {labels[option]}
            </span>
          )
        })}
      </div>
      {onFastModeChange && (
        <div className="mt-1 border-t border-[var(--color-border)] px-2 py-2">
          <Switch
            size="sm"
            checked={fastMode}
            onChange={onFastModeChange}
            label={claudeModel ? 'Claude Fast' : t('model.openAIFastMode')}
            disabled={!!claudeModel && !supportsClaudeFast(claudeModel)}
            description={claudeModel
              ? t(supportsClaudeFast(claudeModel) ? 'model.claudeFastDescription' : 'model.claudeFastUnavailable')
              : t('model.openAIFastModeDescription')}
          />
          {fastMode && (
            <div role="status" className="mt-1 text-xs text-[var(--color-text-secondary)]">
              {fastModeStatus === 'cooldown' ? t('model.fastCooldown')
                : fastModeStatus === 'unavailable' ? t('model.fastUnavailable')
                : !fastModeStatus || fastModeStatus === 'unconfirmed' ? t('model.fastUnconfirmed')
                : t('model.fastTier', { tier: fastModeStatus })}
            </div>
          )}
        </div>
      )}
      {claudeModel && onUltracodeChange && (
        <div className="border-t border-[var(--color-border)] px-2 py-2">
          <Switch
            size="sm"
            label="Ultracode"
            checked={ultracode}
            disabled={!supportsClaudeXHigh(claudeModel)}
            description={t(supportsClaudeXHigh(claudeModel) ? 'model.ultracodeDescription' : 'model.ultracodeUnavailable')}
            onChange={onUltracodeChange}
          />
        </div>
      )}
    </div>,
    document.body,
  )
}
