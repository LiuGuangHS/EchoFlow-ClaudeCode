import { act, cleanup, render, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from '@/App'
import { api, getBaseUrl, setBaseUrl } from '@/api/client'
import { useThemeStore } from '@/stores/themeStore'
import { ThemeHost } from './ThemeHost'

const ready = vi.hoisted(() => vi.fn<() => Promise<void>>())
const initialize = vi.hoisted(() => vi.fn<() => Promise<string>>())
vi.mock('@/lib/desktopRuntime', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/desktopRuntime')>(),
  whenDesktopServerReady: ready,
  initializeDesktopServerUrl: initialize,
}))
vi.mock('@/components/layout/AppShell', () => ({ AppShell: () => null }))
vi.mock('@/hooks/useScheduledTaskDesktopNotifications', () => ({ useScheduledTaskDesktopNotifications: () => {} }))
vi.mock('@/lib/desktopNotificationNavigation', () => ({ installDesktopNotificationNavigation: async () => () => {} }))

const previous = getBaseUrl()
afterEach(() => {
  cleanup()
  setBaseUrl(previous)
  vi.restoreAllMocks()
})

it('initializes a standalone trace only once and retires its generation immediately on a shell change', async () => {
  initialize.mockResolvedValue(getBaseUrl())
  const load = vi.spyOn(api, 'get').mockResolvedValue({ schemaVersion: 1, revision: 2, activeId: null, themes: [] })
  const read = useThemeStore.getState
  const view = render(<StrictMode><ThemeHost standalone /></StrictMode>)
  await waitFor(() => expect(read().snapshot?.revision).toBe(2))
  expect(initialize).toHaveBeenCalledTimes(1)
  const generation = read().connectionId
  act(() => read().start('dark', 'Unsaved'))
  let finish!: () => void
  ready.mockReturnValue(new Promise(resolve => { finish = resolve }))
  view.rerender(<StrictMode><ThemeHost /></StrictMode>)
  expect(read().hostId).toBeNull()
  expect(read().draft).toBeNull()
  await act(async () => { finish() })
  expect(read().connectionId).not.toBe(generation)
  expect(load).toHaveBeenCalledTimes(2)
})

it('binds after readiness, detects a recovered URL and invalidates an old preview on reconnect', async () => {
  let start!: () => void
  ready.mockReturnValue(new Promise(resolve => { start = resolve }))
  const load = vi.spyOn(api, 'get').mockResolvedValue({ schemaVersion: 1, revision: 2, activeId: null, themes: [] })
  const read = useThemeStore.getState
  const view = render(<App />)
  expect(load).not.toHaveBeenCalled()
  setBaseUrl('http://127.0.0.1:30101')
  await act(async () => { start() })
  await waitFor(() => expect(read().snapshot?.revision).toBe(2))
  const generation = read().connectionId
  expect(read().hostId).toBe('http://127.0.0.1:30101')
  act(() => read().start('dark', 'Preview'))
  setBaseUrl('http://127.0.0.1:30102')
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(read().draft).toBeNull()
  expect(read().hostId).toBe('http://127.0.0.1:30102')
  expect(read().connectionId).not.toBe(generation)
  const next = read().connectionId
  act(() => read().start('paper', 'Other preview'))
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(read().draft).toBeNull()
  expect(read().connectionId).not.toBe(next)
  view.unmount()
  expect(read().hostId).toBeNull()
})
