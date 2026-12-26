import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom'

vi.mock('../../i18n', () => ({
  useTranslation: () => (key: string, params?: Record<string, string | number>) => {
    const template = {
      'openProject.openIn': 'Open in {target}',
      'openProject.openProject': 'Open project',
      'openProject.openFailed': 'Could not open project',
      'openProject.retryTargets': 'Retry loading apps',
    }[key] ?? key

    if (!params) return template
    return Object.entries(params).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      template,
    )
  },
}))

const storeMocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  refreshTargets: vi.fn(),
  ensureTargets: vi.fn(),
  openTarget: vi.fn(),
  state: {
    targets: [] as Array<{
      id: string
      kind: 'ide' | 'file_manager'
      label: string
      icon: string
      iconUrl?: string
      platform: string
    }>,
    primaryTargetId: null as string | null,
    loading: false,
    error: null as string | null,
  },
}))

vi.mock('../../stores/uiStore', () => ({
  useUIStore: { getState: () => ({ addToast: storeMocks.addToast }) },
}))

vi.mock('../../stores/openTargetStore', () => ({
  useOpenTargetStore: (
    selector: (state: typeof storeMocks.state & {
      ensureTargets: typeof storeMocks.ensureTargets
      refreshTargets: typeof storeMocks.refreshTargets
      openTarget: typeof storeMocks.openTarget
    }) => unknown,
  ) => selector({
    ...storeMocks.state,
    ensureTargets: storeMocks.ensureTargets,
    refreshTargets: storeMocks.refreshTargets,
    openTarget: storeMocks.openTarget,
  }),
}))

import { OpenProjectMenu } from './OpenProjectMenu'

function renderDropdown() {
  storeMocks.state.targets = [
    { id: 'vscode', kind: 'ide', label: 'VS Code', icon: 'vscode', platform: 'darwin' },
    { id: 'finder', kind: 'file_manager', label: 'Finder', icon: 'finder', platform: 'darwin' },
  ]
  const { rerender } = render(<OpenProjectMenu path="/repo" />)
  return { trigger: screen.getByRole('button', { name: 'Open project' }), rerender }
}

