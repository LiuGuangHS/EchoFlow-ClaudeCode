import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { api } from '@/api/client'
import { parseTheme, type ThemeSnapshot } from '@/api/themes'
import { ThemeRuntime } from '@/features/theme/ThemeRuntime'
import { useThemeStore } from '@/stores/themeStore'
import { useUIStore } from '@/stores/uiStore'
import { THEME_PREFERENCES_STORAGE_KEY } from '@/theme/systemAppearance'
import { ThemeSettings } from './ThemeSettings'

vi.mock('@/i18n', () => ({
  useTranslation: () => (key: string, params?: { name: string }) => params?.name ? key + ' ' + params.name : key,
}))

const root = document.documentElement
const initial: ThemeSnapshot = { schemaVersion: 1, revision: 0, activeId: null, themes: [] }
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6qQAAAAASUVORK5CYII='
const manifest = parseTheme({
  schemaVersion: 1, name: 'Quiet ocean', baseGround: 'light',
  tokens: { '--cc-bg': '#fbfcff', '--cc-ac': '#215196' },
})
const saved: ThemeSnapshot = {
  ...initial, revision: 1, activeId: 'ocean',
  themes: [{ id: 'ocean', createdAt: '2026-01-01', updatedAt: '2026-01-01', manifest }],
}

function page(hostId = 'local') {
  return <><ThemeRuntime hostId={hostId} connectionId={1} /><ThemeSettings embedded /></>
}

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))

beforeEach(() => {
  vi.spyOn(api, 'get').mockResolvedValue(initial)
  vi.spyOn(api, 'post').mockResolvedValue(saved)
  useUIStore.setState({ theme: 'ink-blue', followSystemTheme: true })
  root.dataset.theme = 'ink-blue'
  root.style.colorScheme = 'dark'
  root.style.setProperty('--cc-bg', '#191922')
  localStorage.setItem(THEME_PREFERENCES_STORAGE_KEY, '{"version":99,"theme":"future"}')
})

