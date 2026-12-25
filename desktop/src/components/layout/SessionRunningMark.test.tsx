import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SessionRunningMark } from './SessionRunningMark'

it('names a running session once without adding a live region to every row', () => {
  render(<SessionRunningMark label="Session running" />)
  const mark = screen.getByRole('img', { name: 'Session running' })
  expect(mark).toHaveAttribute('title', 'Session running')
  expect(mark.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})
