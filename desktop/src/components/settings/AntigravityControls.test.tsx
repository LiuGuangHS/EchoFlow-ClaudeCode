import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AntigravityRequest, AntigravityResult } from '@/lib/desktopHost/types'
import { useSettingsStore } from '@/stores/settingsStore'
import { AntigravityControls } from './AntigravityControls'

const invoke = vi.hoisted(() => vi.fn<(request: AntigravityRequest) => Promise<AntigravityResult>>())
vi.mock('@/lib/desktopHost', () => ({
  getDesktopHost: () => ({ runtimeDiscovery: { antigravity: invoke } }),
}))

beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
  invoke.mockReset().mockResolvedValue({ state: 'cancelled' })
})
afterEach(cleanup)

async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

async function startLogin() {
  invoke.mockResolvedValueOnce({ state: 'signed-out' })
    .mockResolvedValueOnce({ state: 'awaiting-code', expiresAt: Date.now() + 60_000 })
  const view = render(<AntigravityControls onUpdated={vi.fn()} />)
  expect(invoke).not.toHaveBeenCalled()
  await click('Check account')
  await click('Sign in to Antigravity')
  const input = await screen.findByLabelText(/Authorization code/)
  const request = invoke.mock.calls[1]?.[0]
  if (request?.action !== 'login') throw new Error('Expected a login attempt')
  return { view, input, attemptId: request.attemptId }
}

it('keeps the attempt after an invalid callback, clears the code and supports sign-out', async () => {
  const { input, attemptId } = await startLogin()
  expect(input).toHaveAttribute('type', 'password')
  expect(screen.getByRole('button', { name: 'Finish sign-in' })).toBeDisabled()
  invoke.mockResolvedValueOnce({ state: 'error', reason: 'invalidCode' })
  fireEvent.change(input, { target: { value: 'wrong' } })
  await click('Finish sign-in')
  expect(await screen.findByRole('alert')).toHaveTextContent('this sign-in attempt')
  expect(input).toHaveValue('')
  invoke.mockResolvedValueOnce({ state: 'signed-in', account: 'name@example.test', canLogout: true })
  fireEvent.change(input, { target: { value: '4/fixture' } })
  await click('Finish sign-in')
  expect(await screen.findByText('name@example.test')).toBeInTheDocument()
  expect(invoke).toHaveBeenLastCalledWith({ action: 'submit', attemptId, code: '4/fixture' })
  invoke.mockResolvedValueOnce({ state: 'signed-out' })
  await click('Sign out of Antigravity')
  expect(await screen.findByText('Signed out')).toBeInTheDocument()
  expect(screen.queryByText('name@example.test')).not.toBeInTheDocument()
})

it('cancels the matching pending attempt on unmount', async () => {
  const { view, attemptId } = await startLogin()
  view.unmount()
  expect(invoke).toHaveBeenLastCalledWith({ action: 'cancel', attemptId })
})

it('discards the input and releases the CLI when the login expires', async () => {
  invoke.mockResolvedValueOnce({ state: 'signed-out' })
    .mockResolvedValueOnce({ state: 'awaiting-code', expiresAt: Date.now() - 1 })
  render(<AntigravityControls onUpdated={vi.fn()} />)
  await click('Check account')
  await click('Sign in to Antigravity')
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in expired')
  expect(screen.queryByLabelText(/Authorization code/)).not.toBeInTheDocument()
  expect(invoke).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'cancel' }))
})

it('ignores a late browser response after cancellation', async () => {
  let finish!: (result: AntigravityResult) => void
  invoke.mockResolvedValueOnce({ state: 'signed-out' })
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  render(<AntigravityControls onUpdated={vi.fn()} />)
  await click('Check account')
  await click('Sign in to Antigravity')
  await click('Cancel')
  await act(async () => finish({ state: 'awaiting-code', expiresAt: Date.now() + 10_000 }))
  expect(screen.queryByLabelText(/Authorization code/)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Check account' })).toBeEnabled()
  expect(invoke).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'cancel' }))
})

it('hides unsupported logout and refreshes discovery after a verified update', async () => {
  const onUpdated = vi.fn()
  invoke.mockResolvedValueOnce({ state: 'signed-in', canLogout: false })
    .mockRejectedValueOnce(new Error('private details'))
    .mockResolvedValueOnce({ state: 'available', version: '1.5.20' })
    .mockResolvedValueOnce({ state: 'updated', version: '1.5.20' })
  render(<AntigravityControls onUpdated={onUpdated} />)
  await click('Check account')
  expect(await screen.findByText('Signed in')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Sign out of Antigravity' })).not.toBeInTheDocument()
  await click('Check for CLI updates')
  expect(await screen.findByRole('alert')).not.toHaveTextContent('private details')
  await click('Check for CLI updates')
  await click('Update to 1.5.20')
  await waitFor(() => expect(onUpdated).toHaveBeenCalledTimes(1))
  expect(screen.getByText('Updated to 1.5.20.')).toBeInTheDocument()
  expect(screen.queryByText('Signed in')).not.toBeInTheDocument()
})
