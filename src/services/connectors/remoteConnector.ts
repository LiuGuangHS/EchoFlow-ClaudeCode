import { connectToServer, fetchConnectorToolNames, clearServerCache, getServerCacheKey } from '../mcp/client.js'
import { getCwd, runWithCwdOverride } from '../../utils/cwd.js'
import { performMCPOAuthFlow, clearServerTokensFromLocalStorage, clearMcpClientConfig } from '../mcp/auth.js'
import type { McpHTTPServerConfig, McpSSEServerConfig, ScopedMcpServerConfig } from '../mcp/types.js'
import { savePluginOptions, loadPluginOptions, deletePluginOptions, type PluginOptionSchema, type PluginOptionValues } from '../../utils/plugins/pluginOptionsStorage.js'
import { resolvePluginMcpEnvironment } from '../../utils/plugins/mcpPluginIntegration.js'

import type { RemoteConnectorRecipe } from './types.js'
import { connectorPluginName } from './pluginIdentity.js'
export type { RemoteConnectorRecipe } from './types.js'

export type RemoteConnectorCheck = { authenticated: boolean, verification: 'remote', toolCount: number, tools?: string[] }
type RemoteConfig = McpHTTPServerConfig | McpSSEServerConfig
export type RemoteConnectorDependencies = {
  probe: (name: string, config: ScopedMcpServerConfig, signal: AbortSignal, onTools?: (tools: string[]) => void) => Promise<{ status: 'connected' | 'needs-auth' | 'failed' | 'disabled', toolCount: number }>
  oauth: (name: string, config: RemoteConfig, onUrl: (url: string) => void, signal: AbortSignal) => Promise<void>
  disconnect: (name: string, config: ScopedMcpServerConfig) => Promise<void>
  loadOptions: (pluginId: string) => PluginOptionValues
  saveOptions: (pluginId: string, values: PluginOptionValues, schema: PluginOptionSchema) => void
  deleteOptions: (pluginId: string) => void
  clearOAuth: (name: string, config: RemoteConfig) => void
}

function ownedName(recipe: RemoteConnectorRecipe): string {
  try { return connectorPluginName(recipe) }
  catch { throw new Error('Invalid managed remote connector identity') }
}

function validateRecipe(recipe: RemoteConnectorRecipe): void {
  ownedName(recipe)
  const endpoint = new URL(recipe.endpoint)
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash || recipe.endpoint.includes('${')) throw new Error('Remote connector requires an official HTTPS endpoint')
  if (!['http', 'sse'].includes(recipe.transport)) throw new Error('Unsupported remote connector transport')
  if (recipe.auth.type === 'api-key') {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(recipe.auth.name)) throw new Error('Invalid remote connector credential field')
    if (/[\r\n]/.test(recipe.auth.prefix ?? '')) throw new Error('Invalid remote connector credential prefix')
  }
}

const apiKeySchema: PluginOptionSchema = {
  apiKey: { type: 'string', title: 'API Key', description: 'Service API key for this connector', sensitive: true, required: true },
}

export function buildRemotePlugin(recipe: RemoteConnectorRecipe) {
  validateRecipe(recipe)
  const config: RemoteConfig = { type: recipe.transport, url: recipe.endpoint }
  if (recipe.auth.type === 'oauth' && recipe.auth.clientId) config.oauth = { clientId: recipe.auth.clientId }
  // An explicit OAuth configuration distinguishes the user's choice from
  // anonymous access to the same endpoint, including after plugin reload.
  if (recipe.auth.type === 'oauth' && recipe.id.startsWith('custom-')) config.oauth ??= {}
  if (recipe.auth.type === 'api-key') {
    const placeholder = '${user_config.apiKey}'
    if (recipe.auth.in === 'header') config.headers = { [recipe.auth.name]: `${recipe.auth.prefix ?? ''}${placeholder}` }
    else {
      // URLSearchParams would percent-encode the substitution marker itself.
      // Encode only the parameter name here. The saved value is URI encoded.
      const url = new URL(recipe.endpoint)
      url.searchParams.delete(recipe.auth.name)
      config.url = `${url.toString()}${url.search ? '&' : '?'}${encodeURIComponent(recipe.auth.name)}=${placeholder}`
    }
  }
  return {
    manifest: { name: ownedName(recipe), version: recipe.version, description: `Managed ${recipe.id} connector`, ...(recipe.auth.type === 'api-key' ? { userConfig: apiKeySchema } : {}) },
    mcpConfig: { mcpServers: { service: config } },
  }
}

