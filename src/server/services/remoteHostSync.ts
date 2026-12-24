import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { projectRemoteSettings, validateRemoteSettingsPatch } from '../remoteBrowserPolicy.js'
import { CreateProviderSchema, type SavedProvider } from '../types/provider.js'
import { getMarketSkillsDir, parseMarketMeta, readMarketMeta } from './market/marketService.js'
import { inspectMcpHostCommand } from './mcpHostPreflight.js'
import type { RemoteSyncEntry, RemoteSyncStatus } from './remoteHostProtocol.js'

const entry = z.strictObject({
  kind: z.enum(['provider', 'settings', 'skill', 'mcp']),
  name: z.string().trim().min(1).max(160), data: z.unknown(),
})
const portableName = /^[a-z0-9_-][\w.-]{0,99}$/i

function portableEndpoint(value: unknown) {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search &&
      !/^(?:localhost$|0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[)/.test(host) &&
      !host.endsWith('.localhost') && !host.endsWith('.local')
  } catch { return false }
}

/** Only explicit API-key records transfer. Account references, probes, headers and proxy credentials stay on the source. */
export function portableProvider(saved: SavedProvider) {
  if (saved.credentialSource || !saved.apiKey?.trim() || !portableEndpoint(saved.baseUrl) ||
      (saved.runtimeKind && saved.runtimeKind !== 'anthropic_compatible') ||
      /^(?:official|magpie|ollama|lmstudio|echoflow|.*[-_]oauth)/i.test(saved.presetId)) return
  const { presetId, name, apiKey, baseUrl, models, apiFormat, authStrategy, model1mSupport, modelContextWindows,
    modelMaxOutputTokens, autoCompactWindow, toolSearchEnabled, disableExperimentalBetas, supportsNestedToolResultMedia } = saved
  const result = CreateProviderSchema.safeParse({
    presetId, name, apiKey, baseUrl, models, apiFormat, authStrategy, model1mSupport, modelContextWindows,
    modelMaxOutputTokens, autoCompactWindow, toolSearchEnabled, disableExperimentalBetas, supportsNestedToolResultMedia,
  })
  if (result.success) return result.data
}

function portableMcp(raw: unknown) {
  if (!raw || typeof raw !== 'object') return false
  const value = raw as Record<string, unknown>
  if (value.type === 'http' || value.type === 'sse') {
    return Object.keys(value).every(key => key === 'type' || key === 'url') && portableEndpoint(value.url)
  }
  if ((value.type !== undefined && value.type !== 'stdio') ||
      !Object.keys(value).every(key => key === 'type' || key === 'command' || key === 'args') ||
      typeof value.command !== 'string' || !portableName.test(value.command)) return false
  if (value.args === undefined) return true
  if (!Array.isArray(value.args)) return false
  // Free-form command lines can contain credentials, environment assignments or local paths.
  const args = value.args.filter(arg => arg !== '--stdio')
  if (!args.length) return true
  if (!['npx', 'bunx', 'uvx'].includes(value.command)) return false
  if (args[0] === '-y' || args[0] === '--yes') args.shift()
  return args.length === 1 && typeof args[0] === 'string' &&
    /^(?:@[\w-]+\/)?[\w][\w.-]*(?:@[\w.-]+)?$/.test(args[0])
}

export async function exportRemoteSync() {
  const { SettingsService } = await import('./settingsService.js')
  const { ProviderService } = await import('./providerService.js')
  const { enableConfigs, getGlobalConfig } = await import('../../utils/config.js')
  const items: RemoteSyncEntry[] = []
  const settings = projectRemoteSettings(await new SettingsService().getUserSettings())
  const data = Object.fromEntries(Object.entries(settings).filter(([key, value]) => validateRemoteSettingsPatch({ [key]: value })))
  if (Object.keys(data).length) items.push({ kind: 'settings', name: 'preferences', data })
  const saved = await new ProviderService().listProviders()
  for (const provider of saved.providers) {
    const data = portableProvider(provider)
    if (data) items.push({ kind: 'provider', name: data.name, data })
  }
  enableConfigs()
  for (const [name, config] of Object.entries(getGlobalConfig().mcpServers ?? {})) {
    if (portableName.test(name)) items.push({ kind: 'mcp', name, data: portableMcp(config) ? config : null })
  }
  const root = getMarketSkillsDir()
  const directories = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const dir of directories) {
    if (!dir.isDirectory() || !portableName.test(dir.name)) continue
    let data: unknown = null
    const skill = join(root, dir.name)
    try {
      const files = await readdir(skill)
      if (files.length === 1 && files[0] === 'SKILL.md') {
        const file = join(skill, 'SKILL.md')
        const stat = await lstat(file)
        if (stat.isFile() && stat.size <= 512 * 1024) data = await readFile(file, 'utf8')
      } else if ((await lstat(join(skill, '.market-meta.json'))).isFile()) {
        data = await readMarketMeta(dir.name)
      }
    } catch { /* A script bundle or an unreadable entry is shown as manual setup. */ }
    items.push({ kind: 'skill', name: dir.name, data })
  }
  return items
}

