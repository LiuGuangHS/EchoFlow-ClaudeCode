import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { copyTextToClipboard } from '@/lib/clipboard'
import { clearDisclosureMemory } from '@/lib/disclosureMemory'
import { useSettingsStore } from '@/stores/settingsStore'
import { CodeViewer } from '@/components/chat/CodeViewer'
import { DiffViewer } from '@/components/chat/DiffViewer'
import { ToolCallBlock } from '@/components/chat/ToolCallBlock'
import { ToolResultBlock } from '@/components/chat/ToolResultBlock'

vi.mock('@/lib/clipboard', () => ({ copyTextToClipboard: vi.fn(async () => true) }))

const initialLocale = useSettingsStore.getState().locale

afterEach(() => {
  cleanup()
  clearDisclosureMemory()
  vi.clearAllMocks()
  useSettingsStore.setState({ locale: initialLocale })
})

it('copies the full code from a collapsed preview and keeps its toggle local', async () => {
  useSettingsStore.setState({ locale: 'en' })
  const code = 'first\nsecond\nthird'
  render(<CodeViewer code={code} maxLines={1} />)
  const toggle = screen.getByRole('button', { expanded: false })
  expect(toggle).not.toHaveAttribute('data-chat-disclosure')
  fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  expect(copyTextToClipboard).toHaveBeenCalledWith(code)
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeEnabled()
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
})

it('keeps the diff path label and payload when copying fails and is retried', async () => {
  useSettingsStore.setState({ locale: 'en' })
  vi.mocked(copyTextToClipboard).mockResolvedValueOnce(false)
  render(<DiffViewer filePath="src/example.ts" oldString="before" newString="after" />)
  const copy = screen.getByRole('button', { name: 'Copy path' })
  await act(async () => { fireEvent.click(copy) })
  expect(copy).toHaveAccessibleName('Copy path')
  fireEvent.click(copy)
  expect(await screen.findByRole('button', { name: 'Copied' })).toBe(copy)
  expect(copyTextToClipboard).toHaveBeenLastCalledWith('--- src/example.ts\n+++ src/example.ts')
})

it('shares tool expansion across header, footer and virtual row remounts', () => {
  useSettingsStore.setState({ locale: 'en' })
  const result = <ToolResultBlock content={'x'.repeat(200) + 'tail'} isError disclosureKey="row" />
  const row = render(result)
  const more = screen.getByRole('button', { name: 'Show 4 more characters', expanded: false })
  expect(more).toHaveAttribute('data-chat-disclosure', 'true')
  fireEvent.click(more)
  expect(screen.getByText(/tail$/)).toBeVisible()
  row.unmount()
  render(result)
  const less = screen.getByRole('button', { name: 'Show less', expanded: true })
  fireEvent.click(screen.getByRole('button', { name: /Tool result/, expanded: true }))
  expect(screen.queryByText(/tail$/)).toBeNull()
  expect(less).toHaveAttribute('aria-expanded', 'false')
})

it('collapses a restored tool call on the first click', () => {
  const call = <ToolCallBlock toolName="Bash" input={{ command: 'echo example' }} disclosureKey="call" />
  const row = render(call)
  fireEvent.click(screen.getByRole('button', { expanded: false }))
  row.unmount()
  render(call)
  const header = screen.getByRole('button', { expanded: true })
  fireEvent.click(header)
  expect(header).toHaveAttribute('aria-expanded', 'false')
})
