import { expect, test } from 'bun:test'
import figures from 'figures'
import React from 'react'
import { Box, color, Text } from '../../ink.js'
import { TerminalSizeContext } from '../../ink/components/TerminalSizeContext.js'
import { renderToScreen } from '../../ink/render-to-screen.js'
import { cellAtIndex } from '../../ink/screen.js'
import { MCPConnectionStatus } from '../mcp/MCPConnectionStatus.js'
import { SwarmBannerDivider } from '../PromptInput/SwarmBannerDivider.js'
import { DialogShortcutHints } from './DialogShortcutHints.js'

function cells(node: React.ReactElement, columns = 40) {
  const { screen } = renderToScreen(
    <TerminalSizeContext.Provider value={{ columns, rows: 24 }}>
      {node}
    </TerminalSizeContext.Provider>,
    columns,
  )
  return Array.from({ length: screen.width * screen.height }, (_, index) =>
    cellAtIndex(screen, index),
  )
}

test('dialog hints preserve line wrapping, dim text and optional actions', () => {
  const idle = { pending: false, keyName: null }
  for (const width of [18, 40]) {
    expect(cells(
      <DialogShortcutHints exitState={idle} enterAction="confirm" escapeAction="skip" />,
      width,
    )).toEqual(cells(<Text dimColor>Enter to confirm · Esc to skip</Text>, width))
  }
  expect(cells(
    <DialogShortcutHints exitState={idle} escapeAction="cancel" italic />,
  )).toEqual(cells(<Text dimColor italic>Esc to cancel</Text>))
})

test('second-press exit prompt replaces both shortcuts', () => {
  for (const keyName of ['Ctrl-C', 'Ctrl-D'] as const) {
    expect(cells(
      <DialogShortcutHints
        exitState={{ pending: true, keyName }}
        enterAction="submit"
        escapeAction="cancel"
      />,
    )).toEqual(cells(<Text dimColor>Press {keyName} again to exit</Text>))
  }
})

test('MCP status colors apply only to the icon and auth is transport-specific', () => {
  for (const [status, remote, glyph, tone, label] of [
    ['connected', false, figures.tick, 'success', 'connected'],
    ['failed', true, figures.cross, 'error', 'failed'],
    ['disabled', true, figures.radioOff, 'inactive', 'disabled'],
    ['pending', false, figures.radioOff, 'inactive', 'connecting…'],
    ['needs-auth', true, figures.triangleUpOutline, 'warning', 'needs authentication'],
    ['needs-auth', false, figures.cross, 'error', 'failed'],
  ] as const) {
    const expected = (
      <Box>
        <Text bold>Status: </Text>
        {status === 'pending' ? (
          <>
            <Text dimColor>{glyph}</Text>
            <Text> connecting…</Text>
          </>
        ) : (
          <Text>{color(tone, 'dark')(glyph)} {label}</Text>
        )}
      </Box>
    )
    for (const width of [16, 40]) {
      const actual = <MCPConnectionStatus status={status} remote={remote} />
      expect(cells(actual, width)).toEqual(cells(expected, width))
    }
  }
})

test('swarm banner reserves terminal cells for wide labels and trailing rules', () => {
  expect(cells(<SwarmBannerDivider bgColor="suggestion" text="" />, 6)).toEqual(
    cells(<Text color="suggestion">──────</Text>, 6),
  )
  for (const [width, prefix] of [[12, '────'], [8, ''], [6, '']] as const) {
    expect(cells(<SwarmBannerDivider bgColor="suggestion" text="队友" />, width)).toEqual(
      cells(
        <Text color="suggestion">
          {prefix}<Text backgroundColor="suggestion" color="inverseText"> 队友 </Text>──
        </Text>,
        width,
      ),
    )
  }
})