async function syncSkill(name: string, data: unknown, apply: boolean, signal: AbortSignal): Promise<RemoteSyncStatus> {
  if (!portableName.test(name)) return 'unsupported'
  const root = getMarketSkillsDir()
  const target = join(root, name)
  const meta = parseMarketMeta(data)
  if (!(meta && meta.slug === name) && !(typeof data === 'string' && data.trim() && Buffer.byteLength(data) <= 512 * 1024)) return 'unsupported'
  try {
    await lstat(target)
    return 'conflict'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (!apply) return 'ready'
  if (meta) {
    const { installMarketSkill } = await import('./market/installService.js')
    signal.throwIfAborted()
    await installMarketSkill(meta.source, meta.slug)
  } else {
    const { clearSkillCaches } = await import('../../skills/loadSkillsDir.js')
    await mkdir(root, { recursive: true, mode: 0o700 })
    signal.throwIfAborted()
    try {
      await mkdir(target, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'conflict'
      throw error
    }
    const temporary = join(target, '.' + randomUUID())
    let published = false
    try {
      await writeFile(temporary, data as string, { flag: 'wx', mode: 0o600, signal })
      signal.throwIfAborted()
      await link(temporary, join(target, 'SKILL.md'))
      published = true
      clearSkillCaches()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'conflict'
      throw error
    } finally {
      await unlink(temporary).catch(() => {})
      // An external writer can populate the new directory before publication.
      if (!published) await rmdir(target).catch(() => {})
    }
  }
  return 'added'
}

async function syncOne(
  apply: boolean, item: RemoteSyncEntry, signal: AbortSignal, extensions?: AbortSignal,
): Promise<RemoteSyncStatus> {
  const { kind, data, name } = item
  if (kind === 'settings') {
    if (!data || typeof data !== 'object' || Array.isArray(data) || !validateRemoteSettingsPatch(data as Record<string, unknown>)) return 'unsupported'
    if (!apply) return 'ready'
    const { handleSettingsApi } = await import('../api/settings.js')
    const url = new URL('http://localhost/api/settings/user')
    signal.throwIfAborted()
    const response = await handleSettingsApi(new Request(url, {
      method: 'PUT', body: JSON.stringify(data), signal,
    }), url, ['api', 'settings', 'user'])
    return response.ok ? 'added' : 'failed'
  }
  if (kind === 'provider') {
    const input = CreateProviderSchema.safeParse(data)
    if (!input.success || input.data.name !== name) return 'unsupported'
    const provider = portableProvider({ ...input.data, id: '' })
    if (!provider) return 'unsupported'
    const { ProviderService } = await import('./providerService.js')
    const service = new ProviderService()
    const { providers } = await service.listProviders()
    if (providers.some(it => it.name.trim() === name)) return 'conflict'
    if (!apply) return 'ready'
    signal.throwIfAborted()
    await service.addProvider(provider)
    return 'added'
  }
  if (!extensions || extensions.aborted) return 'unsupported'
  const allowed = AbortSignal.any([signal, extensions])
  if (kind === 'skill') return syncSkill(name, data, apply, allowed)
  if (!portableName.test(name) || !portableMcp(data)) return 'unsupported'
  const { importMcpServers } = await import('../api/mcpImport.js')
  const { enableConfigs } = await import('../../utils/config.js')
  enableConfigs()
  allowed.throwIfAborted()
  const result = await importMcpServers(apply ? 'apply' : 'preview', {
    scope: 'user', config: { mcpServers: { [name]: data } },
  }, async (_, config, cwd) => {
    const ready = 'command' in config && (await inspectMcpHostCommand(config.command, cwd)).ok
    return ready && !allowed.aborted
  })
  const { items } = await result.json() as { items: { status: string }[] }
  switch (items[0]?.status) {
    case 'add': return 'ready'
    case 'added': return 'added'
    case 'conflict': return 'conflict'
    case 'invalid': return 'unsupported'
    default: return 'failed'
  }
}

// Each explicit apply is checked against the latest destination even after another import.
let pending = Promise.resolve()
export async function applyRemoteSync(apply: boolean, input: unknown, signal: AbortSignal, extensions?: AbortSignal) {
  const item = entry.parse(input)
  const run = async () => {
    signal.throwIfAborted()
    const status = await syncOne(apply, item, signal, extensions).catch(() => 'failed' as const)
    return { status }
  }
  if (!apply) return run()
  const result = pending.then(run)
  pending = result.then(() => {}, () => {})
  return result
}
