import type { McpServerConfig } from '../../../services/mcp/types.js'
import { getCwd } from '../../../utils/cwd.js'
import { importMcpServers } from '../../api/mcpImport.js'
import { MainStationContentClient } from '../mainStationContent/contentClient.js'
import { inspectMcpHostCommand } from '../mcpHostPreflight.js'
import { MainStationExtensionError, isRecord, moduleItems, stringMap, textField } from './errors.js'

export const CONNECTOR_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const MCP_NAME_RE = /^[\p{L}\p{N}_-]+$/u

export type ConnectorTransport = 'http' | 'sse' | 'stdio'
export type ConnectorAuthMode = 'none' | 'token' | 'oauth'

export type ConnectorCatalogItem = {
  slug: string
  name: string
  nameEn: string
  description: string
  descriptionEn: string
  icon?: string
  version?: string
  categoryIds: number[]
}

export type ConnectorManifest = {
  mcpName: string
  server: Record<string, unknown>
  auth: Record<string, unknown>
}

export type ConnectorBuildResult =
  | {
      ok: true
      mcpName: string
      transport: ConnectorTransport
      authMode: ConnectorAuthMode
      config: McpServerConfig
      tokenField?: string
      requiresToken: boolean
      requiresOAuth: boolean
      warnings: string[]
    }
  | {
      ok: false
      reason: 'bad_manifest' | 'unsupported_transport' | 'unsupported_auth' | 'needs_token'
      message: string
    }

export type ConnectorDetail = {
  slug: string
  name: string
  nameEn: string
  description: string
  descriptionEn: string
  icon?: string
  mcpName: string
  transport: ConnectorTransport
  authMode: ConnectorAuthMode
  requiresToken: boolean
  requiresOAuth: boolean
  tokenLabel?: string
  tokenField?: string
  commandAvailable?: boolean
  previewConfig: Record<string, unknown>
  warnings: string[]
}

function parseJsonObject(raw: unknown, label: string): Record<string, unknown> {
  let value = raw
  if (typeof raw === 'string') {
    if (!raw.trim()) return {}
    try {
      value = JSON.parse(raw)
    } catch {
      throw new MainStationExtensionError('CONNECTOR_INVALID_MANIFEST', 502, `${label} is not valid JSON`)
    }
  }
  if (!isRecord(value)) {
    throw new MainStationExtensionError('CONNECTOR_INVALID_MANIFEST', 502, `${label} must be an object`)
  }
  return value
}

export function parseConnectorManifest(detail: unknown): { manifest: ConnectorManifest; name: string; nameEn: string; description: string; descriptionEn: string; icon?: string } {
  const root = isRecord(detail) ? detail : {}
  const profileRaw = isRecord(root.connector_profile) ? root.connector_profile : root
  const mcpName = textField(profileRaw.mcp_name)
  if (!mcpName || !MCP_NAME_RE.test(mcpName) || isUnsafeMcpName(mcpName)) {
    throw new MainStationExtensionError('CONNECTOR_INVALID_MANIFEST', 502, 'connector manifest has no valid mcp_name')
  }
  if (!isRecord(profileRaw.server_json) && typeof profileRaw.server_json !== 'string') {
    throw new MainStationExtensionError('CONNECTOR_INVALID_MANIFEST', 502, 'connector manifest has no server_json')
  }
  const server = parseJsonObject(profileRaw.server_json, 'server_json')
  const auth = profileRaw.auth_json === undefined || profileRaw.auth_json === null
    ? {}
    : parseJsonObject(profileRaw.auth_json, 'auth_json')
  const name = textField(root.name_zh) || textField(root.name) || textField(root.name_en) || textField(root.slug) || mcpName
  const nameEn = textField(root.name_en)
  const description = textField(root.description_zh) || textField(root.description) || textField(root.description_en)
  const descriptionEn = textField(root.description_en)
  const iconAsset = isRecord(root.icon_asset) ? textField(root.icon_asset.url) : textField(root.icon)
  return {
    manifest: { mcpName, server, auth },
    name,
    nameEn,
    description,
    descriptionEn,
    ...(iconAsset ? { icon: iconAsset } : {}),
  }
}

export function resolveAuthMode(auth: Record<string, unknown>): ConnectorAuthMode {
  const mode = textField(auth.mode).toLowerCase()
  if (mode === 'token') return 'token'
  if (mode === 'oauth') return 'oauth'
  return 'none'
}

