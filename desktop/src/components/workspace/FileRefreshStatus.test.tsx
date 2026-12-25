import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { FileRefreshStatus } from './FileRefreshStatus'

it('keeps a single polite status when a refresh fails over a visible preview', () => {
  const { locale } = useSettingsStore.getState()
  try {
    useSettingsStore.setState({ locale: 'en' })
    const { rerender } = render(<FileRefreshStatus updating />)
    expect(screen.getByRole('status')).toHaveTextContent('Updating preview...')
    rerender(<FileRefreshStatus reason="offline" />)
    expect(screen.getByRole('status')).toHaveTextContent('Showing the last loaded version — refresh failed: offline')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  } finally {
    useSettingsStore.setState({ locale })
  }
})
