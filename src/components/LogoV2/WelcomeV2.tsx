import React from 'react'
import { Box, Text, useTheme } from 'src/ink.js'
import { env } from '../../utils/env.js'
import { AgentMatesMark } from './AgentMatesMark.js'

const WELCOME_V2_WIDTH = 58
const WELCOME_MESSAGE = 'Welcome to EchoFlow AgentMates'

export function WelcomeV2(): React.ReactNode {
  const [theme] = useTheme()

  if (env.terminal === 'Apple_Terminal') {
    return <AppleTerminalWelcomeV2 theme={theme} />
  }

  return <WelcomeContent isLightTheme={isLightTheme(theme)} />
}

function WelcomeContent({ isLightTheme }: { isLightTheme: boolean }): React.ReactNode {
  return (
    <Box width={WELCOME_V2_WIDTH} flexDirection="column">
      <Text>
        <Text color="permission">{WELCOME_MESSAGE} </Text>
        <Text dimColor>v{MACRO.VERSION} </Text>
      </Text>
      <WelcomeArtwork isLightTheme={isLightTheme} />
    </Box>
  )
}

type AppleTerminalWelcomeV2Props = {
  theme: string
}

function AppleTerminalWelcomeV2({
  theme,
}: AppleTerminalWelcomeV2Props): React.ReactNode {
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