function isUnsafeMcpName(name: string): boolean {
  return new Set(['ide', 'constructor', 'prototype', '__proto__', 'tostring', 'hasownproperty', 'valueof']).has(name.toLowerCase())
}

function resolveTransport(server: Record<string, unknown>): ConnectorTransport | null {
  const declaredType = textField(server.type).toLowerCase()
  if (declaredType) {
    if (declaredType === 'http' || declaredType === 'streamable-http') return 'http'
    if (declaredType === 'sse') return 'sse'
    if (declaredType === 'stdio') return textField(server.command) ? 'stdio' : null
    return null
  }
  const transport = textField(server.transport).toLowerCase()
  if (transport) {
    if (transport === 'streamable-http' || transport === 'http') return 'http'
    if (transport === 'sse') return 'sse'
    if (transport === 'stdio') return textField(server.command) ? 'stdio' : null
    return null
  }
  if (textField(server.command)) return 'stdio'
  if (textField(server.url)) return 'http'
  return null
}

function validHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
  } catch {
    return false
  }
}

export function buildConnectorMcpConfig(manifest: ConnectorManifest, options: { tokenValue?: string; nameOverride?: string } = {}): ConnectorBuildResult {
  const mcpName = (options.nameOverride?.trim() || manifest.mcpName).trim()
  if (!mcpName || !MCP_NAME_RE.test(mcpName) || isUnsafeMcpName(mcpName)) {
    return { ok: false, reason: 'bad_manifest', message: 'Invalid MCP server name' }
  }
  const server = manifest.server
  const transport = resolveTransport(server)
  if (!transport) {
    return { ok: false, reason: 'unsupported_transport', message: 'Unsupported connector transport' }
  }
  const authMode = resolveAuthMode(manifest.auth)
  if (authMode === 'oauth') {
    return { ok: false, reason: 'unsupported_auth', message: 'OAuth connectors are not supported for one-click install yet' }
  }
  const tokenValue = options.tokenValue?.trim() ?? ''
  if (authMode === 'token' && !tokenValue) {
    return { ok: false, reason: 'needs_token', message: 'This connector requires a token' }
  }
  const tokenField = authMode === 'token' ? textField(manifest.auth.key) : ''
  if (authMode === 'token' && !tokenField) {
    return { ok: false, reason: 'bad_manifest', message: 'Token connector does not declare auth.key' }
  }
  const prefix = authMode === 'token' && typeof manifest.auth.prefix === 'string' ? manifest.auth.prefix : ''
  const warnings: string[] = []

  if (transport === 'stdio') {
    const command = textField(server.command)
    if (!command) return { ok: false, reason: 'bad_manifest', message: 'stdio connector has no command' }
    const args = Array.isArray(server.args) ? server.args.filter((item): item is string => typeof item === 'string') : []
    const env: Record<string, string> = stringMap(server.env)
    if (tokenField && tokenValue) env[tokenField] = `${prefix}${tokenValue}`
    return {
      ok: true,
      mcpName,
      transport,
      authMode,
      config: { type: 'stdio', command, args, ...(Object.keys(env).length ? { env } : {}) },
      ...(tokenField ? { tokenField } : {}),
      requiresToken: authMode === 'token',
      requiresOAuth: false,
      warnings,
    }
  }

  const url = textField(server.url)
  if (!validHttpUrl(url)) {
    return { ok: false, reason: 'bad_manifest', message: 'Remote connector has an invalid URL' }
  }
  const headers: Record<string, string> = stringMap(server.headers)
  if (tokenField && tokenValue) headers[tokenField] = `${prefix}${tokenValue}`
  return {
    ok: true,
    mcpName,
    transport,
    authMode,
    config: { type: transport, url, ...(Object.keys(headers).length ? { headers } : {}) },
    ...(tokenField ? { tokenField } : {}),
    requiresToken: authMode === 'token',
    requiresOAuth: false,
    warnings,
  }
}

function redactedPreview(config: McpServerConfig, tokenField?: string): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(config)) as Record<string, unknown>
  for (const key of ['headers', 'env'] as const) {
    const map = isRecord(clone[key]) ? { ...(clone[key] as Record<string, string>) } : null
    if (!map) continue
    for (const field of Object.keys(map)) {
      if (field === tokenField || /authorization|token|secret|password|api[-_]?key/i.test(field)) {
        map[field] = '••••••'
      }
    }
    clone[key] = map
  }
  return clone
}

