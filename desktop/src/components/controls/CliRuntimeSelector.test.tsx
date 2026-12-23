import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { CliRuntimeSelector } from './CliRuntimeSelector'

describe('CliRuntimeSelector', () => {
  it('offers Claude directly after Antigravity fails in the model form', () => {
    const onChange = vi.fn()
    const props = { effectiveRuntime: undefined, requestedRuntime: undefined, status: undefined,
      hasInstalledRuntime: false, onChange, onOpenAntigravity: vi.fn() }
    const view = render(<CliRuntimeSelector {...props} antigravity={{ state: 'available' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Antigravity CLI' }))
    fireEvent.click(screen.getByRole('button', { name: 'Use Antigravity' }))
    view.rerender(<CliRuntimeSelector {...props} antigravity={{ state: 'failed' }} />)
    fireEvent.click(screen.getByRole('button', { name: /CLI runtime/i }))
    fireEvent.click(screen.getByRole('option', { name: 'EchoFlow Managed' }))
    expect(onChange).toHaveBeenCalledWith('bundled')
  })

  it('submits a model ID only after explicit confirmation', () => {
    const open = vi.fn()
    render(<CliRuntimeSelector effectiveRuntime={undefined} requestedRuntime={undefined} status={undefined}
      hasInstalledRuntime={false} onChange={vi.fn()} antigravity={{ state: 'available' }} onOpenAntigravity={open} />)
    fireEvent.click(screen.getByRole('button', { name: 'Antigravity CLI' }))
    expect(open).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' large ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use Antigravity' }))
    expect(open).toHaveBeenCalledWith('large')
  })
  it('sends the selected runtime through the session action', async () => {
    const onChange = vi.fn()
    render(
      <CliRuntimeSelector
        effectiveRuntime="bundled"
        requestedRuntime="bundled"
        status="applied"
        hasInstalledRuntime
        onChange={onChange}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /CLI runtime/i }))
    fireEvent.click(screen.getByRole('option', { name: 'Claude Code on this computer' }))

    await waitFor(() => expect(onChange).toHaveBeenCalledWith('installed'))
  })

  it('does not allow installed selection when no installed runtime is configured', () => {
    render(
      <CliRuntimeSelector
        effectiveRuntime="bundled"
        requestedRuntime="bundled"
        status="applied"
        hasInstalledRuntime={false}
        onChange={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /CLI runtime/i }))
    expect(screen.queryByRole('option', { name: 'Claude Code on this computer' })).toBeNull()
  })

  it('shows the effective runtime while a failed switch is on screen', () => {
    // The server rolls a failed switch back and re-acks the runtime that is
    // actually running. Showing the rejected request here would leave the
    // selector on a choice the session is not using.
    render(
      <CliRuntimeSelector
        effectiveRuntime="bundled"
        requestedRuntime="installed"
        status="failed"
        hasInstalledRuntime
        onChange={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /CLI runtime/i }))
    expect(screen.getByRole('option', { name: 'EchoFlow Managed' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByRole('option', { name: 'Claude Code on this computer' })).toHaveAttribute(
      'aria-selected',
      'false',
    )
  })
})
