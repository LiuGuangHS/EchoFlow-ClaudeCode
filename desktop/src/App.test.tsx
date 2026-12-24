import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

const uninstallHiddenSessionRelease = vi.hoisted(() => vi.fn())
const installHiddenSessionRelease = vi.hoisted(() => vi.fn(() => uninstallHiddenSessionRelease))
const shell = vi.hoisted(() => ({ layout: 'desktop' as 'desktop' | 'phone' | 'tablet' }))

const runtime = vi.hoisted(() => ({ publicAccess: false }))
vi.mock('./components/layout/AppShell', () => ({ AppShell: () => <div data-testid="app-shell" /> }))
vi.mock('@/pages/TraceSession', () => ({
  TraceSession: ({ sessionId, standalone }: { sessionId: string; standalone?: boolean }) => (
    <div data-testid="trace-session" data-session-id={sessionId} data-standalone={String(standalone)} />
  ),
}))
vi.mock('./pages/RemoteAccess', () => ({
  RemoteAccessGate: () => <div data-testid="remote-access-gate" />,
}))
vi.mock('./components/mobile/mobileShellLayout', () => ({ useMobileShellLayout: () => shell.layout }))
vi.mock('./hooks/useScheduledTaskDesktopNotifications', () => ({ useScheduledTaskDesktopNotifications: () => {} }))
vi.mock('./lib/desktopNotificationNavigation', () => ({
  installDesktopNotificationNavigation: () => Promise.resolve(() => {}),
}))
vi.mock('./lib/publicAccessRuntime', () => ({ isPublicAccessRuntime: () => runtime.publicAccess }))
vi.mock('./stores/hiddenSessionRelease', () => ({ installHiddenSessionRelease }))

import { t } from './i18n'
import type { RemoteHostRequest } from './lib/desktopHost/remoteHosts'
import { App } from './App'
import { useChatStore } from './stores/chatStore'
import { usePowerSettingsStore } from './stores/powerSettingsStore'
import { browserHost } from './lib/desktopHost/browserHost'

describe('App', () => {
  afterEach(() => {
    cleanup()
    shell.layout = 'desktop'
    runtime.publicAccess = false
    window.history.replaceState(null, '', '/')
    installHiddenSessionRelease.mockClear()
    uninstallHiddenSessionRelease.mockClear()
    Reflect.deleteProperty(window, 'desktopHost')
    vi.restoreAllMocks()
  })

  it('mounts the requested standalone trace instead of the normal shell', () => {
    window.history.replaceState(null, '', '/?traceWindow=1&traceSessionId=session%2Ftrace')
    render(<App />)
    expect(screen.getByTestId('trace-session')).toHaveAttribute('data-session-id', 'session/trace')
    expect(screen.getByTestId('trace-session')).toHaveAttribute('data-standalone', 'true')
    expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument()
    expect(installHiddenSessionRelease).not.toHaveBeenCalled()
  })

  it.each(['/', '/?traceSessionId=session-1', '/?traceWindow=1', '/?traceWindow=0&traceSessionId=session-1'])(
    'keeps the normal shell for an ordinary or incomplete launch: %s', (url) => {
      window.history.replaceState(null, '', url)
      render(<App />)
      expect(screen.getByTestId('app-shell')).toBeInTheDocument()
      expect(screen.queryByTestId('trace-session')).not.toBeInTheDocument()
    },
  )

  it('keeps standalone trace launches behind the public access gate', () => {
    runtime.publicAccess = true
    window.history.replaceState(null, '', '/?traceWindow=1&traceSessionId=session-1')
    render(<App />)
    expect(screen.getByTestId('remote-access-gate')).toBeInTheDocument()
    expect(screen.queryByTestId('trace-session')).not.toBeInTheDocument()
  })

  it('keeps local subscriptions behind the host selection, including offline startup', async () => {
    const request = vi.fn(async (input: RemoteHostRequest) => ({
      connection: input.action === 'switch'
        ? { activeId: 'local', generation: 3, revision: 3, profiles: [] }
        : { activeId: 'remote', generation: 2, revision: 2, profiles: [], error: 'offline' as const },
    }))
    window.desktopHost = {
      ...browserHost, kind: 'electron', isDesktop: true,
      remoteHosts: { request, onChange: async () => () => {} },
    }
    const restore = vi.spyOn(usePowerSettingsStore.getState(), 'restore').mockResolvedValue(undefined)
    render(<App />)
    expect(screen.queryByTestId('app-shell')).toBeNull()
    expect(await screen.findByRole('alert')).toHaveTextContent(t('remoteHost.offline'))
    expect(installHiddenSessionRelease).not.toHaveBeenCalled()
    expect(restore).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: t('remoteHost.switchLocal') }))
    expect(await screen.findByTestId('app-shell')).toBeInTheDocument()
    expect(request).toHaveBeenCalledWith({ action: 'switch', id: 'local', generation: 2 })
    expect(restore).toHaveBeenCalledOnce()
  })

  it('restores the power preference when the desktop app starts without opening settings', async () => {
    window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
    const restore = vi.spyOn(usePowerSettingsStore.getState(), 'restore').mockResolvedValue(undefined)
    await act(async () => { render(<App />) })
    expect(restore).toHaveBeenCalledTimes(1)
  })

  it('does not restore native power settings in a browser', () => {
    const restore = vi.spyOn(usePowerSettingsStore.getState(), 'restore').mockResolvedValue(undefined)
    render(<App />)
    expect(restore).not.toHaveBeenCalled()
  })

  // Without it, a tab closed with "Keep running" — or a session the phone has
  // left — holds its CLI and MCP servers for as long as the page lives (#1485).
  it('releases off-screen session sockets for as long as it is mounted', () => {
    const { unmount } = render(<App />)

    expect(installHiddenSessionRelease).toHaveBeenCalledTimes(1)
    expect(installHiddenSessionRelease).toHaveBeenCalledWith(useChatStore, { scope: 'open-tabs' })
    expect(uninstallHiddenSessionRelease).not.toHaveBeenCalled()

    unmount()
    expect(uninstallHiddenSessionRelease).toHaveBeenCalledTimes(1)
  })

  it('treats only the page on screen as shown in the phone and tablet shells', () => {
    shell.layout = 'phone'
    const { rerender } = render(<App />)
    expect(installHiddenSessionRelease).toHaveBeenLastCalledWith(useChatStore, { scope: 'active-tab' })

    // Widening into the desktop layout swaps the rule in place.
    shell.layout = 'desktop'
    rerender(<App />)
    expect(uninstallHiddenSessionRelease).toHaveBeenCalledTimes(1)
    expect(installHiddenSessionRelease).toHaveBeenLastCalledWith(useChatStore, { scope: 'open-tabs' })

    shell.layout = 'tablet'
    rerender(<App />)
    expect(installHiddenSessionRelease).toHaveBeenLastCalledWith(useChatStore, { scope: 'active-tab' })
  })
})
