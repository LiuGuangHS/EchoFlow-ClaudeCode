import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { useSettingsStore } from '@/stores/settingsStore'
import { BrowserUseSettings } from './BrowserUseSettings'

const status = {
  driver: 'builtin', enabled: false, revision: 4, available: { builtin: true, system: true }, headless: false,
}
beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
  vi.spyOn(api, 'get').mockResolvedValue(status)
  vi.spyOn(api, 'put').mockImplementation(async (_, input) => ({
    ...status, ...input as object, revision: (input as typeof status).revision + 1,
  }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('opens confirmation before granting or changing a browser and revokes immediately', async () => {
  render(<BrowserUseSettings />)
  const checkbox = await screen.findByRole('switch', { name: 'Allow browser control' })
  const button = (name: string) => within(screen.getByRole('dialog')).getByRole('button', { name })
  fireEvent.click(checkbox)
  expect(screen.getByRole('dialog')).toHaveTextContent('Built-in browser')
  expect(api.put).not.toHaveBeenCalled()
  fireEvent.click(button('Cancel'))
  expect(checkbox).not.toBeChecked()
  fireEvent.click(checkbox)
  fireEvent.click(button('Enable'))
  await waitFor(() => expect(checkbox).toBeChecked())
  expect(api.put).toHaveBeenCalledWith('/api/browser-use', { enabled: true, driver: 'builtin', confirmed: true, revision: 4 })
  fireEvent.click(screen.getByRole('radio', { name: 'System browser' }))
  expect(screen.getByRole('dialog')).toHaveTextContent('System browser')
  expect(api.put).toHaveBeenCalledTimes(1)
  fireEvent.click(button('Enable'))
  await waitFor(() => expect(screen.getByRole('radio', { name: 'System browser' })).toBeChecked())
  fireEvent.click(checkbox)
  await waitFor(() => expect(checkbox).not.toBeChecked())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(api.put).toHaveBeenLastCalledWith('/api/browser-use', { enabled: false, driver: 'system', confirmed: false, revision: 6 })
})

it('preserves the confirmed target on a stale revision and reloads the current host', async () => {
  vi.mocked(api.put).mockRejectedValueOnce(new Error('Conflict'))
  render(<BrowserUseSettings />)
  fireEvent.click(await screen.findByRole('radio', { name: 'System browser' }))
  const alert = await screen.findByRole('alert')
  expect(screen.getByRole('radio', { name: 'Built-in browser' })).toBeChecked()
  vi.mocked(api.get).mockResolvedValueOnce({ ...status, driver: 'system', headless: true, revision: 7 })
  fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText(/headless mode/)).toBeVisible()
  expect(screen.getByRole('radio', { name: 'System browser' })).toBeChecked()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('keeps disable available when the configured driver disappears', async () => {
  const available = { builtin: false, system: false }
  vi.mocked(api.get).mockResolvedValueOnce({ ...status, enabled: true, available })
  vi.mocked(api.put).mockResolvedValueOnce({ ...status, revision: 5, available })
  render(<BrowserUseSettings />)
  expect(await screen.findByText(/unavailable on the current host/)).toBeVisible()
  expect(screen.getByRole('radio', { name: 'System browser' })).toBeDisabled()
  fireEvent.click(screen.getByRole('switch'))
  await waitFor(() => expect(screen.getByRole('switch')).not.toBeChecked())
  expect(screen.getByRole('switch')).toBeDisabled()
  expect(api.put).toHaveBeenCalledWith('/api/browser-use', expect.objectContaining({ enabled: false }))
})
