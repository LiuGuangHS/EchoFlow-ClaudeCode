import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { publicAccessApi } from '@/api/publicAccess'
import { browserHost } from '@/lib/desktopHost/browserHost'
import type { RemoteConnection, RemoteHostRequest, RemoteHostResult } from '@/lib/desktopHost/remoteHosts'
import { RemoteHostSettings } from './RemoteHostSettings'

vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => key }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete window.desktopHost
})

function setup(local = false) {
  let changed: (next: RemoteConnection) => void = () => {}
  const connection: RemoteConnection = {
    generation: 7, revision: 1, activeId: local ? 'local' : 'a',
    profiles: [{ id: 'a', hostId: 'host-a', name: 'Alpha', baseUrl: 'https://a.test', expiresAt: null, sessionOnly: true }],
    hello: local ? undefined : {
      protocol: 1, hostId: 'host-a', deviceId: 'fixture', version: '0.9.0', platform: 'linux', directory: '/srv/one', expiresAt: Date.now() + 60000,
      capabilities: { projects: true, git: true, browser: true, login: true, extensions: false, im: true, settings: true, localRuntimeControl: false },
      diagnostics: { headless: true, systemBrowser: false, chineseFonts: 'missing' },
    },
  }
  const request = vi.fn(async (input: RemoteHostRequest): Promise<RemoteHostResult> => {
    if (input.action === 'pair') return { connection, pairing: 'pending' }
    if (input.action === 'preview') return { connection, choices: [
      { kind: 'provider', id: 'key', name: 'Test', status: 'ready' },
      { kind: 'mcp', id: 'mcp', name: 'Local helper', status: 'unsupported' },
    ] }
    if (input.action === 'apply') return { connection, choices: [{ kind: 'provider', id: 'key', name: 'Test', status: 'added' }] }
    return { connection }
  })
  window.desktopHost = {
    ...browserHost, isDesktop: true, kind: 'electron',
    remoteHosts: { request, onChange: async handler => { changed = handler; return () => {} } },
    publicAccess: { ...browserHost.publicAccess, getStatus: vi.fn().mockResolvedValue({ state: 'failed', diagnostic: 'edge-tls' }) },
  }
  return { request, connection, change: (next: RemoteConnection) => changed(next) }
}

it('removes previous selections and ignores an old receipt when the active host changes', async () => {
  const { request, connection, change } = setup()
  render(<RemoteHostSettings />)
  await screen.findByText('/srv/one')
  fireEvent.click(screen.getByRole('button', { name: 'common.select' }))
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Test' }))
  let respond!: (reply: RemoteHostResult) => void
  request.mockImplementationOnce(() => new Promise(resolve => { respond = resolve }))
  fireEvent.click(screen.getByRole('button', { name: 'remoteHost.sync' }))
  const other: RemoteConnection = {
    generation: 8, revision: 2, activeId: 'b',
    profiles: [{ id: 'b', name: 'Beta', hostId: 'host-b', baseUrl: 'https://b.test', expiresAt: null }],
    hello: { ...connection.hello!, hostId: 'host-b', directory: '/srv/two' },
  }
  act(() => change(other))
  expect(await screen.findByText('/srv/two')).toBeVisible()
  expect(screen.queryByRole('checkbox', { name: 'Test' })).toBeNull()
  await act(async () => respond({ connection, choices: [{ kind: 'provider', id: 'key', name: 'Test', status: 'added' }] }))
  expect(screen.queryByText('echoflowApiOfficialLogin.added')).toBeNull()
  expect(screen.getByRole('button', { name: 'common.select' })).toBeEnabled()
})

