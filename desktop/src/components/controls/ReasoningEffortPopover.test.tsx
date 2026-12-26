import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { ReasoningEffortPopover } from './ReasoningEffortPopover'
import { useSettingsStore } from '../../stores/settingsStore'

const options = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const labels = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
}

beforeEach(() => {
  useSettingsStore.setState({ locale: 'zh' })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type EffortProps = React.ComponentProps<typeof ReasoningEffortPopover<string>>

function renderPopover(overrides: Partial<EffortProps> = {}, nested = false) {
  const anchorRef = createRef<HTMLButtonElement>()
  const onChange = vi.fn()
  const onClose = vi.fn()
  const onDialogClose = vi.fn()
  const content = (props: Partial<EffortProps>) => (
    <>
      <button>前一项</button>
      <ReasoningEffortPopover
        options={[...options]}
        value="xhigh"
        labels={labels}
        onChange={onChange}
        onOpenChange={(open) => { if (!open) onClose() }}
        {...props}
      >
        <Button ref={anchorRef}>5.6 Sol 极高</Button>
      </ReasoningEffortPopover>
      <button>外部区域</button>
    </>
  )
  const view = render(nested ? <Modal open onClose={onDialogClose}>{content(overrides)}</Modal> : content(overrides))
  fireEvent.click(screen.getByRole('button', { name: '5.6 Sol 极高' }))
  return { anchorRef, onChange, onClose, onDialogClose, rerender: (props: Partial<EffortProps>) => view.rerender(content(props)) }
}

// jsdom dispatches Tab but does not perform its native focus traversal.
async function tab(shiftKey = false) {
  const current = document.activeElement as HTMLElement
  if (fireEvent.keyDown(current, { key: 'Tab', shiftKey })) {
    const stops = Array.from(document.querySelectorAll<HTMLElement>('button,input,[tabindex]'))
      .filter((node) => node.tabIndex >= 0 && !node.matches(':disabled'))
    await act(async () => stops[stops.indexOf(current) + (shiftKey ? -1 : 1)]?.focus())
  }
}

describe('ReasoningEffortPopover', () => {
  it('tabs out of a slider-only popup to the control following the trigger', async () => {
    const { onClose } = renderPopover()
    await waitFor(() => expect(screen.getByRole('slider')).toHaveFocus())
    await tab()
    expect(screen.getByRole('button', { name: '外部区域' })).toHaveFocus()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('tabs through both switches in order inside a modal and returns to the next field', async () => {
    const onFastModeChange = vi.fn()
    const onUltracodeChange = vi.fn()
    const { onClose, onDialogClose } = renderPopover({
      claudeModel: 'claude-opus-4-8', onFastModeChange, onUltracodeChange,
    }, true)
    const slider = screen.getByRole('slider')
    const fast = screen.getByRole('switch', { name: 'Claude Fast' })
    const ultra = screen.getByRole('switch', { name: 'Ultracode' })
    await waitFor(() => expect(slider).toHaveFocus())
    await tab()
    expect(fast).toHaveFocus()
    fireEvent.click(fast)
    expect(onFastModeChange).toHaveBeenCalledWith(true)
    await tab()
    expect(ultra).toHaveFocus()
    fireEvent.click(ultra)
    expect(onUltracodeChange).toHaveBeenCalledWith(true)
    await tab(true)
    expect(fast).toHaveFocus()
    await tab(true)
    expect(slider).toHaveFocus()
    expect(onClose).not.toHaveBeenCalled()
    await tab()
    await tab()
    await tab()
    expect(screen.getByRole('button', { name: '外部区域' })).toHaveFocus()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onDialogClose).not.toHaveBeenCalled()
  })

  it('skips unavailable switches when tabbing out', async () => {
    const { onClose } = renderPopover({
      claudeModel: 'claude-sonnet-4-6', onFastModeChange: vi.fn(), onUltracodeChange: vi.fn(),
    })
    await waitFor(() => expect(screen.getByRole('slider')).toHaveFocus())
    expect(screen.getByRole('switch', { name: 'Claude Fast' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toBeDisabled()
    await tab()
    expect(screen.getByRole('button', { name: '外部区域' })).toHaveFocus()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('returns to the trigger on Shift+Tab, then goes back to the preceding field', async () => {
    const { anchorRef, onClose } = renderPopover()
    await waitFor(() => expect(screen.getByRole('slider')).toHaveFocus())
    await tab(true)
    expect(anchorRef.current).toHaveFocus()
    await tab(true)
    expect(screen.getByRole('button', { name: '前一项' })).toHaveFocus()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('returns focus from a switch to the forwarded button ref without closing its modal', async () => {
    const { anchorRef, onDialogClose } = renderPopover({ onFastModeChange: vi.fn() }, true)
    await waitFor(() => expect(screen.getByRole('slider')).toHaveFocus())
    await tab()
    const fast = screen.getByRole('switch')
    expect(fast).toHaveFocus()
    fireEvent.keyDown(fast, { key: 'Escape' })
    await waitFor(() => expect(anchorRef.current).toHaveFocus())
    expect(anchorRef.current).toHaveAttribute('aria-expanded', 'false')
    expect(onDialogClose).not.toHaveBeenCalled()
  })

  it.each([
    ['low', 'high', 'max'],
    ['low', 'max'],
  ])('keeps an unset value unselected until the first supported stop is chosen (%s, %s)', (...levels) => {
    const { onChange, rerender } = renderPopover({ value: null, options: levels })
    const slider = screen.getByRole('slider')
    expect(screen.getAllByTestId('reasoning-effort-stop').every(stop => !stop.hasAttribute('data-selected'))).toBe(true)
    expect(slider).not.toHaveAttribute('aria-valuenow')
    expect(slider).toHaveAttribute('aria-valuetext', '默认')
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    fireEvent.keyDown(slider, { key: 'Home' })
    fireEvent.keyDown(slider, { key: 'End' })
    expect(onChange.mock.calls).toEqual([['low'], ['low'], ['max']])
    rerender({ value: 'low', options: levels })
    expect(slider).toHaveAttribute('aria-valuenow', '0')
    expect(slider).toHaveAttribute('aria-valuetext', '低')
  })

  // 「素」: the effort control is a five-way segmented track inside a menu
  // sheet (white, hairline, `--radius-lg`, dropdown shadow), headed by the
  // section label — the old serif level name over a slider knob is gone.
  it('renders the effort as a segmented track inside the shared menu sheet', () => {
    renderPopover()

    const popover = screen.getByTestId('reasoning-effort-popover')
    expect(popover).toHaveStyle({ width: '320px' })
    expect(popover).toHaveClass('rounded-[var(--radius-lg)]', 'border-[var(--color-border)]', 'shadow-[var(--shadow-dropdown)]', 'p-1')
    expect(popover.querySelectorAll('svg')).toHaveLength(0)
    expect(screen.getByTestId('reasoning-effort-context-label')).toHaveTextContent('推理强度')
    expect(screen.getByTestId('reasoning-effort-header')).toHaveClass('text-[11px]', 'font-semibold')
    const slider = screen.getByRole('slider', { name: '推理强度' })
    const track = screen.getByTestId('reasoning-effort-track')
    expect(track).toContainElement(slider)
    expect(track).toHaveClass('h-[30px]', 'bg-[var(--color-surface-container)]')
    expect(track).toHaveStyle({ gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' })
    expect(screen.getAllByTestId('reasoning-effort-stop').map((stop) => stop.textContent))
      .toEqual(['低', '中', '高', '极高', '最大'])
  })

  it('focuses the slider once and flips below the anchor near the top edge', async () => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(768)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(320)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(80)
    const { anchorRef } = renderPopover()
    const slider = screen.getByRole('slider')
    await waitFor(() => expect(slider).toHaveFocus())
    const anchor = anchorRef.current!
    const measure = vi.spyOn(anchor, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(400, 300, 40, 30))
    fireEvent.resize(window)
    const positioner = screen.getByTestId('reasoning-effort-popover').parentElement!
    await waitFor(() => expect(positioner).toHaveStyle({ transform: 'translate(120px, 212px)' }))
    expect(positioner.style.getPropertyValue('--available-width')).toMatch(/^\d+px$/)
    expect(positioner.style.getPropertyValue('--available-height')).toBe('276px')
    act(() => anchor.focus())
    measure.mockReturnValue(new DOMRect(400, 20, 40, 30))
    fireEvent.scroll(window)
    await waitFor(() => expect(positioner).toHaveStyle({ transform: 'translate(120px, 58px)' }))
    expect(anchor).toHaveFocus()
  })

  it('lifts only the selected segment, from tokens that survive the ink themes', () => {
    renderPopover()

    const stops = screen.getAllByTestId('reasoning-effort-stop')
    const selected = stops.filter((stop) => stop.hasAttribute('data-selected'))
    expect(selected).toHaveLength(1)
    expect(selected[0]).toHaveTextContent('极高')
    // The lifted segment of SegmentedControl, not a terracotta fill: brand is
    // reserved for the send key and selection checks.
    expect(selected[0]).toHaveClass('bg-[var(--color-surface-container-lowest)]', 'shadow-[var(--shadow-segment)]')
    for (const stop of stops) {
      expect(stop.className).not.toMatch(/white/)
      expect(stop.className).not.toMatch(/\/\d+/)
      expect(stop.className).not.toContain('--color-brand')
    }
  })

  it('renders every model-supported stop and exposes the selected localized value', () => {
    renderPopover()

    const slider = screen.getByRole('slider', { name: '推理强度' })
    expect(slider).toHaveAttribute('aria-valuemin', '0')
    expect(slider).toHaveAttribute('aria-valuemax', '4')
    expect(slider).toHaveAttribute('aria-valuenow', '3')
    expect(slider).toHaveAttribute('aria-valuetext', '极高')
    expect(screen.getAllByTestId('reasoning-effort-stop')).toHaveLength(5)
    expect(screen.getByText('极高')).toBeInTheDocument()
    // `--color-border-focus` is the app-wide focus token; the raw brand color
    // here predated it.
    expect(screen.getByTestId('reasoning-effort-track')).toHaveClass('has-[:focus-visible]:ring-2', 'has-[:focus-visible]:ring-[var(--color-border-focus)]')
  })

  it('selects discrete stops by pressing and dragging the track', () => {
    vi.stubGlobal('PointerEvent', MouseEvent)
    const { onChange } = renderPopover()
    const track = screen.getByTestId('reasoning-effort-track')
    expect(track).toHaveClass('touch-none')
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 48))
    fireEvent.pointerDown(track, { clientX: 200, buttons: 1 })
    expect(onChange).toHaveBeenCalledWith('high')
    fireEvent.pointerMove(document, { clientX: 420, buttons: 1 })
    expect(onChange).toHaveBeenLastCalledWith('max')
    fireEvent.pointerCancel(document)
    fireEvent.pointerMove(document, { clientX: 0, buttons: 1 })
    expect(onChange).toHaveBeenLastCalledWith('max')
  })

  it('keeps the outer edges of each equal-width segment in its own stop', () => {
    vi.stubGlobal('PointerEvent', MouseEvent)
    const { onChange } = renderPopover({ value: null })
    const track = screen.getByTestId('reasoning-effort-track')
    const thumb = screen.getByRole('slider').parentElement!
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 30))
    vi.spyOn(thumb, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 60, 30))

    for (const [index, level] of options.entries()) {
      for (const offset of [3, 57]) {
        onChange.mockClear()
        fireEvent.pointerDown(track, { clientX: index * 60 + offset, buttons: 1 })
        expect(onChange).toHaveBeenCalledWith(level)
        fireEvent.pointerUp(document)
      }
    }
  })

  it('allows a sole supported stop without emitting duplicate changes', () => {
    const { onChange, rerender } = renderPopover({ value: null, options: ['high'] })
    const slider = screen.getByRole('slider')
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    rerender({ value: 'high', options: ['high'] })
    expect(slider).toHaveAttribute('aria-valuemax', '0')
    fireEvent.keyDown(slider, { key: 'End' })
    expect(onChange.mock.calls).toEqual([['high']])
  })

  it('maps a touch gesture from the first to the last supported stop', () => {
    const { onChange } = renderPopover({ value: null, options: ['low', 'high', 'max'] })
    const track = screen.getByTestId('reasoning-effort-track')
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 30))
    const start = { identifier: 1, clientX: 10, clientY: 15 }
    const end = { ...start, clientX: 280 }
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      readonly pointerType = 'touch'
    })
    fireEvent.pointerDown(track, { clientX: start.clientX, clientY: start.clientY, buttons: 1 })
    fireEvent.touchStart(track, { changedTouches: [start], touches: [start] })
    // Touch browsers can deliver both events before the controlled value updates.
    fireEvent.pointerMove(track, { clientX: end.clientX, clientY: end.clientY, buttons: 1 })
    fireEvent.touchMove(track, { changedTouches: [end], touches: [end] })
    fireEvent.touchEnd(track, { changedTouches: [end], touches: [] })
    expect(onChange.mock.calls).toEqual([['low'], ['max']])
  })

  it('supports keyboard navigation and clamps at supported endpoints', () => {
    const { onChange, rerender } = renderPopover({ value: 'low' })
    const slider = screen.getByRole('slider', { name: '推理强度' })

    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    fireEvent.keyDown(slider, { key: 'End' })

    expect(onChange.mock.calls).toEqual([['medium'], ['max']])

    rerender({ value: 'max' })
    fireEvent.keyDown(screen.getByRole('slider', { name: '推理强度' }), { key: 'ArrowRight' })
    expect(onChange.mock.calls).toEqual([['medium'], ['max']])
  })

  it('closes only itself on Escape when it opens inside a dialog', () => {
    const onDialogEscape = vi.fn()
    const dialogListener = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDialogEscape()
    }
    // Modal listens on the document in the bubble phase.
    document.addEventListener('keydown', dialogListener)
    try {
      const { onClose, anchorRef } = renderPopover()
      anchorRef.current?.focus()

      fireEvent.keyDown(anchorRef.current!, { key: 'Escape' })

      expect(onClose).toHaveBeenCalledTimes(1)
      expect(onDialogEscape).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(anchorRef.current)
    } finally {
      document.removeEventListener('keydown', dialogListener)
    }
  })

  it('closes on Escape and outside pointer interaction', async () => {
    const { onClose } = renderPopover()
    const slider = screen.getByRole('slider', { name: '推理强度' })

    fireEvent.keyDown(slider, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('slider')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '5.6 Sol 极高' }))
    const outside = screen.getByRole('button', { name: '外部区域' })
    fireEvent.pointerDown(outside, { pointerType: 'mouse' })
    expect(onClose).toHaveBeenCalledTimes(2)
    fireEvent.click(outside)
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
