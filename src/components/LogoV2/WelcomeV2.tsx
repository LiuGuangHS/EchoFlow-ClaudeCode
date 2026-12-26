import React from 'react'
import { Box, Text, useTheme } from 'src/ink.js'
import { AgentMatesMark } from './AgentMatesMark.js'

const WELCOME_V2_WIDTH = 58
const WELCOME_MESSAGE = 'Welcome to EchoFlow AgentMates'

export function WelcomeV2(): React.ReactNode {
  const [theme] = useTheme()

  return (
    <Box width={WELCOME_V2_WIDTH} flexDirection="column">
      <Text>
        <Text color="permission">{WELCOME_MESSAGE} </Text>
        <Text dimColor>v{MACRO.VERSION} </Text>
      </Text>
      <WelcomeArtwork isLightTheme={isLightTheme(theme)} />
    </Box>
  )
}

function WelcomeArtwork({ isLightTheme }: { isLightTheme: boolean }): React.ReactNode {
  return (
    <Box
      width={WELCOME_V2_WIDTH}
      height={isLightTheme ? 10 : 11}
      justifyContent="center"
      alignItems="center"
    >
      <AgentMatesMark />
    </Box>
  )
}

function isLightTheme(theme: string): boolean {
  return ['light', 'light-daltonized', 'light-ansi'].includes(theme)
}
