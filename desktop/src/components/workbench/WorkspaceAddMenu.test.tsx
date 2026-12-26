import { StrictMode, useState } from 'react'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Modal } from '@/components/ui/Modal'
import { WorkspaceAddMenu } from './WorkspaceAddMenu'

const selected = vi.fn()

function Harness({ bottom = false, disabled = false }: { bottom?: boolean; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  return <>
    <WorkspaceAddMenu
      dock={bottom ? 'bottom' : 'side'}
      open={open}
      onOpenChange={setOpen}
      reviewUnavailableReason={disabled ? 'Not a Git repository' : null}
      onSelect={selected}
    />
    <input aria-label="Outside" />
  </>
}

function getTrigger() {
  return screen.getByRole('button', { name: 'Open in workspace' })
}

beforeEach(() => {
  selected.mockClear()
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('WorkspaceAddMenu', () => {
  it('waits for the measured menu to be visible before focusing an action', async () => {
    const originalFocus = HTMLElement.prototype.focus
    const hiddenAttempts: HTMLElement[] = []
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
      if (this.closest('[role="menu"]') && this.closest('[style*="visibility: hidden"]')) {
        hiddenAttempts.push(this)
        return // Chromium refuses this focus; jsdom normally accepts it.
      }
      originalFocus.call(this, options)
    })
    render(<Harness />)
    fireEvent.click(getTrigger())
    await waitFor(() => expect(screen.getByTestId('workspace-menu-side-chat')).toHaveFocus())
    expect(hiddenAttempts).toHaveLength(0)
  })

  it.each([
    ['bottom', 20, 49, 145],
    ['top', 160, 13, 153],
  ] as const)('positions on the %s with space for scrolling and a viewport gutter', async (side, y, top, available) => {
    const { container } = render(<Harness />)
    const trigger = getTrigger()
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(400)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(200)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.querySelector('[role="menu"]') ? 260 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.querySelector('[role="menu"]') ? 146 : 0
    })
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(360, y, 28, 28))
    fireEvent.click(trigger)
    const menu = screen.getByRole('menu')
    expect(container).not.toContainElement(menu)
    const positioner = menu.parentElement!
    await waitFor(() => expect(positioner).toHaveStyle({ position: 'fixed', transform: `translate(134px, ${top}px)` }))
    expect(positioner).toHaveAttribute('data-side', side)
    expect(positioner.style.getPropertyValue('--available-height')).toBe(`${available}px`)
    expect(menu).toHaveClass('max-h-[var(--available-height)]', 'overflow-y-auto')
    expect(within(menu).getAllByRole('menuitem').map(item => item.getAttribute('data-testid')))
      .toEqual(['workspace-menu-side-chat', 'workspace-menu-review', 'workspace-menu-terminal', 'workspace-menu-browser', 'workspace-menu-file'])
  })

  it('navigates enabled actions without wrapping at the ends and supports Home/End', async () => {
    render(<Harness disabled />)
    fireEvent.click(getTrigger())
    const sideChat = screen.getByTestId('workspace-menu-side-chat')
    const terminal = screen.getByTestId('workspace-menu-terminal')
    const browser = screen.getByTestId('workspace-menu-browser')
    const file = screen.getByTestId('workspace-menu-file')
    expect(screen.getByTestId('workspace-menu-review')).toBeDisabled()
    await waitFor(() => expect(sideChat).toHaveFocus())
    for (const [key, target] of [
      ['ArrowUp', sideChat], ['ArrowDown', terminal], ['ArrowDown', browser],
      ['End', file], ['ArrowDown', file], ['Home', sideChat],
    ] as const) {
      fireEvent.keyDown(document.activeElement!, { key })
      await waitFor(() => expect(target).toHaveFocus())
    }
  })

  it('skips the disabled leading action on open and Home in the bottom dock', async () => {
    render(<Harness bottom disabled />)
    fireEvent.keyDown(getTrigger(), { key: 'ArrowDown' })
    const review = screen.getByTestId('workspace-menu-review')
    expect(review).toBeDisabled()
    expect(review).toHaveTextContent('Not a Git repository')
    const terminal = screen.getByTestId('workspace-menu-terminal')
    await waitFor(() => expect(terminal).toHaveFocus())
    fireEvent.keyDown(terminal, { key: 'End' })
    const file = screen.getByTestId('workspace-menu-file')
    await waitFor(() => expect(file).toHaveFocus())
    fireEvent.keyDown(file, { key: 'Home' })
    await waitFor(() => expect(terminal).toHaveFocus())
    expect(selected).not.toHaveBeenCalled()
  })

  it.each(['mouse', 'touch'])('starts a %s press on the first enabled command and keeps internal scrolling usable', async pointerType => {
    render(<Harness bottom disabled />)
    const trigger = getTrigger()
    const down = createEvent.pointerDown(trigger)
    Object.defineProperty(down, 'pointerType', { value: pointerType })
    fireEvent(trigger, down)
    fireEvent.mouseDown(trigger, { detail: 1 })
    fireEvent.mouseUp(trigger)
    fireEvent.click(trigger, { detail: 1 })
    const terminal = await screen.findByTestId('workspace-menu-terminal')
    await waitFor(() => expect(terminal).toHaveFocus())
    const menu = screen.getByRole('menu')
    fireEvent.scroll(menu)
    fireEvent.keyDown(terminal, { key: 'ArrowDown' })
    await waitFor(() => expect(screen.getByTestId('workspace-menu-browser')).toHaveFocus())
    fireEvent.scroll(trigger.parentElement!)
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(selected).not.toHaveBeenCalled()
  })

  it('opens on the last action with ArrowUp and consumes only the inner Escape', async () => {
    const closeDialog = vi.fn()
    render(<Modal open onClose={closeDialog}><Harness /></Modal>)
    const trigger = getTrigger()
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    await waitFor(() => expect(screen.getByTestId('workspace-menu-file')).toHaveFocus())
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(selected).not.toHaveBeenCalled()
    expect(closeDialog).not.toHaveBeenCalled()
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(closeDialog).toHaveBeenCalledOnce()
  })

  it('keeps outside focus, ignores clicks inside and toggles off on the trigger', async () => {
    render(<Harness />)
    fireEvent.click(getTrigger())
    fireEvent.pointerDown(screen.getByRole('menu'))
    fireEvent.pointerUp(screen.getByRole('menu'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    const outside = screen.getByRole('textbox')
    await waitFor(() => expect(screen.getByTestId('workspace-menu-side-chat')).toHaveFocus())
    fireEvent.pointerDown(outside)
    act(() => outside.focus())
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => expect(outside).toHaveFocus())
    fireEvent.click(getTrigger())
    fireEvent.pointerDown(getTrigger())
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.click(getTrigger())
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it.each(['blur', 'resize', 'scroll'])('dismisses on window %s without creating anything', event => {
    render(<Harness />)
    fireEvent.click(getTrigger())
    fireEvent.scroll(screen.getByRole('menu'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent(window, new Event(event))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(selected).not.toHaveBeenCalled()
  })

  it('selects one resource exactly once in StrictMode', () => {
    render(<StrictMode><Harness /></StrictMode>)
    fireEvent.click(getTrigger())
    fireEvent.click(screen.getByTestId('workspace-menu-browser'))
    expect(selected).toHaveBeenCalledExactlyOnceWith('browser')
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
