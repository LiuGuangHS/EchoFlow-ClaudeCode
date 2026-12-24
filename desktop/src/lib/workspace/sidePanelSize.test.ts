import { expect, it } from 'vitest'
import { measureWorkspaceSidePanel, constrainWorkspaceSideWidth, workspaceSideBounds } from './sidePanelSize'

it('uses layout pixels under zoom and leaves a chat column on narrow screens', () => {
  const row = document.createElement('div')
  const panel = row.appendChild(document.createElement('aside'))
  Object.defineProperty(row, 'offsetWidth', { value: 2400 })
  Object.defineProperty(panel, 'offsetWidth', { value: 800 })
  panel.getBoundingClientRect = () => ({ width: 1000 } as DOMRect)
  expect(measureWorkspaceSidePanel(panel, 860)).toEqual({ width: 800, scale: 1.25, bounds: { min: 420, max: 1680 } })
  expect(constrainWorkspaceSideWidth(860, workspaceSideBounds(840))).toBe(439)
  expect(workspaceSideBounds(0)).toBeNull()
})
