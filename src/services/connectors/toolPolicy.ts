import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { CONNECTOR_MARKETPLACE, LEGACY_CONNECTOR_MARKETPLACE } from './pluginIdentity.js'

export function managedConnectorId(server: string, pluginSource?: string) {
  if (!pluginSource || !server.startsWith('plugin:office-')) return
  const id = /^plugin:office-([a-z][a-z0-9-]*):service$/.exec(server)?.[1]
  if (!id || ![CONNECTOR_MARKETPLACE, LEGACY_CONNECTOR_MARKETPLACE].some(market => pluginSource === `office-${id}@${market}`)) return
  return id
}

// Session processes can retain tool closures across a failed reload. Consult
// the atomic connector record at discovery and execution, outside MCP caches.
export function connectorToolPolicy(server: string, pluginSource?: string) {
  const id = managedConnectorId(server, pluginSource)
  if (!id) return
  try {
    const raw = JSON.parse(readFileSync(join(getClaudeConfigHomeDir(), 'connectors', 'state.json'), 'utf8'))
    if (![undefined, 0, 1].includes(raw.schemaVersion) || !raw.connectors || Array.isArray(raw.connectors)) throw new Error()
    const record = raw.connectors[id]
    if (!record || (record.pluginId && record.pluginId !== pluginSource)) return
    const disabled = record.disabledTools ?? []
    if (!Array.isArray(disabled) || disabled.some((tool: unknown) => typeof tool !== 'string')) throw new Error()
    return { enabled: record.enabled !== false && record.installed !== false, disabled: new Set<string>(disabled) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw new Error('Cannot read connector tool settings')
  }
}