afterEach(() => {
  cleanup()
  root.removeAttribute('data-theme')
  root.removeAttribute('style')
  localStorage.removeItem(THEME_PREFERENCES_STORAGE_KEY)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('theme settings with the desktop runtime', () => {
  it('imports from the file picker as an editable copy and keeps the active theme on a rejected file', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(saved)
    render(page())
    await screen.findByText('Quiet ocean')
    const input = screen.getByLabelText('configImport.import')
    fireEvent.change(input, { target: { files: [new File(['{}'], 'wrong.json')] } })
    expect(await screen.findByRole('alert')).toHaveTextContent('settings.themes.invalid')
    expect(root.dataset.customTheme).toBe('ocean')
    const file = new File([JSON.stringify({ ...manifest, id: 'ocean', name: 'Imported' })], 'skin.json')
    fireEvent.change(input, { target: { files: [file] } })
    expect(await screen.findByLabelText('settings.mcp.form.name')).toHaveValue('Imported')
    expect(useThemeStore.getState().targetId).toBeUndefined()
    fireEvent.change(screen.getByLabelText('settings.mcp.form.name'), { target: { value: 'Different name' } })
    vi.mocked(api.post).mockResolvedValueOnce({ ...saved, revision: 2 })
    click('common.save')
    await screen.findByText('Quiet ocean')
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).toMatchObject({ theme: { name: 'Different name' } })
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).not.toHaveProperty('targetId')
  })

  it('restores the latest system selection after a preference change inside a preview', async () => {
    render(page())
    fireEvent.click(await screen.findByRole('button', { name: 'settings.themes.new' }))
    fireEvent.change(screen.getByLabelText('settings.themes.base'), { target: { value: 'white' } })
    await act(async () => {
      useUIStore.setState({ theme: 'dark' })
      root.dataset.theme = 'dark'
      root.style.colorScheme = 'dark'
    })
    expect(root.dataset.theme).toBe('white')
    click('common.cancel')
    expect(root.dataset.theme).toBe('dark')
    expect(root.style.colorScheme).toBe('dark')
  })

  it('does not start a preview from a file that finishes after leaving settings', async () => {
    const view = render(page())
    await screen.findByRole('button', { name: 'settings.themes.new' })
    let finish!: (bytes: ArrayBuffer) => void
    const file = { size: 1024, arrayBuffer: () => new Promise<ArrayBuffer>(resolve => { finish = resolve }) } as File
    const pending = useThemeStore.getState().importFile(file)
    view.rerender(<ThemeRuntime hostId="local" connectionId={1} />)
    await act(async () => {
      finish(new TextEncoder().encode(JSON.stringify(manifest)).buffer)
      await pending
    })
    expect(root.dataset.customTheme).toBeUndefined()
    expect(useThemeStore.getState().draft).toBeNull()
  })
  it('previews successive edits, toggles them and undoes back to the manual system-following palette', async () => {
    render(page())
    fireEvent.click(await screen.findByRole('button', { name: 'settings.themes.new' }))
    const base = screen.getByLabelText('settings.themes.base')
    expect(within(base).getAllByRole('option')).toHaveLength(6)
    fireEvent.change(base, { target: { value: 'white' } })
    expect(root.dataset.theme).toBe('white')
    expect(root.style.colorScheme).toBe('light')
    fireEvent.change(screen.getByLabelText('settings.themes.prompt'), { target: { value: '背景 #fbfcff，强调色 #215196' } })
    click('settings.plugins.apply')
    expect(root.style.getPropertyValue('--cc-bg')).toBe('#fbfcff')
    expect(root.style.getPropertyValue('--cc-ac-rgb')).toBe('33, 81, 150')
    fireEvent.click(screen.getByLabelText('workspace.preview'))
    expect(root.dataset.theme).toBe('ink-blue')
    expect(root.style.getPropertyValue('--cc-bg')).toBe('#191922')
    fireEvent.click(screen.getByLabelText('workspace.preview'))
    expect(root.dataset.theme).toBe('white')
    click('common.undo')
    expect(root.style.getPropertyValue('--cc-bg')).toBe('#FFFFFF')
    click('common.undo')
    expect(root.dataset.theme).toBe('ink-blue')
    expect(screen.getByRole('button', { name: 'common.undo' })).toBeDisabled()
    click('settings.themes.redo')
    expect(root.dataset.theme).toBe('white')
    click('settings.themes.redo')
    expect(root.style.getPropertyValue('--cc-bg')).toBe('#fbfcff')
    expect(screen.getByRole('button', { name: 'settings.themes.redo' })).toBeDisabled()
    click('common.cancel')
    expect(root.dataset.customTheme).toBeUndefined()
    expect(root.style.colorScheme).toBe('dark')
    expect(useUIStore.getState().followSystemTheme).toBe(true)
    expect(localStorage.getItem(THEME_PREFERENCES_STORAGE_KEY)).toBe('{"version":99,"theme":"future"}')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('keeps the last selection on low contrast, then saves through the API and confirms deletion', async () => {
    render(page())
    fireEvent.click(await screen.findByRole('button', { name: 'settings.themes.new' }))
    fireEvent.change(screen.getByLabelText('settings.themes.base'), { target: { value: 'white' } })
    fireEvent.change(screen.getByLabelText('settings.themes.foreground'), { target: { value: '#ffffff' } })
    expect(screen.getByRole('alert')).toHaveTextContent('settings.themes.contrast')
    expect(root.dataset.theme).toBe('ink-blue')
    expect(button('settings.themes.saveApply')).toBeDisabled()
    click('common.undo')
    fireEvent.change(screen.getByLabelText('settings.mcp.form.name'), { target: { value: 'Quiet ocean' } })
    click('settings.themes.saveApply')
    await screen.findByText('Quiet ocean')
    expect(api.post).toHaveBeenCalledWith('/api/themes/save', expect.objectContaining({
      apply: true, expectedRevision: 0, theme: expect.objectContaining({ name: 'Quiet ocean' }),
    }), expect.anything())
    expect(root.dataset.customTheme).toBe('ocean')
    click('common.delete')
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('Quiet ocean')
    expect(api.post).toHaveBeenCalledTimes(1)
    vi.mocked(api.post).mockResolvedValueOnce({ ...initial, revision: 2 })
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.delete' }))
    await waitFor(() => expect(root.dataset.customTheme).toBeUndefined())
    expect(api.post).toHaveBeenLastCalledWith('/api/themes/delete', { id: 'ocean', expectedRevision: 1 }, expect.anything())
  })

  it('revokes wallpaper and corner resources and closes transient UI when a host changes', async () => {
    const createObjectURL = vi.fn().mockReturnValueOnce('blob:wall').mockReturnValueOnce('blob:corner')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createObjectURL
      static revokeObjectURL = revokeObjectURL
    })
    vi.mocked(api.get).mockResolvedValueOnce({
      ...saved, themes: [{ ...saved.themes[0], manifest: { ...manifest, visuals: {
        wallpaper: { source: png }, mascot: { assetId: png },
      } } }],
    })
    const view = render(page())
    await screen.findByText('Quiet ocean')
    const corner = document.body.querySelector('[data-theme-mascot]')
    expect(corner).toHaveAttribute('aria-hidden', 'true')
    expect(corner).toHaveClass('pointer-events-none')
    expect(root.dataset.themeWallpaper).toBe('both')
    click('settings.memory.edit')
    const decode = vi.spyOn(globalThis, 'atob')
    fireEvent.change(screen.getByLabelText('settings.mcp.form.name'), { target: { value: 'New name' } })
    expect(decode).not.toHaveBeenCalled()
    expect(createObjectURL).toHaveBeenCalledTimes(2)
    click('common.cancel')
    click('common.delete')
    view.rerender(page('remote'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(root.dataset.themeWallpaper).toBeUndefined()
    expect(document.body.querySelector('[data-theme-mascot]')).toBeNull()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:wall')
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:corner')
    await waitFor(() => expect(useThemeStore.getState().snapshot).toEqual(initial))
  })
})
