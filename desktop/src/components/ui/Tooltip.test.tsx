import { act, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Button } from './Button'
import { Modal } from './Modal'
import { Tooltip } from './Tooltip'

describe('Tooltip', () => {
  it('offers a surface hint without stacking inverse colors over it', () => {
    render(<Tooltip appearance="surface" content={<span>Toggle panel <kbd>⌘J</kbd></span>} delay={0}><Button>Toggle</Button></Tooltip>)
    fireEvent.focus(screen.getByRole('button'))
    const tooltip = screen.getByRole('tooltip')
    expect(tooltip).toHaveTextContent('⌘J')
    expect(tooltip.className).toContain('bg-[var(--color-surface-container-lowest)]')
    expect(tooltip.className).not.toContain('bg-[var(--color-inverse-surface)]')
  })
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  function showAfterDelay() {
    act(() => { vi.advanceTimersByTime(400) })
  }

  it('starts the configured delay on entry even when the pointer stays still', () => {
    render(<Tooltip content="Copy path" delay={150}><button>Copy</button></Tooltip>)

    fireEvent.mouseEnter(screen.getByRole('button'))
    act(() => { vi.advanceTimersByTime(149) })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Copy path')
  })

  it('opens on keyboard focus, not only hover', () => {
    // A keyboard user never generates a mouseenter; several of the five
    // hand-rolled tooltips were unreachable this way.
    render(<Tooltip content="Copy path"><button>Copy</button></Tooltip>)

    const button = screen.getByRole('button')
    act(() => button.focus())
    expect(button).toHaveFocus()
    expect(button).toHaveAccessibleDescription('Copy path')
  })

  it('describes the trigger rather than renaming it', () => {
    // aria-label would replace the button's name; an icon button would then be
    // announced as its tooltip text instead of its action.
    render(<Tooltip content="Copy path"><button>Copy</button></Tooltip>)
    const button = screen.getByRole('button', { name: 'Copy' })

    fireEvent.mouseEnter(button)
    showAfterDelay()

    expect(button).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id)
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()
  })

  it('closes on mouse leave and on blur', () => {
    render(<Tooltip content="Copy path"><button>Copy</button></Tooltip>)
    const button = screen.getByRole('button')

    fireEvent.mouseEnter(button)
    showAfterDelay()
    fireEvent.mouseLeave(button)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    act(() => button.focus())
    expect(button).toHaveAccessibleDescription('Copy path')
    act(() => button.blur())
    // Base UI checks the new active element after the focus change.
    act(() => { vi.advanceTimersByTime(0) })
    expect(button).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('dismisses only the hint on Escape and keeps focus on the trigger inside a dialog', () => {
    const onClose = vi.fn()
    const onKeyDown = vi.fn()
    render(
      <Modal open onClose={onClose} title="Files">
        <Tooltip content="Copy path">
          <Button onKeyDown={onKeyDown}>Copy</Button>
        </Tooltip>
      </Modal>,
    )
    const button = screen.getByRole('button', { name: 'Copy' })

    act(() => button.focus())
    showAfterDelay()
    expect(button).toHaveAccessibleDescription('Copy path')
    fireEvent.keyDown(button, { key: 'Escape' })

    expect(onKeyDown).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(button).toHaveFocus()
    expect(button).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending open when the cursor leaves first', () => {
    render(<Tooltip content="Copy path"><button>Copy</button></Tooltip>)
    const button = screen.getByRole('button')

    fireEvent.mouseEnter(button)
    fireEvent.mouseLeave(button)
    showAfterDelay()

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('never opens while disabled', () => {
    render(<Tooltip content="Copy path" disabled><button>Copy</button></Tooltip>)

    const button = screen.getByRole('button')
    fireEvent.mouseEnter(button)
    act(() => button.focus())
    showAfterDelay()
    expect(button).toHaveFocus()
    expect(button).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('keeps touch activation available without treating a touch as mouse hover', () => {
    const onClick = vi.fn()
    render(<Tooltip content="Copy path" delay={0}><Button onClick={onClick}>Copy</Button></Tooltip>)
    const button = screen.getByRole('button')
    fireEvent(button, Object.assign(new MouseEvent('pointerover', { bubbles: true }), { pointerType: 'touch' }))
    fireEvent.mouseEnter(button)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('opens immediately with delay 0', () => {
    render(<Tooltip content="Copy path" delay={0}><button>Copy</button></Tooltip>)

    fireEvent.mouseEnter(screen.getByRole('button'))
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
  })

  it('portals the fixed positioner onto the tooltip layer of the shared z scale', () => {
    const { container } = render(<Tooltip content="Copy path" delay={0}><button>Copy</button></Tooltip>)
    fireEvent.mouseEnter(screen.getByRole('button'))

    const tooltip = screen.getByRole('tooltip')
    expect(container).not.toContainElement(tooltip)
    expect(tooltip.parentElement).toHaveStyle({ position: 'fixed', zIndex: 'var(--z-tooltip)' })
  })

  it('anchors to a component trigger, not just a DOM element', () => {
    // The gallery caught this: every test here passed a raw `<button>`, which
    // accepts a ref natively. A function component that does not forward its
    // ref swallows it, and the tooltip has nothing to measure against — no
    // error, just a tooltip parked at 0,0.
    render(
      <Tooltip content="Copy path" delay={0}>
        <Button>Copy</Button>
      </Tooltip>,
    )

    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Copy' }))
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy' }))
      .toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id)
  })

  it('adds the hint to existing descriptions and restores them on dismissal', () => {
    render(
      <>
        <span id="format">Plain text</span>
        <span id="source">Current file</span>
        <Tooltip content="Copy path">
          <Button id="copy" aria-describedby="format source">Copy</Button>
        </Tooltip>
      </>,
    )
    const button = screen.getByRole('button', { name: 'Copy' })
    expect(button).toHaveAttribute('id', 'copy')
    expect(button).toHaveAccessibleDescription('Plain text Current file')
    act(() => button.focus())
    showAfterDelay()
    expect(button).toHaveAttribute('aria-describedby', `format source ${screen.getByRole('tooltip').id}`)
    expect(button).toHaveAccessibleDescription('Plain text Current file Copy path')
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(button).toHaveAttribute('aria-describedby', 'format source')
  })

  it('keeps the original trigger ref and calls each handler once', () => {
    const ref = createRef<HTMLButtonElement>()
    const handlers = {
      onMouseEnter: vi.fn(),
      onMouseMove: vi.fn(),
      onMouseLeave: vi.fn(),
      onFocus: vi.fn(),
      onBlur: vi.fn(),
      onKeyDown: vi.fn(),
      onClick: vi.fn(),
    }
    const { unmount } = render(
      <Tooltip content="Copy path" delay={0}>
        <Button ref={ref} {...handlers}>Copy</Button>
      </Tooltip>,
    )
    const button = screen.getByRole('button', { name: 'Copy' })
    expect(ref.current).toBe(button)
    fireEvent.mouseEnter(button)
    fireEvent.mouseMove(button)
    fireEvent.mouseLeave(button)
    act(() => button.focus())
    fireEvent.keyDown(button, { key: 'a' })
    fireEvent.click(button)
    act(() => button.blur())
    for (const [name, handler] of Object.entries(handlers)) {
      expect(handler, name).toHaveBeenCalledTimes(1)
    }
    unmount()
    expect(ref.current).toBeNull()
  })

  it('disables pending and visible hints without disabling or replacing the trigger', () => {
    const onClick = vi.fn()
    const hint = (disabled: boolean) => (
      <Tooltip content="Copy path" disabled={disabled} delay={150}>
        <Button onClick={onClick}>Copy</Button>
      </Tooltip>
    )
    const { rerender } = render(hint(false))
    const button = screen.getByRole('button')
    fireEvent.mouseEnter(button)
    fireEvent.mouseMove(button)
    rerender(hint(true))
    rerender(hint(false))
    showAfterDelay()
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    rerender(hint(true))
    expect(button).toBeEnabled()
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
    rerender(hint(false))
    act(() => button.focus())
    showAfterDelay()
    expect(button).toHaveAccessibleDescription('Copy path')
    rerender(hint(true))
    expect(button).toHaveFocus()
    expect(button).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('forwards callback refs on focusable non-button triggers', () => {
    const ref = vi.fn()
    const { unmount } = render(
      <Tooltip content="Worktree path">
        <span tabIndex={0} ref={ref}>Worktree</span>
      </Tooltip>,
    )
    const trigger = screen.getByText('Worktree')
    expect(ref).toHaveBeenLastCalledWith(trigger)
    act(() => trigger.focus())
    showAfterDelay()
    expect(trigger).toHaveAccessibleDescription('Worktree path')
    unmount()
    expect(ref).toHaveBeenLastCalledWith(null)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })
})
