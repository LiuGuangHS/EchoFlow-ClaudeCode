import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { browserHost } from '@/lib/desktopHost/browserHost'
import type { RemoteConnection, RemoteHostRequest, RemoteHostResult } from '@/lib/desktopHost/remoteHosts'
import { RemoteHostBoundary } from './RemoteHostBoundary'

vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => key }))

afterEach(() => {
  cleanup()
  delete window.desktopHost
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function fixture() {
  const previous = {
    generation: 1, revision: 1, activeId: 'a', profiles: [{ id: 'a', hostId: 'a', expiresAt: null, name: 'A', baseUrl: 'https://a.test' }],
  }
  let connection: RemoteConnection = { ...previous, error: 'offline' }
  let changed: (value: RemoteConnection) => void = () => {}
  const unsubscribe = vi.fn()
  const request = vi.fn(async (input: RemoteHostRequest): Promise<RemoteHostResult> => {
    if (input.action === 'switch') connection = { ...previous, generation: 3, activeId: input.id }
    return { connection }
  })
  window.desktopHost = {
    ...browserHost, isDesktop: true, kind: 'electron',
    remoteHosts: { request, onChange: async listener => { changed = listener; return unsubscribe } },
  }
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 48, width: 600, height: 480 } as DOMRect)
  return { request, unsubscribe, previous, change(next: RemoteConnection) { connection = next; changed(next) } }
}

it('reserves space for unscaled macOS window buttons when the remote workbench zooms', async () => {
  fixture()
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  render(<RemoteHostBoundary>local shell</RemoteHostBoundary>)
  await screen.findByRole('alert')
  expect(document.querySelector('header')?.style.paddingLeft).toBe('calc(80px / var(--app-zoom, 1))')
})

it('does not enter the local shell until the user explicitly chooses local even when the remote is unreachable', async () => {
  const f = fixture()
  render(<RemoteHostBoundary><span>local shell</span></RemoteHostBoundary>)
  expect(screen.queryByText('local shell')).toBeNull()
  expect(await screen.findByRole('alert')).toHaveTextContent('remoteHost.offline')
  fireEvent.click(screen.getByRole('button', { name: 'remoteHost.switchLocal' }))
  expect(await screen.findByText('local shell')).toBeVisible()
  expect(f.request).toHaveBeenCalledWith({ action: 'switch', generation: 1, id: 'local' })
  act(() => f.change({ ...f.previous, error: 'expired' }))
  expect(screen.getByText('local shell')).toBeVisible()
})

it('removes the live view slot on expiry, dropping a previous generation that arrives after revocation', async () => {
  const f = fixture()
  const { unmount } = render(<RemoteHostBoundary>local shell</RemoteHostBoundary>)
  await screen.findByRole('alert')
  const connected = { ...f.previous, generation: 2, hello: { hostId: 'a' } } as RemoteConnection
  act(() => f.change(connected))
  await waitFor(() => expect(f.request).toHaveBeenCalledWith({
    action: 'bounds', id: 'a', generation: 2, bounds: { x: 0, y: 48, width: 600, height: 480 },
  }))
  act(() => f.change({ ...f.previous, generation: 3, error: 'expired' }))
  expect(f.request).toHaveBeenCalledWith({ action: 'bounds', id: 'a', generation: 2, bounds: null })
  act(() => f.change(connected))
  expect(screen.getByRole('alert')).toHaveTextContent('remoteHost.expired')
  unmount()
  await waitFor(() => expect(f.unsubscribe).toHaveBeenCalledOnce())
})

it('passes browser and H5 children through without reading a desktop profile', () => {
  render(<RemoteHostBoundary><span>browser shell</span></RemoteHostBoundary>)
  expect(screen.getByText('browser shell')).toBeVisible()
})

it('preserves local history and navigation state across remote views and a late same-session event', async () => {
  const f = fixture()
  const previous = { state: window.history.state, url: window.location.href }
  try {
    const state = { host: 'local', sessionId: 'same', scrollTop: 480 }
    window.history.replaceState(state, '', '/?sessionId=same#local')
    const length = window.history.length
    render(<RemoteHostBoundary>local shell</RemoteHostBoundary>)
    await screen.findByRole('alert')
    const first = { ...f.previous, generation: 2, hello: { hostId: 'a' } } as RemoteConnection
    act(() => f.change(first))
    await waitFor(() => expect(f.request).toHaveBeenCalledWith(expect.objectContaining({ action: 'bounds', id: 'a' })))
    fireEvent.click(screen.getByRole('button', { name: 'remoteHost.switchLocal' }))
    expect(await screen.findByText('local shell')).toBeVisible()
    act(() => f.change(first))
    expect(window.history.state).toEqual(state)
    expect(window.history.length).toBe(length)
    expect(window.location.search + window.location.hash).toBe('?sessionId=same#local')
    expect(screen.getByText('local shell')).toBeVisible()
  } finally {
    window.history.replaceState(previous.state, '', previous.url)
  }
})

it('keeps the current host visible when an old reconnect fails with the new snapshot', async () => {
  const f = fixture()
  render(<RemoteHostBoundary>local shell</RemoteHostBoundary>)
  await screen.findByRole('alert')
  let resolve!: (value: RemoteHostResult) => void
  f.request.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  fireEvent.click(screen.getByRole('button', { name: 'common.retry' }))
  const current = {
    ...f.previous, generation: 3, revision: 5, activeId: 'b', hello: { hostId: 'b' },
  } as RemoteConnection
  act(() => f.change(current))
  await act(async () => resolve({ connection: current, error: 'failed' }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(f.request).not.toHaveBeenCalledWith({ action: 'bounds', id: 'b', generation: 3, bounds: null })
})

it('ignores a failed startup read after a newer connection has already arrived', async () => {
  const f = fixture()
  let reject!: (error: Error) => void
  f.request.mockImplementationOnce(() => new Promise((_, failed) => { reject = failed }))
  render(<RemoteHostBoundary>local shell</RemoteHostBoundary>)
  await waitFor(() => expect(f.request).toHaveBeenCalledWith({ action: 'status' }))
  act(() => f.change({ ...f.previous, generation: 2, hello: { hostId: 'a' } } as RemoteConnection))
  await act(async () => reject(new Error('late read')))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(f.request).not.toHaveBeenCalledWith({ action: 'bounds', id: 'a', generation: 2, bounds: null })
})

it('keeps the negotiated workspace when a loading snapshot arrives late in the same generation', async () => {
  const f = fixture()
  render(<RemoteHostBoundary>local shell</RemoteHostBoundary>)
  await screen.findByRole('alert')
  const loading = { ...f.previous, generation: 2, revision: 2 }
  act(() => f.change({ ...loading, revision: 3, hello: { hostId: 'a' } } as RemoteConnection))
  await waitFor(() => expect(f.request).toHaveBeenCalledWith(expect.objectContaining({ action: 'bounds', id: 'a' })))
  act(() => f.change(loading))
  expect(f.request).not.toHaveBeenCalledWith({ action: 'bounds', id: 'a', generation: 2, bounds: null })
})