async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let listener: (() => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    listener = () => reject(new Error('Remote connector operation cancelled or timed out'))
    signal.addEventListener('abort', listener, { once: true })
    if (signal.aborted) listener()
  })
  try { return await Promise.race([work, aborted]) }
  finally { if (listener) signal.removeEventListener('abort', listener) }
}

export const probeConnectorServer: RemoteConnectorDependencies['probe'] = (name, config, signal, onTools) =>
  runWithCwdOverride(getCwd(), async () => {
    signal.throwIfAborted()
    const key = getServerCacheKey(name, config)
    const previous = connectToServer.cache.get(key)
    const connecting = connectToServer(name, config)
    const attempt = connectToServer.cache.get(key)
    const discovery = connecting.then(async client => {
      signal.throwIfAborted()
      if (client.type !== 'connected') {
        const status = client.type === 'needs-auth' || client.type === 'disabled' ? client.type : 'failed'
        return { status, toolCount: 0 } as const
      }
      const tools = await fetchConnectorToolNames(client)
      signal.throwIfAborted()
      onTools?.(tools)
      return { status: 'connected' as const, toolCount: tools.length }
    })
    try {
      return await abortable(discovery, signal)
    } finally {
      // The cache includes cwd and the resolved configuration. Only retire
      // the attempt we started, even when abort fires in a different project.
      if (attempt && attempt !== previous && connectToServer.cache.get(key) === attempt) {
        await clearServerCache(name, config)
      }
    }
  })

const defaultDependencies: RemoteConnectorDependencies = {
  probe: probeConnectorServer,
  oauth: (name, config, onUrl, signal) => performMCPOAuthFlow(name, config, onUrl, signal, { skipBrowserOpen: true }),
  disconnect: clearServerCache,
  loadOptions: loadPluginOptions,
  saveOptions: savePluginOptions,
  deleteOptions: deletePluginOptions,
  clearOAuth(name, config) {
    clearServerTokensFromLocalStorage(name, config)
    clearMcpClientConfig(name, config)
  },
}

function encodeRemoteApiKey(recipe: RemoteConnectorRecipe, rawKey: string) {
  if (recipe.auth.type !== 'api-key') throw new Error('This connector does not use an API key')
  const key = rawKey.trim()
  if (!key || key.length > 8192 || /[\u0000-\u001f\u007f]/.test(key) || key.includes('${')) throw new Error('A valid connector API key is required')
  // Query values must be encoded before the existing plugin substitution path;
  // both the probe and normal plugin loader read this same sensitive slot.
  return recipe.auth.in === 'query' ? encodeURIComponent(key) : key
}

export function saveRemoteApiKey(
  recipe: RemoteConnectorRecipe, rawKey: string, dependencies: RemoteConnectorDependencies = defaultDependencies,
): void | (() => void) {
  validateRecipe(recipe)
  const apiKey = encodeRemoteApiKey(recipe, rawKey)
  const previous = dependencies.loadOptions(recipe.pluginId).apiKey
  dependencies.saveOptions(recipe.pluginId, { apiKey }, apiKeySchema)
  if (typeof previous !== 'string' || !previous || previous === apiKey) return
  // The previous value already has the transport's encoding. Restore only
  // this slot, and only while it still holds the key from this operation.
  return () => {
    if (dependencies === defaultDependencies) loadPluginOptions.cache.delete(recipe.pluginId)
    if (dependencies.loadOptions(recipe.pluginId).apiKey === apiKey) {
      dependencies.saveOptions(recipe.pluginId, { apiKey: previous }, apiKeySchema)
    }
  }
}

