import { expect, spyOn, test } from 'bun:test'
import React from 'react'
import { renderToScreen, scanPositions } from '../../ink/render-to-screen.js'
import * as ink from '../../ink.js'
import { WelcomeV2 } from './WelcomeV2.js'

test.each(['light', 'dark'] as const)('shows the product name, version and mark in %s terminals', theme => {
  const themeHook = spyOn(ink, 'useTheme').mockReturnValue([theme, () => {}])
  const original = Object.getOwnPropertyDescriptor(globalThis, 'MACRO')
  try {
    Object.defineProperty(globalThis, 'MACRO', { configurable: true, value: { VERSION: '1.2.3' } })
    const { screen } = renderToScreen(<WelcomeV2 />, 80)
    expect(scanPositions(screen, 'Welcome to EchoFlow AgentMates')).toHaveLength(1)
    expect(scanPositions(screen, 'v1.2.3')).toHaveLength(1)
    expect(scanPositions(screen, '◈')).toHaveLength(1)
  } finally {
    themeHook.mockRestore()
    if (original) Object.defineProperty(globalThis, 'MACRO', original)
    else Reflect.deleteProperty(globalThis, 'MACRO')
  }
})
