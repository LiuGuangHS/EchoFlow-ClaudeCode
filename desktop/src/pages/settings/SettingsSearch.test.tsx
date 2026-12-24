import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { SettingsSearch } from './SettingsSearch'

beforeEach(() => { useSettingsStore.setState({ locale: 'en' }) })
afterEach(() => {
  cleanup()
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
})

describe('SettingsSearch', () => {
  it.each([
    ['Model Settings', 'providers'], ['start hidden', 'general'], ['Capabilities Memory', 'memory'],
    ['Remote Access IM', 'adapters'], ['Tools Terminal', 'terminal'],
  ])('navigates from %s by keyboard without consuming IME Enter', (query, key) => {
    const select = vi.fn()
    render(<SettingsSearch onSelect={select} />)
    const input = screen.getByRole('combobox', { name: 'Search settings' })
    fireEvent.change(input, { target: { value: query } })
    expect(input).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(select).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(select).toHaveBeenCalledWith(key)
    expect(input).toHaveValue('')
    expect(input).toHaveFocus()
  })

  it('owns Escape only while searching and moves the accessible selection', () => {
    const parent = vi.fn()
    render(<div onKeyDown={parent}><SettingsSearch onSelect={vi.fn()} /></div>)
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'Preferences' } })
    const options = screen.getAllByRole('option')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input).toHaveAttribute('aria-activedescendant', options[1]!.id)
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    parent.mockClear()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(parent).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(parent).toHaveBeenCalledOnce()
  })
})
