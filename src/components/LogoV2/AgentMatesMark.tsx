import * as React from 'react'
import { Box, Text } from '../../ink.js'

export function AgentMatesMark(): React.ReactNode {
  return (
    <Box flexDirection="column" alignItems="center">
      <Text color="permission">  ╭────╮  </Text>
      <Text color="permission">╭─┤ ◈  ├─╮</Text>
      <Text color="permission">╰─┴────┴─╯</Text>
    </Box>
  )
}