describe('OpenProjectMenu', () => {
  beforeEach(() => {
    storeMocks.ensureTargets.mockReset()
    storeMocks.refreshTargets.mockReset()
    storeMocks.addToast.mockReset()
    storeMocks.openTarget.mockReset()
    storeMocks.state = {
      targets: [],
      primaryTargetId: null,
      loading: false,
      error: null,
    }
  })

  it.each([
    ['aligns the right edges below the trigger', 400, 20, 224, 54],
    ['clamps at the left edge', 0, 20, 12, 54],
    ['clamps at the right edge', window.innerWidth - 44, 20, window.innerWidth - 232, 54],
  ] as const)('%s', async (_, x, y, left, top) => {
    const { trigger } = renderDropdown()
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(window.innerWidth)
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(window.innerHeight)
    const panelWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.querySelector('[role="menu"]') ? 220 : 0
    })
    const original = HTMLElement.prototype.getBoundingClientRect
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === trigger) return new DOMRect(x, y, 44, 28)
      if (this.getAttribute('role') === 'menu') return new DOMRect(0, 0, 220, window.innerHeight)
      return original.call(this)
    })
    try {
      fireEvent.click(trigger)
      const menu = screen.getByRole('menu')
      await waitFor(() => expect(menu).toBeVisible())
      const panel = menu.parentElement!
      expect(panel).toHaveStyle({ transform: `translate(${left}px, ${top}px)` })
      expect(panel.style.getPropertyValue('--available-height')).toBe(`${window.innerHeight - top - 12}px`)
      expect(menu).toHaveClass('max-h-[var(--available-height)]')
    } finally {
      rect.mockRestore()
      width.mockRestore()
      height.mockRestore()
      panelWidth.mockRestore()
    }
  })

  it('moves focus through the commands and returns it to the trigger on Escape', async () => {
    const { trigger } = renderDropdown()
    fireEvent.click(trigger)
    const first = screen.getByRole('menuitem', { name: 'VS Code' })
    const last = screen.getByRole('menuitem', { name: 'Finder' })
    await waitFor(() => expect(first).toHaveFocus())
    fireEvent.keyDown(first, { key: 'ArrowUp' })
    await waitFor(() => expect(last).toHaveFocus())
    fireEvent.keyDown(last, { key: 'ArrowDown' })
    await waitFor(() => expect(first).toHaveFocus())
    fireEvent.keyDown(first, { key: 'Escape' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('keeps commands available when the conversation follows new messages', async () => {
    const { trigger } = renderDropdown()
    const chat = document.createElement('section')
    document.body.append(chat)
    try {
      fireEvent.click(trigger)
      const first = await screen.findByRole('menuitem', { name: 'VS Code' })
      await waitFor(() => expect(first).toHaveFocus())
      fireEvent.scroll(chat)
      expect(trigger).toHaveAttribute('aria-expanded', 'true')
      fireEvent.keyDown(first, { key: 'End' })
      await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Finder' })).toHaveFocus())
    } finally {
      chat.remove()
    }
  })

  it('keeps internal scrolling usable and closes on resize or a project change', () => {
    const { trigger, rerender } = renderDropdown()
    fireEvent.click(trigger)
    fireEvent.scroll(screen.getByRole('menu'))
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    fireEvent.resize(window)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    fireEvent.click(trigger)
    rerender(<OpenProjectMenu path="/other" />)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('keeps a reopened menu available when the previous command finishes', async () => {
    let finish!: () => void
    storeMocks.openTarget.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    const { trigger } = renderDropdown()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Finder' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    fireEvent.click(trigger)
    await act(async () => finish())
    await waitFor(() => expect(screen.getByRole('menu')).toBeVisible())
  })

  it('closes on a second trigger click and on an outside press', async () => {
    const { trigger } = renderDropdown()
    fireEvent.click(trigger)
    await waitFor(() => expect(screen.getByRole('menu')).toBeVisible())
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    fireEvent.click(trigger)
    await waitFor(() => expect(screen.getByRole('menu')).toBeVisible())
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(storeMocks.openTarget).not.toHaveBeenCalled()
  })

  it.each(['success', 'failure', 'moved'])('keeps the keyboard entry during retry (%s)', async (result) => {
    let finish!: () => void
    storeMocks.refreshTargets.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    storeMocks.state.error = 'unavailable'
    const view = <><OpenProjectMenu path="/repo" /><button>Other</button></>
    const { rerender } = render(view)
    const retry = screen.getByRole('button', { name: 'Retry loading apps' })
    retry.focus()
    fireEvent.click(retry)
    storeMocks.state.error = null
    storeMocks.state.loading = true
    rerender(<><OpenProjectMenu path="/repo" /><button>Other</button></>)
    expect(retry).toHaveFocus()
    expect(retry).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(retry)
    expect(storeMocks.refreshTargets).toHaveBeenCalledTimes(1)
    const other = screen.getByRole('button', { name: 'Other' })
    if (result === 'moved') other.focus()
    storeMocks.state.loading = false
    if (result === 'failure') {
      storeMocks.state.error = 'unavailable'
    } else {
      storeMocks.state.targets = [
        { id: 'vscode', kind: 'ide', label: 'VS Code', icon: 'vscode', platform: 'darwin' },
        { id: 'finder', kind: 'file_manager', label: 'Finder', icon: 'finder', platform: 'darwin' },
      ]
    }
    await act(async () => finish())
    rerender(view)
    if (result === 'success') expect(screen.getByRole('button', { name: 'Open project' })).toHaveFocus()
    if (result === 'failure') expect(retry).toHaveFocus()
    if (result === 'moved') expect(other).toHaveFocus()
  })

  it('offers a manual retry only when discovery failed without targets', async () => {
    const { rerender } = render(<OpenProjectMenu path="/repo" />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    storeMocks.state.error = 'unavailable'
    rerender(<OpenProjectMenu path="/repo" />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry loading apps' })) })
    expect(storeMocks.refreshTargets).toHaveBeenCalledTimes(1)
    expect(storeMocks.openTarget).not.toHaveBeenCalled()
    storeMocks.state.error = null
    storeMocks.state.targets = [{ id: 'finder', kind: 'file_manager', label: 'Finder', icon: 'finder', platform: 'darwin' }]
    rerender(<OpenProjectMenu path="/repo" />)
    expect(screen.getByRole('button', { name: 'Open in Finder' })).toBeVisible()
  })

  it('allows retry after failure and opens the current project after a path change', async () => {
    storeMocks.openTarget.mockRejectedValueOnce(new Error('failed')).mockResolvedValue(undefined)
    const { trigger, rerender } = renderDropdown()
    async function openFinder() {
      fireEvent.click(trigger)
      fireEvent.click(screen.getByRole('menuitem', { name: 'Finder' }))
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    }

    await openFinder()
    expect(storeMocks.addToast).toHaveBeenCalledWith({ type: 'error', message: 'Could not open project' })
    await openFinder()
    rerender(<OpenProjectMenu path="/other" />)
    await openFinder()
    expect(storeMocks.openTarget.mock.calls).toEqual([
      ['finder', '/repo'],
      ['finder', '/repo'],
      ['finder', '/other'],
    ])
  })

  it('renders a single Finder action when only file manager is detected', async () => {
    storeMocks.state.targets = [{ id: 'finder', kind: 'file_manager', label: 'Finder', icon: 'finder', platform: 'darwin' }]
    storeMocks.state.primaryTargetId = 'finder'
    storeMocks.openTarget.mockResolvedValue(undefined)

    render(<OpenProjectMenu path="/repo" />)

    await waitFor(() => expect(storeMocks.ensureTargets).toHaveBeenCalled())
    const action = screen.getByRole('button', { name: 'Open in Finder' })
    expect(action).toHaveAttribute('title', 'Open in Finder')
    expect(action).not.toHaveAttribute('aria-haspopup')
    expect(action).not.toHaveAttribute('aria-expanded')
    await act(async () => {
      fireEvent.click(action)
    })

    expect(storeMocks.openTarget).toHaveBeenCalledWith('finder', '/repo')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('renders a dropdown with detected IDEs and Finder', async () => {
    storeMocks.state.targets = [
      { id: 'vscode', kind: 'ide', label: 'VS Code', icon: 'vscode', iconUrl: '/api/open-targets/icons/vscode', platform: 'darwin' },
      { id: 'finder', kind: 'file_manager', label: 'Finder', icon: 'finder', iconUrl: '/api/open-targets/icons/finder', platform: 'darwin' },
    ]
    storeMocks.state.primaryTargetId = 'vscode'
    storeMocks.openTarget.mockResolvedValue(undefined)

    const { container } = render(<OpenProjectMenu path="/repo" />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open project' }))
    })
    expect(screen.getByRole('menu')).toBeInTheDocument()
    // Never a direct `<img src>` at the endpoint: that is a cross-origin no-cors
    // subresource, it carries no Authorization header, and the server answers 401.
    // TargetIcon fetches the bytes and hands the DOM a blob URL instead.
    expect([
      ...Array.from(container.querySelectorAll('img')),
      ...Array.from(document.body.querySelectorAll('[role="menu"] img')),
    ].map((img) => img.getAttribute('src'))).not.toContain('/api/open-targets/icons/vscode')
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Finder' }))
    })

    expect(storeMocks.openTarget).toHaveBeenCalledWith('finder', '/repo')
  })

  it('does not render without a path', () => {
    const { container } = render(<OpenProjectMenu path={null} />)
    expect(container).toBeEmptyDOMElement()
  })
})
