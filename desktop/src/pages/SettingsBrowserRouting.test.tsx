import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileShellLayout } from '@/components/mobile/mobileShellLayout'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'

const mocks = vi.hoisted(() => ({ layout: 'desktop' as MobileShellLayout }))

vi.mock('@/components/mobile/mobileShellLayout', () => ({
  useMobileShellLayout: () => mocks.layout,
}))

vi.mock('./settings/H5Settings', () => ({
  H5Settings: () => <div data-testid="h5-settings" />,
}))

import { Settings } from './Settings'

describe('Settings runtime routing', () => {
  beforeEach(() => {
    mocks.layout = 'desktop'
    useSettingsStore.setState({ locale: 'en' })
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null })
  })

  afterEach(() => {
    cleanup()
  })

  it('uses the complete settings page in a normal desktop browser', () => {
    render(<Settings />)

    expect(screen.getByTestId('settings-navigation')).toBeVisible()
    expect(screen.queryByTestId('h5-settings')).not.toBeInTheDocument()
  })

  it.each(['phone', 'tablet'] as const)('keeps %s browsers on the protected H5 settings page', (layout) => {
    mocks.layout = layout

    render(<Settings />)

    expect(screen.getByTestId('h5-settings')).toBeVisible()
    expect(screen.queryByTestId('settings-navigation')).not.toBeInTheDocument()
  })
})