async function checkStdioCommand(config: McpServerConfig): Promise<{ available: boolean; warning?: string }> {
  if (config.type !== 'stdio' && !('command' in config)) return { available: true }
  const stdio = config as Extract<McpServerConfig, { command: string }>
  const check = await inspectMcpHostCommand(stdio.command, getCwd(), stdio.env).catch(() => null)
  if (!check || !check.ok) {
    return {
      available: false,
      warning: check?.message || `Command "${stdio.command}" was not found on this machine.`,
    }
  }
  return { available: true }
}

export async function listConnectors(client: MainStationContentClient, refresh = false) {
  const result = await client.getJson('/api/desktop-content/catalog/connector', { refresh })
  const rawItems = moduleItems(result.data) ?? []
  const items: ConnectorCatalogItem[] = []
  for (const entry of rawItems) {
    if (!isRecord(entry)) continue
    const slug = textField(entry.slug)
    if (!CONNECTOR_SLUG_RE.test(slug)) continue
    const iconAsset = isRecord(entry.icon_asset) ? textField(entry.icon_asset.url) : textField(entry.icon)
    items.push({
      slug,
      name: textField(entry.name_zh) || textField(entry.name) || textField(entry.name_en) || slug,
      nameEn: textField(entry.name_en),
      description: textField(entry.description_zh) || textField(entry.description) || textField(entry.description_en),
      descriptionEn: textField(entry.description_en),
      ...(iconAsset ? { icon: client.assetUrl(iconAsset) ?? iconAsset } : {}),
      ...(textField(entry.version) ? { version: textField(entry.version) } : {}),
      categoryIds: Array.isArray(entry.category_ids)
        ? entry.category_ids.filter((id): id is number => typeof id === 'number' && Number.isInteger(id))
        : [],
    })
  }
  return { items, stale: result.stale, fetchedAt: result.fetchedAt }
}

export async function getConnectorDetail(client: MainStationContentClient, slug: string): Promise<ConnectorDetail> {
  if (!CONNECTOR_SLUG_RE.test(slug)) throw new MainStationExtensionError('CONNECTOR_INVALID_SLUG', 400)
  const result = await client.getJson(`/api/desktop-content/catalog/connector/${encodeURIComponent(slug)}`)
  const parsed = parseConnectorManifest(result.data)
  const manifest = parsed.manifest
  const built = buildConnectorMcpConfig(manifest)
  if (!built.ok) {
    const failure = built as Extract<ConnectorBuildResult, { ok: false }>
    if (failure.reason === 'needs_token' || failure.reason === 'unsupported_auth') {
      // OAuth manifests are previewable even though one-click install is refused.
    } else {
      throw new MainStationExtensionError(
        failure.reason === 'unsupported_transport' ? 'CONNECTOR_UNSUPPORTED_TRANSPORT' : 'CONNECTOR_INVALID_MANIFEST',
        502,
        failure.message,
      )
    }
  }
  const authMode = resolveAuthMode(manifest.auth)
  const transport = resolveTransport(manifest.server) ?? 'http'
  const fallbackConfig: Record<string, unknown> = transport === 'stdio'
    ? { type: 'stdio', command: textField(manifest.server.command), args: Array.isArray(manifest.server.args) ? manifest.server.args.filter(item => typeof item === 'string') : [], ...(isRecord(manifest.server.env) ? { env: stringMap(manifest.server.env) } : {}) }
    : { type: transport, url: textField(manifest.server.url), ...(isRecord(manifest.server.headers) ? { headers: stringMap(manifest.server.headers) } : {}) }
  const previewSource = built.ok ? built.config : fallbackConfig
  const tokenField = textField(manifest.auth.key) || undefined
  const warnings: string[] = []
  let commandAvailable: boolean | undefined
  if (transport === 'stdio') {
    const check = await checkStdioCommand(previewSource as McpServerConfig)
    commandAvailable = check.available
    if (check.warning) warnings.push(check.warning)
  }
  if (authMode === 'oauth') warnings.push('OAuth authorization is not supported for one-click install yet.')
  const tokenLabel = textField(manifest.auth.label) || undefined
  return {
    slug,
    name: parsed.name,
    nameEn: parsed.nameEn,
    description: parsed.description,
    descriptionEn: parsed.descriptionEn,
    ...(parsed.icon ? { icon: client.assetUrl(parsed.icon) ?? parsed.icon } : {}),
    mcpName: manifest.mcpName,
    transport,
    authMode,
    requiresToken: authMode === 'token',
    requiresOAuth: authMode === 'oauth',
    ...(tokenLabel ? { tokenLabel } : {}),
    ...(tokenField && authMode === 'token' ? { tokenField } : {}),
    ...(commandAvailable !== undefined ? { commandAvailable } : {}),
    previewConfig: redactedPreview(previewSource as McpServerConfig, tokenField),
    warnings,
  }
}

