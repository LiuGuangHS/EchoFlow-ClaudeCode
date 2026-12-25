import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { WorkspaceMenuItem } from './WorkspaceMenuItem'

it('announces the current comparison and preserves disabled menu commands', () => {
  const onSelect = vi.fn()
  const { rerender } = render(
    <WorkspaceMenuItem label={<span>Staged</span>} current onSelect={onSelect} />,
  )
  const item = screen.getByRole('menuitem', { name: 'Staged' })
  expect(item).toHaveAttribute('aria-current', 'true')
  expect(item).toHaveAttribute('type', 'button')
  fireEvent.click(item)
  expect(onSelect).toHaveBeenCalledOnce()

  rerender(<WorkspaceMenuItem label="Reopen" disabled onSelect={onSelect} />)
  const disabled = screen.getByRole('menuitem', { name: 'Reopen' })
  expect(disabled).toBeDisabled()
  expect(disabled).not.toHaveAttribute('aria-current')
})
