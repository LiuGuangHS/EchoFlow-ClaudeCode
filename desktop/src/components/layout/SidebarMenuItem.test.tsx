import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { SidebarMenuItem } from './SidebarMenuItem'

it('passes the submenu anchor on hover and click', () => {
  const anchors: HTMLButtonElement[] = []
  const open = (event: React.MouseEvent<HTMLButtonElement>) => anchors.push(event.currentTarget)
  render(<SidebarMenuItem icon={null} submenu onClick={open} onMouseEnter={open}>Sort</SidebarMenuItem>)
  const item = screen.getByRole('menuitem', { name: 'Sort' })
  expect(item).toHaveAttribute('aria-haspopup', 'menu')
  fireEvent.mouseEnter(item)
  fireEvent.click(item)
  expect(anchors).toEqual([item, item])
})

it('distinguishes a current preference from an unavailable command', () => {
  const select = vi.fn()
  render(
    <>
      <SidebarMenuItem icon={null} checked onClick={select}>By time</SidebarMenuItem>
      <SidebarMenuItem icon={null} disabled title="Busy">Archive</SidebarMenuItem>
    </>,
  )
  const current = screen.getByRole('menuitem', { name: 'By time' })
  expect(current).toHaveAttribute('aria-current', 'true')
  fireEvent.click(current)
  expect(select).toHaveBeenCalledOnce()
  const archive = screen.getByRole('menuitem', { name: 'Archive' })
  expect(archive).toBeDisabled()
  expect(archive).toHaveAttribute('title', 'Busy')
  expect(archive).not.toHaveAttribute('aria-current')
})
