import React from 'react'
import type { ExitState } from '../../hooks/useExitOnCtrlCDWithKeybindings.js'
import { Text } from '../../ink.js'
import { Byline } from './Byline.js'
import { KeyboardShortcutHint } from './KeyboardShortcutHint.js'

type Props = {
  exitState: ExitState
  enterAction?: string
  escapeAction: string
  italic?: boolean
}

export function DialogShortcutHints({
  exitState,
  enterAction,
  escapeAction,
  italic,
}: Props) {
  return (
    <Text dimColor italic={italic}>
      {exitState.pending ? (
        <>Press {exitState.keyName} again to exit</>
      ) : (
        <Byline>
          {enterAction && <KeyboardShortcutHint shortcut="Enter" action={enterAction} />}
          <KeyboardShortcutHint shortcut="Esc" action={escapeAction} />
        </Byline>
      )}
    </Text>
  )
}
