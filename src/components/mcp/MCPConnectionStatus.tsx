import figures from 'figures'
import React from 'react'
import { Box, Text } from '../../ink.js'
import type { MCPServerConnection } from '../../services/mcp/types.js'
import { StatusIcon } from '../design-system/StatusIcon.js'

type Props = {
  status: MCPServerConnection['type']
  remote?: boolean
}

function ConnectionLabel({ status, remote }: Props) {
  switch (status) {
    case 'connected':
      return <Text><StatusIcon status="success" /> connected</Text>
    case 'disabled':
      return <Text><Text color="inactive">{figures.radioOff}</Text> disabled</Text>
    case 'pending':
      return (
        <>
          <Text dimColor>{figures.radioOff}</Text>
          <Text> connecting…</Text>
        </>
      )
    case 'needs-auth':
      if (remote) {
        return (
          <Text>
            <Text color="warning">{figures.triangleUpOutline}</Text> needs authentication
          </Text>
        )
      }
  }
  return <Text><StatusIcon status="error" /> failed</Text>
}

export function MCPConnectionStatus(props: Props) {
  return (
    <Box>
      <Text bold>Status: </Text>
      <ConnectionLabel {...props} />
    </Box>
  )
}
