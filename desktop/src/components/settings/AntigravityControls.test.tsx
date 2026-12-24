import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AntigravityRequest, AntigravityResult } from '@/lib/desktopHost/types'
import type { AntigravityAccount } from '@/types/antigravity'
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

const signedIn: AntigravityAccount = {
  state: 'signed-in', canLogout: true, account: 'first@example.test', tierName: 'Test plan', version: '1.5.9',
  currentEffortLevel: 'high', supportedReasoningEfforts: ['low', 'high'],
  models: [{ id: 'demo-a', name: 'First model' }, { id: 'demo-b', name: 'Second model' }], currentModelId: 'demo-b',
}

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

it('shows the ACP catalog and replaces it on reauthentication without signing out first', async () => {
  invoke.mockResolvedValueOnce(signedIn)
    .mockResolvedValueOnce({ state: 'awaiting-code', expiresAt: Date.now() + 60_000 })
    .mockResolvedValueOnce({ state: 'signed-in', canLogout: true, account: 'next@example.test' })
  render(<AntigravityControls onUpdated={vi.fn()} />)
  await click('Check account')
  expect(await screen.findByText('first@example.test')).toBeInTheDocument()
  expect(screen.getByText(/Test plan/)).toHaveTextContent('1.5.9')
  const models = screen.getByText(/Models/).closest('summary')!
  expect(models).toHaveTextContent('Second model')
  fireEvent.click(models)
  expect(screen.getByText('Effort · High')).toBeInTheDocument()
  expect(screen.getByText('First model').closest('li')).toHaveTextContent('demo-a')
  await click('Sign in to Antigravity')
  const input = await screen.findByLabelText(/Authorization code/)
  fireEvent.change(input, { target: { value: '4/fixture' } })
  await click('Finish sign-in')
  expect(await screen.findByText('next@example.test')).toBeInTheDocument()
  expect(screen.queryByText(/first@example|First model|Test plan/)).not.toBeInTheDocument()
  expect(invoke.mock.calls.map(([request]) => request.action)).toEqual(['inspect', 'login', 'submit'])
})

it('uses the current locale for the reasoning level on an inspected account', async () => {
  invoke.mockResolvedValueOnce(signedIn)
  render(<AntigravityControls onUpdated={vi.fn()} />)
  await click('Check account')
  fireEvent.click(await screen.findByText(/Models/))
  for (const [locale, label] of [
    ['zh', '推理强度 · 高'], ['zh-TW', '推理強度 · 高'], ['jp', '労力 · 高'], ['kr', '노력 · 높음'], ['en', 'Effort · High'],
  ] as const) {
    act(() => useSettingsStore.setState({ locale }))
    expect(screen.getByText(label)).toBeInTheDocument()
  }
})

it('clears the previous identity and model catalog when a submitted login can no longer be verified', async () => {
  invoke.mockResolvedValueOnce(signedIn)
    .mockResolvedValueOnce({ state: 'awaiting-code', expiresAt: Date.now() + 60_000 })
    .mockResolvedValueOnce({ state: 'error', reason: 'authFailed' })
  render(<AntigravityControls onUpdated={vi.fn()} />)
  await click('Check account')
  await click('Sign in to Antigravity')
  fireEvent.change(await screen.findByLabelText(/Authorization code/), { target: { value: '4/fixture' } })
  await click('Finish sign-in')
  expect(await screen.findByRole('alert')).toHaveTextContent('Check the account again')
  expect(screen.queryByText(/first@example|First model|Test plan/)).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Sign out of Antigravity' })).not.toBeInTheDocument()
})

it('drops stale account actions and a cached update if discovery invalidates the CLI during inspection', async () => {
  invoke.mockResolvedValueOnce(signedIn)
    .mockResolvedValueOnce({ state: 'available', version: '1.5.20' })
    .mockResolvedValueOnce({ state: 'cancelled' })
  render(<AntigravityControls onUpdated={vi.fn()} />)
  await click('Check account')
  await click('Check for CLI updates')
  expect(await screen.findByText('Update to 1.5.20')).toBeInTheDocument()
  await click('Check account')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check account' })).toBeEnabled())
  expect(screen.queryByText(/first@example|First model|Test plan/)).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Sign out of Antigravity' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Update to 1.5.20' })).not.toBeInTheDocument()
})

it('requires a fresh account inspection after an update with an unverified outcome', async () => {
  invoke.mockResolvedValueOnce(signedIn)
    .mockResolvedValueOnce({ state: 'available', version: '1.5.20' })
    .mockResolvedValueOnce({ state: 'error', reason: 'updateFailed' })
  render(<AntigravityControls onUpdated={vi.fn()} />)
  await click('Check account')
  await click('Check for CLI updates')
  await click('Update to 1.5.20')
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(screen.queryByText(/first@example|First model|Test plan/)).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Sign out of Antigravity' })).not.toBeInTheDocument()
})

it('rechecks the previously displayed account and models after an update', async () => {
  const updated: AntigravityAccount = { ...signedIn, version: '1.5.20', tierName: 'New plan', models: [] }
  invoke.mockResolvedValueOnce(signedIn)
    .mockResolvedValueOnce({ state: 'available', version: '1.5.20' })
    .mockResolvedValueOnce({ state: 'updated', version: '1.5.20' })
    .mockResolvedValueOnce(updated)
  const refresh = vi.fn()
  render(<AntigravityControls onUpdated={refresh} />)
  await click('Check account')
  await click('Check for CLI updates')
  await click('Update to 1.5.20')
  expect(await screen.findByText(/New plan/)).toHaveTextContent('1.5.20')
  expect(screen.queryByText('First model')).not.toBeInTheDocument()
  expect(screen.getByText('Updated to 1.5.20.')).toBeInTheDocument()
  expect(invoke).toHaveBeenLastCalledWith({ action: 'inspect' })
  expect(refresh).toHaveBeenCalledTimes(1)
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
