import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { useSettingsStore } from '@/stores/settingsStore'
import { useWorkbenchPreferences, watchWorkbenchPreferences } from '@/stores/workbenchPreferences'
import { WorkbenchSettings } from './WorkbenchSettings'

const play = vi.hoisted(() => vi.fn())
vi.mock('@/lib/completionSound', () => ({ playCompletionSound: play }))

beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
  play.mockClear()
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'desktopHost')
  localStorage.clear()
  useWorkbenchPreferences.setState(useWorkbenchPreferences.getInitialState(), true)
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
})

it('uses acknowledged login preferences and keeps the saved value after a rejected change', async () => {
  const get = vi.fn(async () => ({ enabled: false, hidden: false }))
  const set = vi.fn(async (value: { enabled: boolean; hidden: boolean }) => value)
  window.desktopHost = {
    ...browserHost, isDesktop: true, kind: 'electron',
    runtime: { ...browserHost.runtime, getLaunchAtLogin: get, setLaunchAtLogin: set },
  }
  render(<WorkbenchSettings />)
  const login = await screen.findByRole('switch', { name: /at login/ })
  const hidden = screen.getByRole('switch', { name: /window hidden/ })
  expect(hidden).toBeDisabled()
  fireEvent.click(login)
  await waitFor(() => expect(hidden).toBeEnabled())
  expect(set).toHaveBeenCalledWith({ enabled: true, hidden: false })
  set.mockRejectedValueOnce(new Error('fixture'))
  fireEvent.click(hidden)
  expect(set).toHaveBeenLastCalledWith({ enabled: true, hidden: true })
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not save this setting.')
  expect(hidden).not.toBeChecked()
  expect(login).toBeChecked()
})

it('keeps mobile display and sound choices, previews without toggling, and listens to other windows', () => {
  const stop = watchWorkbenchPreferences()
  try {
    render(<WorkbenchSettings mobile />)
    expect(screen.queryByText('Sidebar position')).toBeNull()
    expect(screen.getByText('Activity display')).toBeVisible()
    const toggle = screen.getByRole('switch', { name: 'Task completion sound' })
    expect(toggle).not.toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Preview sound' }))
    expect(play).toHaveBeenCalledWith(true)
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)
    expect(localStorage.getItem('echoflow-completion-sound')).toBe('true')
    localStorage.setItem('echoflow-completion-sound', 'false')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'echoflow-completion-sound' })) })
    expect(toggle).not.toBeChecked()
  } finally { stop() }
})
