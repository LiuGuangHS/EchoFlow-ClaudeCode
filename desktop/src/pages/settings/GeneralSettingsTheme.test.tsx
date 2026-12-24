import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GeneralSettings } from './GeneralSettings'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore, teardownTheme } from '@/stores/uiStore'
import { useOpenTargetStore } from '@/stores/openTargetStore'
import { settingsApi } from '@/api/settings'
import { H5GeneralSettings } from './H5GeneralSettings'
import { useThemeStore } from '@/stores/themeStore'
import { api } from '@/api/client'
import { parseTheme } from '@/api/themes'

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(useSettingsStore.getState(), 'fetchOutputStyles').mockResolvedValue()
  vi.spyOn(useSettingsStore.getState(), 'fetchAppMode').mockResolvedValue()
  vi.spyOn(useOpenTargetStore.getState(), 'ensureTargets').mockResolvedValue()
  useSettingsStore.setState({ locale: 'en' })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }) })
  useUIStore.getState().setFollowSystemTheme(true)
})
afterEach(() => {
  cleanup()
  teardownTheme()
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'matchMedia')
  localStorage.clear()
})

it.each(['desktop', 'h5'])('exposes the editor and retires the active custom theme before a manual %s change', async surface => {
  const manifest = parseTheme({ schemaVersion: 1, name: 'Moss fixture', baseGround: 'light', tokens: {} })
  const saved = { schemaVersion: 1, revision: 3, activeId: 'moss', themes: [{ manifest, id: 'moss', createdAt: '', updatedAt: '' }] }
  vi.spyOn(api, 'get').mockResolvedValue(saved)
  const change = vi.spyOn(api, 'post').mockResolvedValue({ ...saved, activeId: null, revision: 4 })
  const disconnect = useThemeStore.getState().connect('fixture', 1)
  try {
    await waitFor(() => expect(useThemeStore.getState().snapshot?.activeId).toBe('moss'))
    render(surface === 'desktop' ? <GeneralSettings /> : <H5GeneralSettings />)
    expect(screen.getByText('Moss fixture')).toBeInTheDocument()
    if (surface === 'desktop') fireEvent.click(screen.getByRole('button', { name: 'Paper' }))
    else {
      const appearance = screen.getByRole('combobox', { name: 'Appearance' })
      expect(appearance).toHaveDisplayValue(/Moss fixture/)
      fireEvent.change(appearance, { target: { value: 'paper' } })
    }
    await waitFor(() => expect(useUIStore.getState().theme).toBe('paper'))
    expect(change).toHaveBeenCalledWith('/api/themes/apply', { id: null, expectedRevision: 3 }, expect.anything())
    expect(useThemeStore.getState().snapshot?.activeId).toBeNull()
    expect(useUIStore.getState().followSystemTheme).toBe(surface === 'desktop')
  } finally {
    cleanup()
    disconnect()
  }
})

it('desktop palette controls keep following the OS and change only their selected ground', () => {
  const update = vi.spyOn(settingsApi, 'updateUser')
  const select = vi.spyOn(useSettingsStore.getState(), 'setTheme')
  render(<GeneralSettings />)
  const follow = screen.getByRole('switch', { name: 'Follow the system' })
  expect(follow).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: 'Ink Blue' }))
  expect(select).toHaveBeenCalledExactlyOnceWith('ink-blue')
  expect(useUIStore.getState()).toMatchObject({ theme: 'white', darkTheme: 'ink-blue', lightTheme: 'white', followSystemTheme: true })
  expect(screen.getByRole('button', { name: 'Ink Blue' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Celadon' }))
  expect(useUIStore.getState()).toMatchObject({ theme: 'celadon', darkTheme: 'ink-blue', lightTheme: 'celadon', followSystemTheme: true })
  fireEvent.click(follow)
  expect(useUIStore.getState()).toMatchObject({ theme: 'celadon', followSystemTheme: false })
  expect(update).not.toHaveBeenCalled()
  expect(JSON.parse(localStorage.getItem('echoflow-code-theme-preferences')!)).toMatchObject({ theme: 'celadon', followSystem: false, mirrorSync: { pending: false } })
})