export function createRemoteConnectorBridge(recipe: RemoteConnectorRecipe, dependencies: RemoteConnectorDependencies = defaultDependencies) {
  const template = buildRemotePlugin(recipe).mcpConfig.mcpServers.service
  const serverName = `plugin:${ownedName(recipe)}:service`
  function isConfigured(): boolean {
    if (recipe.auth.type !== 'api-key') return true
    const options = dependencies.loadOptions(recipe.pluginId)
    return typeof options.apiKey === 'string' && Boolean(options.apiKey)
  }
  function config(candidate?: string): ScopedMcpServerConfig & RemoteConfig {
    if (candidate === undefined && !isConfigured()) throw new Error('Configure the connector API key first')
    const options = candidate === undefined
      ? dependencies.loadOptions(recipe.pluginId) : { apiKey: encodeRemoteApiKey(recipe, candidate) }
    const resolved = resolvePluginMcpEnvironment(template, { path: '', source: recipe.pluginId }, options) as RemoteConfig
    return { ...resolved, scope: 'dynamic', pluginSource: recipe.pluginId }
  }
  return {
    serverName,
    isConfigured,
    async check(signal: AbortSignal, candidate?: string): Promise<RemoteConnectorCheck> {
      const remote = config(candidate)
      let result: Awaited<ReturnType<RemoteConnectorDependencies['probe']>>
      let tools: string[] | undefined
      try {
        signal.throwIfAborted()
        // Explicit checks must not reuse a cached connection/tool list: this
        // revalidates the same owned server without invoking business tools.
        await dependencies.disconnect(serverName, remote)
        signal.throwIfAborted()
        result = await dependencies.probe(serverName, remote, AbortSignal.any([signal, AbortSignal.timeout(30_000)]), names => {
          tools = [...new Set(names)]
        })
        signal.throwIfAborted()
      }
      catch { throw new Error('Remote connector connection or tool discovery failed') }
      if (result.status === 'needs-auth') return { authenticated: false, verification: 'remote', toolCount: 0 }
      if (result.status !== 'connected' || result.toolCount < 1) throw new Error('Unable to connect to the remote connector')
      return { authenticated: true, verification: 'remote', toolCount: result.toolCount, ...(tools ? { tools } : {}) }
    },
    async authenticate(signal: AbortSignal, progress: (phase: string, authUrl?: string) => void): Promise<void> {
      if (recipe.auth.type !== 'oauth') { if (!isConfigured()) throw new Error('Configure the connector API key first'); return }
      progress('authorizing')
      const remote = config()
      try { await dependencies.oauth(serverName, remote, (candidate) => {
        const url = new URL(candidate)
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid remote connector authorization URL')
        progress('awaiting-authorization', url.toString())
      }, AbortSignal.any([signal, AbortSignal.timeout(300_000)])) }
      catch { throw new Error('Remote connector authorization did not complete') }
      await dependencies.disconnect(serverName, remote)
    },
    async deactivate(revokeOAuth = false): Promise<void> {
      if (!isConfigured()) return
      const remote = config()
      await dependencies.disconnect(serverName, remote)
      if (revokeOAuth && recipe.auth.type === 'oauth') dependencies.clearOAuth(serverName, remote)
    },
    async removeCredentials(): Promise<void> {
      // Identity was validated as an application-owned plugin. No user/global
      // MCP config is deleted and no remote service-wide revoke is performed.
      if (isConfigured()) {
        const remote = config()
        await dependencies.disconnect(serverName, remote)
        if (recipe.auth.type === 'oauth') dependencies.clearOAuth(serverName, remote)
      }
      dependencies.deleteOptions(recipe.pluginId)
    },
  }
}