it('presents prerequisites and only sends the explicitly selected provider to the current host', async () => {
  const { request } = setup()
  render(<RemoteHostSettings />)
  expect(await screen.findByText('/srv/one')).toBeVisible()
  expect(screen.getByText('remoteHost.sessionOnly')).toBeVisible()
  expect(screen.getByText(/remoteHost.headless/)).toHaveTextContent(/remoteHost.noBrowser.*remoteHost.noFonts/)
  fireEvent.click(screen.getByRole('button', { name: 'common.select' }))
  const check = await screen.findByRole('checkbox', { name: 'Test' })
  expect(screen.getByText(/settings.providers.apiKey/)).toBeVisible()
  expect(check).not.toBeChecked()
  expect(screen.getByText('remoteHost.syncUnsupported')).toBeVisible()
  const apply = screen.getByRole('button', { name: 'remoteHost.sync' })
  expect(apply).toBeDisabled()
  fireEvent.click(check)
  fireEvent.click(apply)
  expect(request).toHaveBeenCalledWith({ action: 'apply', selection: ['key'], id: 'a', generation: 7 })
  expect(await screen.findByText('echoflowApiOfficialLogin.added')).toBeVisible()
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('clears the one-use link, requires the owning desktop approval, and cancels the pending claim on leaving', async () => {
  const { request } = setup()
  const { unmount } = render(<RemoteHostSettings />)
  const label = await screen.findByLabelText('remoteHost.name')
  const address = screen.getByLabelText('remoteHost.pairLink')
  const button = screen.getByRole('button', { name: 'publicAccess.requestPair' })
  fireEvent.change(label, { target: { value: 'Desktop A' } })
  fireEvent.change(address, { target: { value: 'https://a.test/?token=local' } })
  expect(button).toBeDisabled()
  const link = 'https://a.test/remote#pair=' + 'a'.repeat(43)
  fireEvent.change(address, { target: { value: link } })
  fireEvent.click(button)
  expect(await screen.findByText('publicAccess.phonePending')).toBeVisible()
  expect(screen.queryByDisplayValue(link)).toBeNull()
  expect(request).toHaveBeenCalledWith({ action: 'pair', name: 'Desktop A', link, attempt: expect.any(String) })
  unmount()
  expect(request).toHaveBeenCalledWith({ action: 'cancelPair', attempt: expect.any(String) })
})

it('requires a fresh selection after losing a sync receipt', async () => {
  const { request, connection } = setup()
  render(<RemoteHostSettings />)
  fireEvent.click(await screen.findByRole('button', { name: 'common.select' }))
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Test' }))
  request.mockResolvedValueOnce({ connection, error: 'offline' })
  fireEvent.click(screen.getByRole('button', { name: 'remoteHost.sync' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('remoteHost.offline')
  expect(screen.queryByRole('button', { name: 'remoteHost.sync' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'common.select' }))
  expect(await screen.findByRole('checkbox', { name: 'Test' })).not.toBeChecked()
  expect(request.mock.calls.filter(([input]) => input.action === 'apply')).toHaveLength(1)
})

it('drops pending actions and cached results after the host withdraws an individual capability', async () => {
  const { connection, request, change } = setup()
  render(<RemoteHostSettings />)
  await screen.findByText('/srv/one')
  const granted = {
    ...connection, revision: 2,
    hello: { ...connection.hello!, capabilities: { ...connection.hello!.capabilities, extensions: true } },
  }
  act(() => change(granted))
  request.mockResolvedValueOnce({
    connection: granted, choices: [{ kind: 'skill', id: 'fixture', name: 'Sample', status: 'ready' }],
  })
  fireEvent.click(screen.getByRole('button', { name: 'common.select' }))
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Sample' }))
  let finish!: (reply: RemoteHostResult) => void
  request.mockImplementationOnce(() => new Promise(done => { finish = done }))
  fireEvent.click(screen.getByRole('button', { name: 'trace.status' }))
  act(() => change({
    ...connection, revision: 3, hello: { ...connection.hello!, capabilities: { ...connection.hello!.capabilities, im: false } },
  }))
  await act(async () => finish({ connection: granted, running: ['telegram'] }))
  act(() => change({ ...granted, revision: 4 }))
  expect(screen.queryByText('telegram')).toBeNull()
  expect(screen.queryByRole('button', { name: 'remoteHost.sync' })).toBeNull()
})

it('changes a single scoped privilege only on the owning desktop and shows the registered proxy stage', async () => {
  setup(true)
  vi.spyOn(publicAccessApi, 'get').mockResolvedValue({
    devices: [{ id: 'd1', name: 'Desk', expiresAt: Date.now() + 60000, createdAt: Date.now() }],
    pending: [], enabled: true, port: 8900, publicUrl: 'https://a.test',
  })
  vi.spyOn(api, 'get').mockResolvedValue({ devices: [{ id: 'd1', grants: [] }] })
  const put = vi.spyOn(api, 'put').mockResolvedValue({})
  render(<RemoteHostSettings />)
  const login = await screen.findByRole('switch', { name: 'remoteHost.login' })
  expect(login).not.toBeChecked()
  expect(screen.getByText('remoteHost.edgeTls')).toBeVisible()
  expect(put).not.toHaveBeenCalled()
  fireEvent.click(login)
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/remote-host/grants', { deviceId: 'd1', grant: 'login', enabled: true }))
})

it('cancels a login relay when its settings page is dismissed', async () => {
  const { request } = setup()
  const { unmount } = render(<RemoteHostSettings />)
  await screen.findByText('/srv/one')
  request.mockImplementationOnce(() => new Promise(() => {}))
  fireEvent.click(screen.getAllByRole('button', { name: 'remoteHost.login' })[0]!)
  expect(await screen.findByText('remoteHost.loginWaiting')).toBeVisible()
  unmount()
  expect(request).toHaveBeenCalledWith({ action: 'cancelLogin', id: 'a', generation: 7 })
})
