import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { browserHost } from '../lib/desktopHost/browserHost'
import { DesktopSettings as Settings } from './Settings'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'

/**
 * The rail is a scroll container taller than its viewport, and Settings
 * remounts every time the tab is re-entered — notably when another surface
 * sends the user to a specific section. These cover the two halves of landing
 * correctly: the right section is shown, and its rail entry is in view.
 */
describe('Settings section navigation', () => {
  const scrollIntoView = vi.fn()

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    })
    useSettingsStore.setState({ locale: 'en' })
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null })
  })

  afterEach(() => {
    cleanup()
    scrollIntoView.mockClear()
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null })
  })

  it('organizes all settings sections into five named groups with About independent', () => {
    render(<Settings />)

    const rail = within(screen.getByRole('navigation', { name: 'Settings' }))
    const expectedGroups = [
      { name: 'Models & Runtime', entries: ['Model Settings', 'Runtime management'] },
      { name: 'Preferences', entries: ['General', 'Network', 'Data & Storage', 'Voice Input', 'Pets'] },
      { name: 'Capabilities', entries: ['Agents', 'Skills', 'Plugins', 'MCP', 'Memory', 'Computer Use', 'Browser Use'] },
      { name: 'Remote Access', entries: ['Remote hosts', 'Phone connection', 'IM Adapters'] },
      { name: 'Tools & Activity', entries: ['Terminal', 'Token usage', 'Trace', 'Diagnostics'] },
    ]
    const groups = rail.getAllByRole('group')
    expect(groups).toHaveLength(5)
    expectedGroups.forEach(({ name, entries }, index) => {
      const group = rail.getByRole('group', { name })
      expect(groups[index]).toBe(group)
      expect(within(group).getByRole('heading', { name })).toBeVisible()
      expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual(entries)
    })

    const entries = rail.getAllByRole('button')
    expect(entries.map((button) => button.textContent)).toEqual([
      ...expectedGroups.flatMap((group) => group.entries), 'About',
    ])
    expect(entries).toHaveLength(22)
    expect(new Set(entries.map((button) => button.textContent)).size).toBe(22)
    expect(rail.getByRole('button', { name: 'About' }).closest('[role="group"]')).toBeNull()
  })

  it('names the five groups in Chinese without reverting the phone connection label', () => {
    useSettingsStore.setState({ locale: 'zh' })
    render(<Settings />)

    const rail = within(screen.getByRole('navigation', { name: '设置' }))
    const groups = rail.getAllByRole('group')
    expect(groups).toHaveLength(5)
    const names = ['模型与运行', '偏好', '能力扩展', '远程接入', '工具与观测']
    names.forEach((name, index) => {
      const group = rail.getByRole('group', { name })
      expect(groups[index]).toBe(group)
      expect(within(group).getByRole('heading', { name })).toBeVisible()
    })
    expect(within(rail.getByRole('group', { name: '远程接入' })).getByRole('button', { name: '手机连接' })).toBeVisible()
    expect(rail.getByRole('button', { name: '关于' }).closest('[role="group"]')).toBeNull()
  })

  it('opens a setting by keyboard using the localized group and option, then resets the search', async ({ onTestFinished }) => {
    useUIStore.setState({ activeSettingsTab: 'diagnostics' })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ providers: [], status: { running: false } }))
    onTestFinished(() => fetch.mockRestore())
    render(<Settings />)
    const input = screen.getByRole('combobox', { name: 'Search settings' })
    fireEvent.change(input, { target: { value: 'preferences sidebar' } })
    expect(screen.getByRole('option', { name: /Sidebar position/ })).toBeVisible()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByRole('button', { name: 'General', current: 'page' })).toBeVisible()
    expect(input).toHaveValue('')
    expect(input).toHaveFocus()
  })

  it('opens the section a pending request asked for and clears the request', async () => {
    useUIStore.setState({ pendingSettingsTab: 'diagnostics' })

    render(<Settings />)

    await waitFor(() => {
      expect(useUIStore.getState().activeSettingsTab).toBe('diagnostics')
    })
    expect(useUIStore.getState().pendingSettingsTab).toBeNull()
    expect(screen.getByRole('button', { name: 'Diagnostics', current: 'page' })).toBeInTheDocument()
  })

  it('brings the selected rail entry into view on mount', async () => {
    useUIStore.setState({ activeSettingsTab: 'diagnostics' })

    render(<Settings />)

    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    })
    const railEntry = screen.getByRole('button', { name: 'Diagnostics', current: 'page' })
    expect(railEntry).toBeInTheDocument()
  })

  it('shows the installation entry at the top when phone connection is requested from an already scrolled settings page', async () => {
    render(<Settings />)
    const scroller = screen.getByTestId('settings-page-frame').parentElement!
    scroller.scrollTop = 900
    act(() => useUIStore.getState().setPendingSettingsTab('h5Access'))
    await screen.findByRole('heading', { name: 'Get EchoFlow AgentMates on your phone' })
    expect(scroller.scrollTop).toBe(0)
    // Re-entering the current section must bring its installation card back too.
    scroller.scrollTop = 600
    act(() => useUIStore.getState().setPendingSettingsTab('h5Access'))
    expect(scroller.scrollTop).toBe(0)
    expect(useUIStore.getState().pendingSettingsTab).toBeNull()
  })

  it('opens remote host management without exposing it in the phone connection pane', async ({ onTestFinished }) => {
    const original = window.desktopHost
    onTestFinished(() => {
      if (original) window.desktopHost = original
      else delete window.desktopHost
    })
    window.desktopHost = {
      ...browserHost, kind: 'electron', isDesktop: true,
      remoteHosts: {
        request: async () => ({ connection: { activeId: 'fixture', generation: 1, revision: 1, profiles: [] } }),
        onChange: async () => () => {},
      },
    }
    render(<Settings />)
    fireEvent.click(screen.getByRole('button', { name: 'Remote hosts' }))
    expect(useUIStore.getState().activeSettingsTab).toBe('remoteHosts')
    expect(await screen.findByRole('heading', { name: 'Remote hosts' })).toBeVisible()
    expect(screen.getByLabelText('Pairing link')).toHaveAttribute('type', 'password')
    fireEvent.click(screen.getByRole('button', { name: 'Phone connection' }))
    expect(screen.queryByRole('heading', { name: 'Remote hosts' })).toBeNull()
  })

  it('offers the restored Trace section again', () => {
    render(<Settings />)

    expect(screen.getByRole('button', { name: 'Trace' })).toBeInTheDocument()
  })

  it('follows the selection when another section is picked', () => {
    render(<Settings />)
    scrollIntoView.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Diagnostics' }))

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    expect(useUIStore.getState().activeSettingsTab).toBe('diagnostics')
  })

  it('keeps the rail on paper so the Settings tab meets its own content', () => {
    render(<Settings />)

    const rail = screen.getByRole('button', { name: 'Model Settings' })
      .closest('[data-testid="settings-navigation"]')

    // This rail is what sits directly under the Settings tab, and the tab is
    // filled with paper precisely so its bottom edge runs unbroken into the
    // view it opens onto. The rail used to be
    // `--color-surface-container-low`, which resolves to the same value as the
    // strip's trough — making Settings the one tab in the app whose paper met
    // a different colour at its own bottom edge, a white card stranded on a
    // grey panel. Paper plus the rule, the way the workbench and the diff
    // split already do it.
    expect(rail?.className).toContain('bg-[var(--color-surface)]')
    expect(rail?.className).not.toContain('bg-[var(--color-surface-container-low)]')
    // The rule is what separates the rail from the section beside it now, so
    // it is load-bearing rather than trim.
    expect(rail?.className).toContain('border-r')
    // Page chrome stays left-pinned. Chasing the settings tab's strip offset used
    // to shove this rail mid-panel whenever the tab was not leading.
    expect((rail as HTMLElement).style.marginLeft).toBe('')
  })

  it('gives every pane the same wide, fluid page frame', () => {
    render(<Settings />)

    const frameFor = () => screen.getByTestId('settings-page-frame')
    // The old 700px cap left explorer-style panes (memory, skills) squeezed
    // into the middle of an empty page. The frame now fills the column up to
    // 1120px and is the only place a pane's width is set.
    expect(frameFor()).toHaveClass('w-full', 'max-w-[1120px]')
    expect(frameFor().className).not.toContain('max-w-[700px]')

    // Switching panes must not move the header, so the frame is shared.
    const providersClass = frameFor().className
    fireEvent.click(screen.getByRole('button', { name: 'Diagnostics' }))
    expect(frameFor().className).toBe(providersClass)
  })
})