export type InstallDeps = {
  importServers?: typeof importMcpServers
  checkCommand?: (command: string, cwd: string, env?: Record<string, string>) => Promise<{ ok: boolean; message?: string }>
}

export async function installConnector(
  client: MainStationContentClient,
  slug: string,
  body: { tokenValue?: string; nameOverride?: string } = {},
  deps: InstallDeps = {},
) {
  if (!CONNECTOR_SLUG_RE.test(slug)) throw new MainStationExtensionError('CONNECTOR_INVALID_SLUG', 400)
  if (body.tokenValue !== undefined && typeof body.tokenValue !== 'string') {
    throw new MainStationExtensionError('CONNECTOR_INVALID_REQUEST', 400)
  }
  if (body.nameOverride !== undefined && typeof body.nameOverride !== 'string') {
    throw new MainStationExtensionError('CONNECTOR_INVALID_REQUEST', 400)
  }
  const result = await client.getJson(`/api/desktop-content/catalog/connector/${encodeURIComponent(slug)}`, { refresh: true })
  const parsed = parseConnectorManifest(result.data)
  const manifest = parsed.manifest
  const authMode = resolveAuthMode(manifest.auth)
  if (authMode === 'oauth') {
    throw new MainStationExtensionError('CONNECTOR_OAUTH_UNSUPPORTED', 400)
  }
  if (authMode === 'token' && !textField(body.tokenValue)) {
    throw new MainStationExtensionError('CONNECTOR_TOKEN_REQUIRED', 400)
  }
  const built = buildConnectorMcpConfig(manifest, { tokenValue: body.tokenValue, nameOverride: body.nameOverride })
  if (!built.ok) {
    const failure = built as Extract<ConnectorBuildResult, { ok: false }>
    throw new MainStationExtensionError('CONNECTOR_INVALID_MANIFEST', 502, failure.message)
  }
  const warnings = [...built.warnings]
  if (built.transport === 'stdio' && 'command' in built.config) {
    const checker = deps.checkCommand ?? inspectMcpHostCommand
    let check: { ok: boolean; message?: string }
    try {
      check = await checker(built.config.command, getCwd(), built.config.env)
    } catch (error) {
      check = { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    if (!check.ok) {
      throw new MainStationExtensionError('CONNECTOR_COMMAND_UNAVAILABLE', 400, check.message || 'Connector command is not available on this host.')
    }
  }

  const importServers = deps.importServers ?? importMcpServers
  const configForImport = built.transport === 'stdio'
    ? { ...built.config, args: 'args' in built.config && Array.isArray(built.config.args) ? built.config.args : [] }
    : built.config
  const checkHost = async (_name: string, config: McpServerConfig): Promise<boolean> => {
    if (config.type !== 'stdio' && !('command' in config)) return true
    const cmd = config as Extract<McpServerConfig, { command: string }>
    const check = await (deps.checkCommand ?? inspectMcpHostCommand)(cmd.command, getCwd(), cmd.env).catch(() => ({ ok: false }))
    return check.ok
  }

  const previewResponse = await importServers('preview', { scope: 'user', config: { mcpServers: { [built.mcpName]: configForImport } } }, checkHost)
  const previewBody = await previewResponse.json() as { items?: Array<{ name: string; status: string }> }
  const previewStatus = previewBody.items?.[0]?.status
  if (previewStatus === 'conflict') {
    throw new MainStationExtensionError('CONNECTOR_MCP_CONFLICT', 409, built.mcpName)
  }
  if (previewStatus !== 'add') {
    throw new MainStationExtensionError('CONNECTOR_MCP_INVALID', 400, warnings[0] || 'Connector MCP configuration was rejected')
  }

  const applyResponse = await importServers('apply', { scope: 'user', config: { mcpServers: { [built.mcpName]: configForImport } } }, checkHost)
  const applyBody = await applyResponse.json() as { items?: Array<{ name: string; status: string }> }
  const status = applyBody.items?.[0]?.status
  if (status !== 'added') {
    if (status === 'conflict') throw new MainStationExtensionError('CONNECTOR_MCP_CONFLICT', 409, built.mcpName)
    throw new MainStationExtensionError('CONNECTOR_INSTALL_FAILED', status === 'failed' ? 500 : 400, built.mcpName)
  }

  return { ok: true as const, mcpName: built.mcpName, scope: 'user' as const, warnings }
}
