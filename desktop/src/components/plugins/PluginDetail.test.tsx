import '@testing-library/jest-dom'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { usePluginStore } from '@/stores/pluginStore'
import { PluginDetail } from './PluginDetail'

const initial = usePluginStore.getState()

afterEach(() => {
  cleanup()
  usePluginStore.setState(initial, true)
})

it('keeps capability metadata and enables all three navigation rows when the plugin becomes active', () => {
  const plugin = {
    id: 'sample@local',
    name: 'sample',
    marketplace: 'local',
    scope: 'user' as const,
    enabled: false,
    hasErrors: false,
    isBuiltin: false,
    errors: [],
    componentCounts: { skills: 1, agents: 1, mcpServers: 1, commands: 0, hooks: 0, lspServers: 0 },
    capabilities: { skills: ['sample:review'], agents: ['reviewer'], mcpServers: ['docs'], commands: [], hooks: [], lspServers: [] },
    skillEntries: [{ name: 'sample:review', displayName: 'Review code', description: 'Review changes', version: '1.2' }],
    agentEntries: [{ name: 'reviewer', displayName: 'Code reviewer', description: 'Inspect changes' }],
    mcpServerEntries: [{ name: 'docs', displayName: 'Documentation', transport: 'stdio', summary: 'docs-server' }],
    commandEntries: [],
    hookEntries: [],
  }
  usePluginStore.setState({ selectedPlugin: plugin })
  render(<PluginDetail />)
  const entries = [
    screen.getByRole('button', { name: /Review code.*v1.2.*sample:review.*Review changes/ }),
    screen.getByRole('button', { name: /Code reviewer.*Inspect changes/ }),
    screen.getByRole('button', { name: /Documentation.*stdio.*docs-server/ }),
  ]
  for (const entry of entries) expect(entry).toBeDisabled()
  act(() => usePluginStore.setState({ selectedPlugin: { ...plugin, enabled: true } }))
  for (const entry of entries) expect(entry).toBeEnabled()
})
