import { afterEach, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { useWorkbenchPreferences } from '@/stores/workbenchPreferences'
import { browserHost } from './desktopHost/browserHost'
import { notifyDesktop } from './desktopNotifications'
import { installCompletionFeedback, playCompletionSound } from './completionSound'
import { endConnection } from '@/api/connectionLifetime'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, 'desktopHost')
  useTabStore.setState(useTabStore.getInitialState(), true)
  useWorkbenchPreferences.setState(useWorkbenchPreferences.getInitialState(), true)
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
})

it('chimes independently of OS alerts, deduplicates, and resets unread counts on focus or host change', async () => {
  const badge = vi.fn(async (_count: number) => {})
  window.desktopHost = {
    ...browserHost, isDesktop: true, kind: 'electron',
    notifications: { ...browserHost.notifications, setBadgeCount: badge },
  }
  const start = vi.fn()
  const close = vi.fn(async () => {})
  vi.stubGlobal('AudioContext', class {
    state = 'running'
    currentTime = 0
    close = close
    createOscillator = () => ({ start, stop: vi.fn(), frequency: { value: 0 }, connect: vi.fn() })
    createGain = () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() })
  })
  useTabStore.setState({
    tabs: ['a', 'b'].map(sessionId => ({ sessionId, type: 'session', title: sessionId, status: 'idle' })),
    activeTabId: 'a',
  })
  useSettingsStore.setState({ desktopNotificationsEnabled: false })
  useWorkbenchPreferences.setState({ completionSound: true })
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  const notify = (sessionId: string, key: string) => notifyDesktop({
    cooldownScope: 'agent-completion', title: 'complete', body: 'ok',
    target: { type: 'session', sessionId }, dedupeKey: key,
  })
  const stop = installCompletionFeedback()
  try {
    await notify('a', 'a1')
    await notify('a', 'a1')
    await notify('b', 'b1')
    expect(start).toHaveBeenCalledTimes(2)
    expect(badge.mock.calls).toEqual([[0], [1], [2]])
    focus.mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    expect(badge).toHaveBeenLastCalledWith(1)
    await notify('a', 'a1')
    expect(badge).toHaveBeenLastCalledWith(1)
    endConnection()
    expect(badge).toHaveBeenLastCalledWith(0)
    await notify('b', 'b1')
    expect(badge).toHaveBeenLastCalledWith(1)
    useWorkbenchPreferences.setState({ completionSound: false })
    await playCompletionSound(true)
    expect(start).toHaveBeenCalledTimes(4)
  } finally { stop() }
  expect(close).toHaveBeenCalledOnce()
  expect(badge).toHaveBeenLastCalledWith(0)
  await notify('b', 'b2')
  expect(badge).toHaveBeenLastCalledWith(0)
})
