import { useRef, type ReactElement } from 'react'
import { Popover } from '@base-ui/react/popover'
import { Slider } from '@base-ui/react/slider'

import { supportsClaudeFast, supportsClaudeXHigh, type FastModeStatus } from '../../../../src/shared/runtimeModes'
import { useTranslation } from '../../i18n'
import type { ReasoningEffortLevel } from '../../types/settings'
import { COMPOSER_MENU_SECTION, COMPOSER_POPOVER } from '@/components/chat/composerMenuStyles'
import { Switch } from '@/components/ui/Switch'

type Props<T extends string> = {
  children: ReactElement<{ disabled?: boolean }>
  open?: boolean
  onOpenChange?: (open: boolean) => void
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
  ariaLabel?: string
}

export function ReasoningEffortPopover<T extends string = ReasoningEffortLevel>({
  open,
  children,
  onOpenChange,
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
  ariaLabel,
}: Props<T>) {
  const t = useTranslation()
  const label = ariaLabel ?? t('model.effort')
  const containerRef = useRef<HTMLElement | null>(null)
  const sliderRef = useRef<HTMLInputElement | null>(null)
  const lastChange = useRef<T | null>(null)
  const selectedIndex = value === null ? -1 : options.indexOf(value)
  const maxIndex = options.length - 1

  if (!options.length) return children

  return (
    // In 1.10, trap-focus dismisses on outside press. Without a Close part
    // Base UI keeps the non-modal Tab guards and does not trap focus.
    <Popover.Root open={open} onOpenChange={onOpenChange} modal="trap-focus">
      <Popover.Trigger
        render={children}
        disabled={children.props.disabled}
        ref={(trigger: HTMLElement | null) => {
          // Modal's Tab trap only recognizes descendants of the dialog.
          containerRef.current = trigger?.closest<HTMLElement>('[aria-modal="true"]') ?? document.body
        }}
      />
      <Popover.Portal container={containerRef}>
        <Popover.Positioner
          positionMethod="fixed"
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          className="z-[var(--z-popover)]"
        >
          <Popover.Popup
            initialFocus={sliderRef}
            data-testid="reasoning-effort-popover"
            className={COMPOSER_POPOVER}
            style={{ width: 320, maxWidth: 'var(--available-width)', maxHeight: 'var(--available-height)', overflowY: 'auto' }}
          >
            <div data-testid="reasoning-effort-header" className={COMPOSER_MENU_SECTION}>
              <Popover.Title render={<span />} data-testid="reasoning-effort-context-label">{label}</Popover.Title>
            </div>
            <Slider.Root
              value={selectedIndex}
              max={Math.max(1, maxIndex)}
              thumbAlignment="edge-client-only"
              largeStep={1}
              onValueChange={(index, details) => {
                // Base UI clamps an unset value to zero before stepping. The first
                // step from Default should select the first supported level.
                const fromDefault = selectedIndex < 0
                  && details.reason === 'keyboard'
                  && details.event.key !== 'End'
                const next = options[fromDefault || maxIndex === 0 ? 0 : index]
                // A single touch move can report the same stop twice before React
                // renders the controlled value. Deduplicate only within this gesture.
                if (next === undefined || next === value) return
                if (details.reason === 'drag' && next === lastChange.current) return
                lastChange.current = next
                onChange(next)
              }}
              onValueCommitted={() => { lastChange.current = null }}
            >
              <Slider.Control
                data-testid="reasoning-effort-track"
                className="relative mx-1 mb-1 mt-0.5 grid h-[30px] touch-none cursor-pointer gap-0.5 rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] p-0.5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--color-border-focus)] forced-colors:has-[:focus-visible]:outline"
                style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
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
                          ? 'bg-[var(--color-surface-container-lowest)] font-medium text-[var(--color-text-primary)] shadow-[var(--shadow-segment)] forced-colors:underline forced-colors:underline-offset-4'
                          : 'text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)]'
                      }`}
                    >
                      {labels[option]}
                    </span>
                  )
                })}
                {/* Inset by half a segment. The unpainted thumb must accept
                    initial focus even before the positioner has measured it. */}
                <Slider.Thumb
                  className="pointer-events-none h-full"
                  style={{ width: `${100 / Math.max(2, options.length)}%`, visibility: 'visible' }}
                  aria-label={label}
                  aria-valuetext={value === null ? t('model.effortUnset') : labels[value]}
                  inputRef={(input) => {
                    sliderRef.current = input
                    if (!input) return
                    // The native range clamps Default to 0. Expose only actual model stops.
                    input.setAttribute('aria-valuemin', '0')
                    input.setAttribute('aria-valuemax', String(maxIndex))
                    if (selectedIndex < 0) input.removeAttribute('aria-valuenow')
                    else input.setAttribute('aria-valuenow', String(selectedIndex))
                  }}
                />
              </Slider.Control>
            </Slider.Root>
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
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
