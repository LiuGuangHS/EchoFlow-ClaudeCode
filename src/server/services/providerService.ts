/**
 * Provider Service — preset-based provider configuration
 *
 * Storage: <EchoFlow config root>/echoflow-code/providers.json (lightweight index)
 * Active provider env vars written to <EchoFlow config root>/echoflow-code/settings.json
 * (isolated from the original Claude Code's ~/.claude/settings.json)
 */

import * as fs from 'fs/promises'
import * as path from 'path'
import { getEchoFlowConfigDir, getEchoFlowInternalDir } from './echoFlowConfigRoot.js'
import { ApiError } from '../middleware/errorHandler.js'
import { buildOpenaiEndpoint } from '../proxy/openaiEndpoint.js'
import { normalizeAnthropicBaseUrl } from '../../services/api/anthropicBaseUrl.js'
import { redactDiagnosticText } from './diagnosticRedaction.js'
import { readRecoverableJsonFile } from './recoverableJsonFile.js'
import { ManagedSettingsService } from './managedSettingsService.js'
import { anthropicToOpenaiChat } from '../proxy/transform/anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from '../proxy/transform/anthropicToOpenaiResponses.js'
import { isCloudProbeTarget, probeCloudProvider } from './providerRequestCompatibility.js'
import { resolveRequestCompatibility } from '../proxy/transform/requestCompatibility.js'
import { hoistToolResultMediaForCompatibility, shouldHoistNestedToolResultMedia } from '../proxy/transform/anthropicMediaHoist.js'
import { openaiChatToAnthropic } from '../proxy/transform/openaiChatToAnthropic.js'
import { openaiResponsesToAnthropic } from '../proxy/transform/openaiResponsesToAnthropic.js'
import type { AnthropicRequest } from '../proxy/transform/types.js'
import {
  OPENAI_OFFICIAL_PROVIDER,
  isOpenAIOfficialProviderId,
} from './openaiOfficialProvider.js'
import { hahaOpenAIOAuthService } from './hahaOpenAIOAuthService.js'
import { hahaOAuthService } from './hahaOAuthService.js'
import { ECHOFLOWSIHUB_OAUTH, echoFlowSiHubOAuthService } from './echoFlowSiHubOAuthService.js'
import { ECHOFLOW_MAIN_FREE_BASE_URL, echoFlowMainFreeService } from './echoFlowMainFreeService.js'
import {
  GROK_MODEL_CATALOG_ENV_KEY,
  GROK_OFFICIAL_PROVIDER,
  isGrokOfficialProviderId,
} from './grokOfficialProvider.js'
import {
  DEEPSEEK_ACCOUNT_PROVIDER,
  isDeepSeekAccountProviderId,
} from './deepseekAccountProvider.js'
import { hahaDeepSeekOAuthService } from './hahaDeepSeekOAuthService.js'
import {
  CLAUDE_OFFICIAL_DEFAULT_MODELS,
} from './claudeOfficialRuntime.js'
import { SettingsService } from './settingsService.js'
import { shouldForceProxyForRedaction } from '../../services/localRedactionGuard.js'
import {
  fetchMagpieModels,
  isMagpieProvider,
  MAGPIE_DEFAULT_PORT,
  magpieBaseUrl,
  magpieModelLimits,
  normalizeMagpieBaseUrl,
  resolveMagpieBaseUrl,
  probeMagpie,
  type MagpieModel,
  type MagpieStatus,
} from './magpieGateway.js'
import { ensureMagpieAgentPlugin } from './magpieAgentPlugin.js'
import { hahaGrokOAuthService } from './hahaGrokOAuthService.js'
import {
  CURRENT_PROVIDER_INDEX_SCHEMA_VERSION,
  ensurePersistentStorageUpgraded,
} from './persistentStorageMigrations.js'
import {
  buildProviderAuthEnv,
  buildProviderManagedEnv,
  getManagedEnvKeys,
  getPresetAuthStrategy,
  getPresetDefaultEnv,
  getPresetModelApiFormats,
  getPresetReasoningProviderKind,
  getPresetUpstreamHeaders,
  normalizeImageGeneration,
  normalizeModelMapping,
  normalizeProvidersIndex,
  providerNeedsProxy,
  resolveProviderApiFormat,
  resolveProviderApiKey,
} from './providerRuntimeEnv.js'
import { resolveEchoFlowSiHubFormat, resolveModelApiBaseUrl, resolveModelApiRule, type ModelApiFormatRule } from '../../shared/modelApiFormats.js'
import { resolveModelReasoningProfile } from '../../shared/modelReasoning.js'
import { applyUpstreamHeaders, resolveUpstreamHeaders } from '../proxy/upstreamHeaders.js'
import {
  getNetworkProxyFetchOptions,
  loadNetworkSettings,
  type NetworkSettings,

  resolveProviderNetworkSettings,
} from './networkSettings.js'
import { normalizeModelStringForAPI } from '../../utils/model/model.js'
import { sequential } from '../../utils/sequential.js'
import type {
  SavedProvider,
  EchoFlowSiHubSource,
  EchoFlowMainFreeSource,
  ProviderProxyConfig,
  ProvidersIndex,
  CreateProviderInput,
  UpdateProviderInput,
  TestProviderInput,
  ProviderTestResult,
  ProviderTestStepResult,
  ApiFormat,
  ModelApiFormat,
  ModelMapping,
  ProviderAuthStrategy,
  RequestCompatibility,
} from '../types/provider.js'
import {
  BUILT_IN_PROVIDER_IDS,
  ApiFormatSchema,
  ECHOFLOWSIHUB_DISPLAY_NAME,
  EchoFlowSiHubSourceSchema,
  EchoFlowMainFreeSourceSchema,
  CLAUDE_OFFICIAL_PROVIDER_ID,
  DEEPSEEK_ACCOUNT_PROVIDER_ID,
  GROK_OFFICIAL_PROVIDER_ID,
  OPENAI_OFFICIAL_PROVIDER_ID,
  isBuiltInProviderId,
  supportsEnvironmentAuth,
} from '../types/provider.js'
import { LEGACY_PERSISTED_TAGS } from '../../shared/brandCompatibility.js'

type ProviderAuthStatus = {
  hasAuth: boolean
  source: 'agentmates-provider' | typeof LEGACY_PERSISTED_TAGS.providerSource | 'claude-oauth' | 'openai-oauth' | 'grok-oauth' | 'deepseek-oauth' | 'echoflowsihub-app-oauth' | 'original-settings' | 'env' | 'none'
  activeProvider?: string
}

type ProxyProvider = {
  echoflowsihub?: EchoFlowSiHubSource
  echoflowMainFree?: EchoFlowMainFreeSource
  id: string
  name: string
  baseUrl: string
  apiKey: string
  apiFormat: ApiFormat
  supportsNestedToolResultMedia: boolean
  authStrategy: ProviderAuthStrategy
  modelApiFormats: ModelApiFormatRule<ModelApiFormat>[]
  upstreamHeaders: Record<string, string>
  requestCompatibility?: RequestCompatibility
  proxy?: ProviderProxyConfig
}

// Keep the single path segment expected by the CLI's loopback access-token guard.
// Only this server process owns the snapshot. A retired reference never resolves by provider ID.
const PROCESS_PROXY_PREFIX = '~process-'
export function isProcessProxyReference(id?: string): boolean {
  return id?.startsWith(PROCESS_PROXY_PREFIX) === true
}

export type ProviderProcessBinding = {
  controller: AbortController
  proxy?: ProviderProxyConfig
  prepareKeyRefresh: () => Promise<(() => void) | undefined>
  onRevoke?: () => void
}
const processProxies = new Map<string, { config: ProxyProvider; binding: ProviderProcessBinding }>()
const pendingProviderReads = new Set<{ id: string; revoked: boolean }>()

function revokeProcessProxies(providerId: string) {
  for (const read of pendingProviderReads) {
    if (read.id === providerId) read.revoked = true
  }
  for (const { config, binding } of processProxies.values()) {
    if (config.id !== providerId) continue
    binding.controller.abort()
    binding.onRevoke?.()
  }
}

const DEFAULT_INDEX: ProvidersIndex = {
  schemaVersion: CURRENT_PROVIDER_INDEX_SCHEMA_VERSION,
  activeId: null,
  providers: [],
  providerOrder: [...BUILT_IN_PROVIDER_IDS],
  officialProviderModels: {},
}

export function toPublicProvider(provider: SavedProvider): SavedProvider {
  return {
    ...provider,
    apiKey: '',
    ...(provider.imageGeneration ? { imageGeneration: { ...provider.imageGeneration, apiKey: '' } } : {}),
  }
}

function isPermutation(candidateIds: string[], expectedIds: string[]): boolean {
  const expectedSet = new Set(expectedIds)
  const candidateSet = new Set(candidateIds)
  return (
    candidateIds.length === expectedIds.length &&
    candidateSet.size === candidateIds.length &&
    expectedIds.every((id) => candidateSet.has(id)) &&
    candidateIds.every((id) => expectedSet.has(id))
  )
}

function savedProviderIds(providers: SavedProvider[]): string[] {
  return providers.map((provider) => provider.id)
}

function fullProviderOrderIds(providers: SavedProvider[]): string[] {
  return [
    ...savedProviderIds(providers),
    ...BUILT_IN_PROVIDER_IDS,
  ]
}

function sortSavedProvidersByOrder(providers: SavedProvider[], providerOrder: string[]): SavedProvider[] {
  const byId = new Map(providers.map((provider) => [provider.id, provider]))
  return providerOrder
    .map((id) => byId.get(id))
    .filter((provider): provider is SavedProvider => provider !== undefined)
}

function mergeSavedOrderIntoDisplayOrder(providerOrder: string[], savedOrder: string[]): string[] {
  const savedSet = new Set(savedOrder)
  const queue = [...savedOrder]
  return providerOrder.map((id) => {
    if (!savedSet.has(id)) return id
    return queue.shift() ?? id
  })
}

function buildSavedProvider(input: CreateProviderInput): SavedProvider {
  const imageGeneration = normalizeImageGeneration(input.imageGeneration)
  return {
    id: crypto.randomUUID(),
    presetId: input.presetId,
    name: input.name,
    apiKey: input.apiKey,
    ...(input.credentialSource !== undefined && { credentialSource: input.credentialSource }),
    ...(input.authStrategy !== undefined && { authStrategy: input.authStrategy }),
    baseUrl: input.baseUrl,
    apiFormat: input.apiFormat ?? 'anthropic',
    runtimeKind: input.runtimeKind ?? 'anthropic_compatible',
    models: normalizeModelMapping(input.models),
    ...(input.model1mSupport !== undefined && { model1mSupport: input.model1mSupport }),
    ...(input.autoCompactWindow !== undefined && { autoCompactWindow: input.autoCompactWindow }),
    ...(input.modelContextWindows !== undefined && { modelContextWindows: input.modelContextWindows }),
    ...(input.modelMaxOutputTokens !== undefined && { modelMaxOutputTokens: input.modelMaxOutputTokens }),
    toolSearchEnabled: input.toolSearchEnabled ?? false,
    ...(input.disableExperimentalBetas === true && { disableExperimentalBetas: true }),
    ...(input.supportsNestedToolResultMedia !== undefined && { supportsNestedToolResultMedia: input.supportsNestedToolResultMedia }),
    ...(input.requestCompatibility !== undefined && { requestCompatibility: input.requestCompatibility }),
    ...(imageGeneration !== undefined && { imageGeneration }),
    ...(input.proxy !== undefined && { proxy: input.proxy }),
    ...(input.notes !== undefined && { notes: input.notes }),
  }
}

function appendNewProviderToOrder(providerOrder: string[], providerId: string, existingProviders: SavedProvider[]): string[] {
  const existingProviderIds = new Set(existingProviders.map((provider) => provider.id))
  const lastSavedIndex = providerOrder.reduce(
    (latest, id, index) => existingProviderIds.has(id) ? index : latest,
    -1,
  )
  if (lastSavedIndex !== -1) {
    return [
      ...providerOrder.slice(0, lastSavedIndex + 1),
      providerId,
      ...providerOrder.slice(lastSavedIndex + 1),
    ]
  }

  const firstBuiltInIndex = providerOrder.findIndex((id) => BUILT_IN_PROVIDER_IDS.includes(id as typeof BUILT_IN_PROVIDER_IDS[number]))
  if (firstBuiltInIndex === -1) return [...providerOrder, providerId]
  return [
    ...providerOrder.slice(0, firstBuiltInIndex),
    providerId,
    ...providerOrder.slice(firstBuiltInIndex),
  ]
}

// Each gateway may answer concurrently. Serialize just the read/merge/write
// across picker, settings and session users of the same provider index.
const commitMagpieCatalog = sequential((write: () => Promise<void>) => write())

export class ProviderService {
  private static serverPort = 3456
  private managedSettingsService = new ManagedSettingsService()
  private settingsService = new SettingsService()

  static setServerPort(port: number): void {
    ProviderService.serverPort = port
  }

  static getServerPort(): number {
    return ProviderService.serverPort
  }
  private getConfigDir(): string {
    return getEchoFlowConfigDir()
  }

  private getInternalStorageDir(): string {
    return getEchoFlowInternalDir(this.getConfigDir())
  }

  private getIndexPath(): string {
    return path.join(this.getInternalStorageDir(), 'providers.json')
  }

  private async readIndex(): Promise<ProvidersIndex> {
    await ensurePersistentStorageUpgraded()
    return readRecoverableJsonFile({
      filePath: this.getIndexPath(),
      label: 'providers index',
      defaultValue: DEFAULT_INDEX,
      normalize: normalizeProvidersIndex,
    })
  }

  private async writeIndex(index: ProvidersIndex, signal?: AbortSignal): Promise<void> {
    if ((index.schemaVersion ?? 1) > CURRENT_PROVIDER_INDEX_SCHEMA_VERSION) {
      throw ApiError.internal('Unsupported providers index version')
    }
    const filePath = this.getIndexPath()
    const dir = path.dirname(filePath)
    await fs.mkdir(dir, { recursive: true })

    const tmpFile = filePath + '.tmp.' + crypto.randomUUID()
    try {
      await fs.writeFile(tmpFile, JSON.stringify(index, null, 2) + '\n', 'utf-8')
      signal?.throwIfAborted()
      await fs.rename(tmpFile, filePath)
    } catch (err) {
      await fs.unlink(tmpFile).catch(() => {})
      throw ApiError.internal(`Failed to write providers index: ${err}`)
    }
  }

  private async readSettings(): Promise<Record<string, unknown>> {
    return this.managedSettingsService.readSettings()
  }

  async getManagedSettings(): Promise<Record<string, unknown>> {
    return this.readSettings()
  }

  async updateManagedSettings(settings: Record<string, unknown>): Promise<void> {
    await this.managedSettingsService.updateSettings((current) => ({
      settings: Object.assign({}, current, settings),
      result: undefined,
    }))
  }

  // --- CRUD ---

  async listProviders(): Promise<{ providers: SavedProvider[]; activeId: string | null; providerOrder: string[] }> {
    const index = await this.readIndex()
    return {
      providers: index.providers,
      activeId: index.activeId,
      providerOrder: index.providerOrder,
    }
  }

  async getProvider(id: string): Promise<SavedProvider> {
    const index = await this.readIndex()
    if (isOpenAIOfficialProviderId(id)) {
      return {
        ...OPENAI_OFFICIAL_PROVIDER,
        models: this.resolveOfficialProviderModels(index, OPENAI_OFFICIAL_PROVIDER_ID),
      }
    }
    if (isGrokOfficialProviderId(id)) {
      return {
        ...GROK_OFFICIAL_PROVIDER,
        models: this.resolveOfficialProviderModels(index, GROK_OFFICIAL_PROVIDER_ID),
      }
    }
    if (isDeepSeekAccountProviderId(id)) {
      return {
        ...DEEPSEEK_ACCOUNT_PROVIDER,
        models: this.resolveOfficialProviderModels(index, DEEPSEEK_ACCOUNT_PROVIDER_ID),
      }
    }

    const provider = index.providers.find((p) => p.id === id)
    if (!provider) throw ApiError.notFound(`Provider not found: ${id}`)
    return provider
  }

  private resolveOfficialProviderModels(
    index: ProvidersIndex,
    id: (typeof BUILT_IN_PROVIDER_IDS)[number],
  ): ModelMapping {
    const configured = index.officialProviderModels[id]
    if (configured) return normalizeModelMapping(configured)
    if (id === OPENAI_OFFICIAL_PROVIDER_ID) return OPENAI_OFFICIAL_PROVIDER.models
    if (id === GROK_OFFICIAL_PROVIDER_ID) return GROK_OFFICIAL_PROVIDER.models
    if (id === DEEPSEEK_ACCOUNT_PROVIDER_ID) return DEEPSEEK_ACCOUNT_PROVIDER.models
    return CLAUDE_OFFICIAL_DEFAULT_MODELS
  }

  async getOfficialProviderModels(id: string): Promise<ModelMapping> {
    if (!isBuiltInProviderId(id)) {
      throw ApiError.notFound(`Official provider not found: ${id}`)
    }
    const index = await this.readIndex()
    return this.resolveOfficialProviderModels(index, id)
  }

  async updateOfficialProviderModels(
    id: string,
    models: ModelMapping,
  ): Promise<ModelMapping> {
    if (!isBuiltInProviderId(id)) {
      throw ApiError.notFound(`Official provider not found: ${id}`)
    }

    const index = await this.readIndex()
    const normalized = normalizeModelMapping(models)
    index.officialProviderModels = {
      ...index.officialProviderModels,
      [id]: normalized,
    }
    await this.writeIndex(index)

    if (id === CLAUDE_OFFICIAL_PROVIDER_ID) {
      if (index.activeId === null) {
        await this.settingsService.updateOfficialModelMapping(normalized)
      }
      return normalized
    }

    if (index.activeId === id) {
      const provider = id === OPENAI_OFFICIAL_PROVIDER_ID
        ? { ...OPENAI_OFFICIAL_PROVIDER, models: normalized }
        : id === DEEPSEEK_ACCOUNT_PROVIDER_ID
          ? { ...DEEPSEEK_ACCOUNT_PROVIDER, models: normalized }
          : { ...GROK_OFFICIAL_PROVIDER, models: normalized }
      await this.syncToSettings(provider)
      await this.updateManagedSettings({ model: normalized.main, modelContext: undefined })
    }

    return normalized
  }

  async configureEchoFlowSiHub(source: EchoFlowSiHubSource, main: string, signal: AbortSignal, explicit = false): Promise<void> {
    const index = await this.readIndex()
    const existing = index.providers.find(provider =>
      provider.credentialSource?.kind === source.kind && provider.credentialSource.subject === source.subject)
    if (!explicit && existing && resolveEchoFlowSiHubFormat(source, existing.models.main)) main = existing.models.main
    const apiFormat = resolveEchoFlowSiHubFormat(source, main)
    if (!apiFormat) throw ApiError.badRequest('Unknown EchoFlow SiHub model')
    const provider: SavedProvider = {
      ...existing,
      id: existing?.id ?? crypto.randomUUID(),
      name: ECHOFLOWSIHUB_DISPLAY_NAME,
      presetId: 'echoflowsihub',
      baseUrl: ECHOFLOWSIHUB_OAUTH.issuer,
      apiKey: '',
      authStrategy: 'auth_token',
      apiFormat,
      runtimeKind: 'anthropic_compatible',
      models: { main, sonnet: main, opus: main, haiku: main },
      credentialSource: { ...existing?.credentialSource, ...source },
    }
    await this.saveEchoFlowProvider(index, existing, provider, signal)
  }

  async configureEchoFlowMainFree(
    source: EchoFlowMainFreeSource,
    main: string,
    signal: AbortSignal,
    displayName: string,
  ): Promise<string> {
    const index = await this.readIndex()
    const existing = index.providers.find(provider =>
      provider.credentialSource?.kind === source.kind &&
      provider.credentialSource.tokenId === source.tokenId &&
      provider.credentialSource.accountId === source.accountId)
    if (existing && !main) main = existing.models.main
    const provider: SavedProvider = {
      ...existing,
      id: existing?.id ?? crypto.randomUUID(),
      name: displayName,
      presetId: 'echoflowai',
      baseUrl: ECHOFLOW_MAIN_FREE_BASE_URL,
      apiKey: '',
      authStrategy: 'auth_token',
      apiFormat: 'openai_chat',
      runtimeKind: 'anthropic_compatible',
      models: { main, sonnet: main, opus: main, haiku: main },
      credentialSource: source,
    }
    await this.saveEchoFlowProvider(index, existing, provider, signal)
    return provider.id
  }

  async updateEchoFlowAccountTokenKey(
    endpoint: 'main' | 'dedicated',
    tokenId: string,
    accountId: string,
    apiKey: string,
  ): Promise<void> {
    const index = await this.readIndex()
    const linked = index.providers.filter(provider => {
      const source = provider.credentialSource
      return source?.kind === 'echoflow-token' && source.personal !== true &&
        source.endpoint === endpoint && source.tokenId === tokenId && source.accountId === accountId
    })
    if (!linked.length) return
    for (const provider of linked) provider.apiKey = apiKey
    await this.writeIndex(index)
    for (const provider of linked) revokeProcessProxies(provider.id)
  }

  async configureEchoFlowKey(input: CreateProviderInput, signal: AbortSignal) {
    const source = input.credentialSource
    if (!source) throw ApiError.badRequest('Missing credential source')
    const index = await this.readIndex()
    const existing = index.providers.find(provider => {
      const saved = provider.credentialSource
      return provider.presetId === input.presetId && provider.baseUrl === input.baseUrl &&
        saved?.kind === 'echoflow-token' && saved.endpoint === source.endpoint &&
        saved.tokenId === source.tokenId && saved.personal === source.personal &&
        (saved.accountId === source.accountId || (!saved.accountId && provider.apiKey === input.apiKey))
    })
    const provider = existing ? {
      ...existing,
      apiKey: input.apiKey,
      apiFormat: input.apiFormat,
      models: { ...existing.models, main: input.models.main },
      credentialSource: { ...existing.credentialSource, ...source },
    } : buildSavedProvider(input)
    if (existing) {
      for (const slot of ['haiku', 'sonnet', 'opus', 'fable'] as const) {
        if (existing.models[slot] === existing.models.main) provider.models[slot] = input.models.main
      }
    }
    await this.saveEchoFlowProvider(index, existing, provider, signal)
    return provider.id
  }

  private async saveEchoFlowProvider(index: ProvidersIndex, existing: SavedProvider | undefined, provider: SavedProvider, signal: AbortSignal) {
    if (existing) {
      index.providers[index.providers.indexOf(existing)] = provider
    } else {
      index.providerOrder = appendNewProviderToOrder(index.providerOrder, provider.id, index.providers)
      index.providers.push(provider)
    }
    signal.throwIfAborted()
    const active = existing && index.activeId === existing.id
    const previous = active && existing.models.main !== provider.models.main ? await this.readSettings() : undefined
    if (active) {
      await this.syncToSettings(provider, previous ? { model: provider.models.main, modelContext: undefined } : undefined)
    }
    try {
      await this.writeIndex(index, signal)
      // A new authorization supersedes the previous grant even for the same subject.
      if (existing) revokeProcessProxies(existing.id)
    } catch (error) {
      if (active) {
        await this.syncToSettings(existing, previous ? { model: previous.model, modelContext: previous.modelContext } : undefined)
      }
      throw error
    }
  }

  async addProvider(input: CreateProviderInput): Promise<SavedProvider> {
    const index = await this.readIndex()

    const provider = buildSavedProvider(input)

    index.providerOrder = appendNewProviderToOrder(index.providerOrder, provider.id, index.providers)
    index.providers.push(provider)
    await this.writeIndex(index)
    return provider
  }

  /**
   * Append several providers in one pass.
   *
   * Bulk imports (cc-switch) read the index once and write it once so a partial
   * failure cannot leave half the batch behind. The persisted shape is identical
   * to addProvider, so no storage migration is involved.
   */
  async importProviders(inputs: CreateProviderInput[]): Promise<SavedProvider[]> {
    if (inputs.length === 0) return []

    const index = await this.readIndex()

    const imported: SavedProvider[] = []
    for (const input of inputs) {
      const provider = buildSavedProvider(input)
      index.providerOrder = appendNewProviderToOrder(index.providerOrder, provider.id, index.providers)
      index.providers.push(provider)
      imported.push(provider)
    }

    await this.writeIndex(index)
    return imported
  }

  async updateProvider(id: string, input: UpdateProviderInput): Promise<SavedProvider> {
    const index = await this.readIndex()
    const idx = index.providers.findIndex((p) => p.id === id)
    const existing = index.providers[idx]
    if (!existing) throw ApiError.notFound(`Provider not found: ${id}`)
    if (existing.credentialSource?.kind === 'echoflowsihub-app-oauth') {
      throw ApiError.badRequest('Manage EchoFlow SiHub through account authorization')
    }
    if (existing.credentialSource?.kind === 'echoflow-main-free') {
      throw ApiError.badRequest('Manage this provider through the main-station free-tier controls')
    }
    const imageGeneration = input.imageGeneration
      ? normalizeImageGeneration({
        ...existing.imageGeneration,
        ...input.imageGeneration,
        baseUrl: input.imageGeneration.baseUrl,
        apiKey: input.imageGeneration.apiKey,
      })
      : input.imageGeneration
    const updated: SavedProvider = {
      ...existing,
      ...(input.name !== undefined && { name: input.name }),
      ...(input.apiKey !== undefined && { apiKey: input.apiKey }),
      ...(input.credentialSource !== undefined && input.credentialSource !== null && { credentialSource: input.credentialSource }),
      ...(input.authStrategy !== undefined && { authStrategy: input.authStrategy }),
      ...(input.baseUrl !== undefined && { baseUrl: input.baseUrl }),
      ...(input.apiFormat !== undefined && { apiFormat: input.apiFormat }),
      ...(input.runtimeKind !== undefined && { runtimeKind: input.runtimeKind }),
      ...(input.models !== undefined && { models: normalizeModelMapping(input.models) }),
      ...(input.model1mSupport !== undefined && input.model1mSupport !== null && { model1mSupport: input.model1mSupport }),
      ...(typeof input.autoCompactWindow === 'number' && { autoCompactWindow: input.autoCompactWindow }),
      ...(input.modelContextWindows !== undefined && input.modelContextWindows !== null && { modelContextWindows: input.modelContextWindows }),
      ...(input.modelMaxOutputTokens !== undefined && input.modelMaxOutputTokens !== null && { modelMaxOutputTokens: input.modelMaxOutputTokens }),
      ...(input.toolSearchEnabled !== undefined && { toolSearchEnabled: input.toolSearchEnabled }),
      ...(input.supportsNestedToolResultMedia !== undefined && { supportsNestedToolResultMedia: input.supportsNestedToolResultMedia }),
      ...(input.requestCompatibility !== undefined && input.requestCompatibility !== null && { requestCompatibility: input.requestCompatibility }),
      ...(input.disableExperimentalBetas === true && { disableExperimentalBetas: true }),
      ...(imageGeneration !== undefined && imageGeneration !== null && { imageGeneration }),
      ...(input.proxy !== undefined && input.proxy !== null && { proxy: input.proxy }),
      ...(input.notes !== undefined && { notes: input.notes }),
    }
    if (input.credentialSource === null) {
      delete updated.credentialSource
    }
    if (input.proxy === null) {
      delete updated.proxy
    }
    if (input.model1mSupport === null) {
      delete updated.model1mSupport
    }
    if (input.autoCompactWindow === null) {
      delete updated.autoCompactWindow
    }
    if (input.modelContextWindows === null) {
      delete updated.modelContextWindows
    }
    if (input.modelMaxOutputTokens === null) {
      delete updated.modelMaxOutputTokens
    }
    if (input.requestCompatibility === null) {
      delete updated.requestCompatibility
    }
    if (input.disableExperimentalBetas === false) {
      delete updated.disableExperimentalBetas
    }
    if (imageGeneration === null) {
      delete updated.imageGeneration
    }

    index.providers[idx] = updated
    await this.writeIndex(index)
    if ((existing.apiKey && !updated.apiKey) ||
        existing.credentialSource?.kind !== updated.credentialSource?.kind ||
        (existing.credentialSource?.kind === 'echoflow-token' && updated.credentialSource?.kind === 'echoflow-token' &&
          (existing.credentialSource.tokenId !== updated.credentialSource.tokenId || existing.credentialSource.endpoint !== updated.credentialSource.endpoint))) {
      revokeProcessProxies(id)
    }

    if (index.activeId === id) {
      await this.syncToSettings(updated)
    }

    return updated
  }

  async deleteProvider(id: string): Promise<void> {
    await this.deleteProviders([id])
  }

  async deleteProviders(ids: string[], signal?: AbortSignal): Promise<void> {
    if (ids.length === 0) return
    const index = await this.readIndex()
    const removing = new Set(ids)
    const known = new Set(index.providers.map(provider => provider.id))
    for (const id of removing) {
      if (!known.has(id)) throw ApiError.notFound(`Provider not found: ${id}`)
    }
    if (index.activeId && removing.has(index.activeId)) {
      throw ApiError.conflict('Cannot delete the active provider. Switch to another provider first.')
    }

    index.providers = index.providers.filter(provider => !removing.has(provider.id))
    index.providerOrder = index.providerOrder.filter(id => !removing.has(id))
    await this.writeIndex(index, signal)
    for (const id of removing) revokeProcessProxies(id)
  }

  /**
   * Reorder providers to match the given display id order.
   *
   * New clients send a full display-order permutation including the built-in
   * official providers. Legacy clients may still send only saved provider ids;
   * in that case the saved providers are reordered inside the current display
   * order without moving the built-in official rows.
   */
  async reorderProviders(orderedIds: string[]): Promise<{ providers: SavedProvider[]; providerOrder: string[] }> {
    const index = await this.readIndex()

    const currentSavedIds = savedProviderIds(index.providers)
    const isFullDisplayPermutation = isPermutation(orderedIds, fullProviderOrderIds(index.providers))
    const isLegacySavedPermutation = isPermutation(orderedIds, currentSavedIds)

    if (!isFullDisplayPermutation && !isLegacySavedPermutation) {
      throw ApiError.badRequest('orderedIds must be a permutation of existing provider ids and built-in provider ids')
    }

    index.providerOrder = isFullDisplayPermutation
      ? orderedIds
      : mergeSavedOrderIntoDisplayOrder(index.providerOrder, orderedIds)
    index.providers = sortSavedProvidersByOrder(index.providers, index.providerOrder)
    await this.writeIndex(index)

    return {
      providers: index.providers,
      providerOrder: index.providerOrder,
    }
  }

  // --- Activation ---

  async activateProvider(id: string): Promise<void> {
    const index = await this.readIndex()
    const provider = isOpenAIOfficialProviderId(id)
      ? {
          ...OPENAI_OFFICIAL_PROVIDER,
          models: this.resolveOfficialProviderModels(index, OPENAI_OFFICIAL_PROVIDER_ID),
        }
      : isGrokOfficialProviderId(id)
        ? {
            ...GROK_OFFICIAL_PROVIDER,
            models: this.resolveOfficialProviderModels(index, GROK_OFFICIAL_PROVIDER_ID),
          }
        : isDeepSeekAccountProviderId(id)
          ? {
              ...DEEPSEEK_ACCOUNT_PROVIDER,
              models: this.resolveOfficialProviderModels(index, DEEPSEEK_ACCOUNT_PROVIDER_ID),
            }
          : index.providers.find((p) => p.id === id)
    if (!provider) throw ApiError.notFound(`Provider not found: ${id}`)

    index.activeId = id
    await this.writeIndex(index)

    if (
      provider.runtimeKind === 'openai_oauth' ||
      provider.runtimeKind === 'grok_oauth' ||
      provider.runtimeKind === 'deepseek_oauth'
    ) {
      await this.syncToSettings(provider)
      await this.updateManagedSettings({ model: provider.models.main, modelContext: undefined })
    } else if (provider.presetId === 'official') {
      await this.clearProviderFromSettings()
    } else {
      await this.syncToSettings(provider)
    }
  }

  // --- Magpie (local gateway) ---

  /**
   * Magpie as this computer runs it now, with its catalog. Saved Magpie
   * providers follow it: a moved port and each model's window and reply limit
   * are written back to them, so every session, settings sync and Agent route
   * built from the saved provider sees the same limits.
   */
  async getMagpieState(options?: { force?: boolean; providerId?: string }): Promise<{ status: MagpieStatus; models: MagpieModel[] | null }> {
    const index = await this.readIndex()
    const saved = index.providers.filter(isMagpieProvider)
    const target = options?.providerId
      ? saved.find(provider => provider.id === options.providerId)
      : saved.find(provider => provider.id === index.activeId) ?? saved[0]
    if (options?.providerId && !target) throw ApiError.notFound('Magpie provider not found')
    const discovered = resolveMagpieBaseUrl()
    const configured = target && normalizeMagpieBaseUrl(target.baseUrl)
    if (target?.baseUrl && !configured) throw ApiError.badRequest('Invalid Magpie endpoint')
    // Legacy auto-discovery records use the default loopback port. An explicit
    // credential stays bound to the saved endpoint, even when discovery moves.
    const automatic = !target?.apiKey && (!configured || configured === magpieBaseUrl(MAGPIE_DEFAULT_PORT))
    const baseUrl = automatic ? discovered : configured
    if (!baseUrl) throw ApiError.badRequest('Missing Magpie endpoint')
    const apiKey = target?.apiKey
    let status = await probeMagpie({ baseUrl, apiKey })
    // A previously discovered port can move again. Prefer any working saved
    // address, and limit recovery to credential-free local gateway roots.
    const localRoot = /^http:\/\/127\.0\.0\.1:\d+$/
    if (!status.running && !apiKey && baseUrl !== discovered && localRoot.test(baseUrl) && localRoot.test(discovered)) {
      status = await probeMagpie({ baseUrl: discovered })
    }
    const models = status.running ? await fetchMagpieModels(status.baseUrl, { force: options?.force, apiKey }) : null
    if (status.running && target) {
      await commitMagpieCatalog(() => this.syncMagpieProvider(target, status.baseUrl, models))
    }
    if (status.running) {
      // Best-effort branding for Magpie's Agents list, Usage and Routing cards;
      // failures never block Magpie model discovery or session startup.
      void ensureMagpieAgentPlugin().catch(() => {})
    }
    return { status, models }
  }

  /** Before a Magpie session starts, so it launches with the current catalog's limits. */
  async refreshMagpieProvider(id: string | null | undefined): Promise<void> {
    const index = await this.readIndex()
    const provider = index.providers.find((candidate) => candidate.id === (id ?? index.activeId))
    if (!isMagpieProvider(provider)) return
    try {
      await this.getMagpieState({ providerId: provider.id })
    } catch {
      // Not running: the session reports that itself; the last limits stay.
    }
  }

  private async syncMagpieProvider(target: SavedProvider, baseUrl: string, models: MagpieModel[] | null): Promise<void> {
    const index = await this.readIndex()
    const position = index.providers.findIndex(provider => provider.id === target.id)
    // An external editor may have changed the endpoint or limits during the probe.
    if (position < 0 || JSON.stringify(index.providers[position]) !== JSON.stringify(target)) return
    const next = { ...target }
    if (normalizeMagpieBaseUrl(target.baseUrl) !== baseUrl) next.baseUrl = baseUrl
    if (models) {
      const limits = magpieModelLimits(models)
      if (Object.keys(limits.modelContextWindows).length) next.modelContextWindows = limits.modelContextWindows
      else delete next.modelContextWindows
      if (Object.keys(limits.modelMaxOutputTokens).length) next.modelMaxOutputTokens = limits.modelMaxOutputTokens
      else delete next.modelMaxOutputTokens
    }
    if (JSON.stringify(next) === JSON.stringify(target)) return
    index.providers[position] = next
    await this.writeIndex(index)
    if (next.id === index.activeId) await this.syncToSettings(next)
  }

  async activateOfficial(): Promise<void> {
    const index = await this.readIndex()
    index.activeId = null
    await this.writeIndex(index)
    await this.clearProviderFromSettings()
    await this.settingsService.updateOfficialModelMapping(
      this.resolveOfficialProviderModels(index, CLAUDE_OFFICIAL_PROVIDER_ID),
    )
  }

  // --- Settings sync ---

  private buildManagedEnv(
    provider: SavedProvider,
    options?: { proxyPath?: string },
  ): Record<string, string> {
    const proxyPath = options?.proxyPath ?? '/proxy'
    const serverPort = ProviderService.serverPort
    // Local redaction must never silently degrade into a plaintext direct
    // connection. When it is enabled — or the settings cannot be read — every
    // provider must go through the proxy, which owns the redact/restore protocol.
    if (shouldForceProxyForRedaction()) {
      // OAuth runtimes install a direct transport fetch that ignores the base
      // URL, so they need a plain proxy env with no OAuth-only env flags.
      if (provider.runtimeKind === 'openai_oauth' || provider.runtimeKind === 'grok_oauth') {
        return {
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${serverPort}${proxyPath}`,
          ANTHROPIC_API_KEY: 'proxy-managed',
          ANTHROPIC_MODEL: provider.models.main,
        }
      }
      // providerNeedsProxy() is true whenever nested tool-result media is
      // unsupported. Reusing that existing seam yields the proxy-shaped env
      // (loopback base URL + proxy-managed key, no upstream credential) without
      // changing the out-of-scope runtime-env module.
      return buildProviderManagedEnv(
        { ...provider, supportsNestedToolResultMedia: false },
        { proxyPath, serverPort },
      )
    }
    return buildProviderManagedEnv(provider, { proxyPath, serverPort })
  }

  async getProviderRuntimeEnv(id: string): Promise<Record<string, string>> {
    return this.buildProviderRuntimeEnv(await this.getProvider(id))
  }

  async resolveProcessProvider(id: string, capture?: { binding?: ProviderProcessBinding }) {
    const read = { id, revoked: false }
    pendingProviderReads.add(read)
    try {
      const provider = await this.getProvider(id)
      if (read.revoked) throw ApiError.conflict('Provider binding expired. Reopen the session.')
      return { provider, env: this.buildProviderRuntimeEnv(provider, capture) }
    } finally {
      pendingProviderReads.delete(read)
    }
  }

  buildProviderRuntimeEnv(provider: SavedProvider, capture?: { binding?: ProviderProcessBinding }): Record<string, string> {
    const proxyPath = `/proxy/providers/${provider.id}`
    const env = this.buildManagedEnv(provider, { proxyPath })
    if (!capture || isBuiltInProviderId(provider.id) || env.ANTHROPIC_API_KEY !== 'proxy-managed') return env
    const origin = `http://127.0.0.1:${ProviderService.serverPort}`
    if (env.ANTHROPIC_BASE_URL !== origin + proxyPath) return env
    const config = this.toProxyConfig(provider)
    if (!config) throw ApiError.badRequest('Invalid provider proxy configuration')
    const reference = PROCESS_PROXY_PREFIX + crypto.randomUUID()
    const controller = new AbortController()
    // Only the credential can change between user turns. Each proxy request
    // takes its own copy, so a retry inside that request keeps its original key.
    const prepareKeyRefresh = async () => {
      if (config.echoflowsihub || controller.signal.aborted) return
      const current = await this.getProvider(provider.id).catch(() => null)
      if (!current || controller.signal.aborted ||
          current.baseUrl !== provider.baseUrl || current.presetId !== provider.presetId ||
          current.runtimeKind !== provider.runtimeKind || current.apiFormat !== provider.apiFormat ||
          (current.authStrategy ?? getPresetAuthStrategy(current.presetId)) !== config.authStrategy ||
          JSON.stringify(current.credentialSource) !== JSON.stringify(provider.credentialSource)) return
      const key = resolveProviderApiKey(current, getPresetDefaultEnv(current.presetId))
      return () => { config.apiKey = key }
    }
    capture.binding = { controller, proxy: config.proxy, prepareKeyRefresh }
    processProxies.set(reference, { config, binding: capture.binding })
    controller.signal.addEventListener('abort', () => processProxies.delete(reference), { once: true })
    env.ANTHROPIC_BASE_URL = origin + '/proxy/providers/' + reference
    return env
  }

  private async syncToSettings(provider: SavedProvider, selection?: { model: unknown; modelContext: unknown }): Promise<void> {
    await this.managedSettingsService.updateSettings((settings) => {
      const existingEnv = (settings.env as Record<string, string>) || {}
      const cleanedEnv = { ...existingEnv }

      for (const key of getManagedEnvKeys()) {
        delete cleanedEnv[key]
      }
      const providerEnv = this.buildManagedEnv(provider)
      // Discovered capabilities belong to this server's launch snapshot, not
      // persisted settings that outlive the authenticated catalog cache.
      delete providerEnv[GROK_MODEL_CATALOG_ENV_KEY]

      return {
        settings: {
          ...settings,
          ...selection,
          env: {
            ...cleanedEnv,
            ...providerEnv,
          },
        },
        result: undefined,
      }
    })
  }

  private async clearProviderFromSettings(): Promise<void> {
    await this.managedSettingsService.updateSettings((settings) => {
      const env = { ...((settings.env as Record<string, string>) || {}) }

      for (const key of getManagedEnvKeys()) {
        delete env[key]
      }

      const nextSettings: Record<string, unknown> = {
        ...settings,
      }

      if (Object.keys(env).length === 0) {
        delete nextSettings.env
      } else {
        nextSettings.env = env
      }

      return {
        settings: nextSettings,
        result: undefined,
      }
    })
  }

  // --- Auth status ---

  /**
   * Check whether a provider can authenticate.
   *
   * Without `providerId` this evaluates the global default (`activeId`, where
   * null is Claude Official) and keeps its historical fallbacks: a default
   * without a credential of its own still counts ANTHROPIC_API_KEY /
   * ANTHROPIC_AUTH_TOKEN from process.env or the original
   * ~/.claude/settings.json. (Desktop sessions on that default also start the
   * CLI without the inherited variables; the env fallback is left as it was.)
   *
   * With `providerId` (a saved provider id or a built-in id) only a
   * credential the CLI started for that provider receives counts, so a saved
   * provider or built-in account never borrows ambient credentials. For
   * Claude Official that is its desktop OAuth, then the original
   * ~/.claude/settings.json, whose env the CLI applies itself. process.env
   * does not count: conversationService strips the inherited ANTHROPIC_*
   * variables from every CLI started with an explicit runtime provider
   * (Claude Official's is null), so a credential found only there leaves
   * that CLI at "Not logged in". An unknown id has no auth.
   */
  async checkAuthStatus(providerId?: string): Promise<ProviderAuthStatus> {
    const index = await this.readIndex()
    return providerId === undefined
      ? this.evaluateProviderAuth(index, index.activeId ?? CLAUDE_OFFICIAL_PROVIDER_ID, true)
      : this.evaluateProviderAuth(index, providerId, false)
  }

  private async evaluateProviderAuth(
    index: ProvidersIndex,
    id: string,
    globalDefault: boolean,
  ): Promise<ProviderAuthStatus> {
    if (id === CLAUDE_OFFICIAL_PROVIDER_ID) {
      const tokens = await hahaOAuthService.ensureFreshTokens()
      if (tokens?.accessToken) {
        return {
          hasAuth: true,
          source: 'claude-oauth',
          activeProvider: 'Claude Official',
        }
      }
      return globalDefault ? this.checkAmbientAuth() : this.checkOriginalSettingsAuth()
    }
    if (isOpenAIOfficialProviderId(id)) {
      const tokens = await hahaOpenAIOAuthService.ensureFreshTokens()
      const hasAuth = !!(tokens?.accessToken && tokens.refreshToken)
      return {
        hasAuth,
        source: hasAuth ? 'openai-oauth' : 'none',
        activeProvider: OPENAI_OFFICIAL_PROVIDER.name,
      }
    }
    if (isGrokOfficialProviderId(id)) {
      const tokens = await hahaGrokOAuthService.ensureFreshTokens()
      const hasAuth = !!(tokens?.accessToken && tokens.refreshToken)
      return {
        hasAuth,
        source: hasAuth ? 'grok-oauth' : 'none',
        activeProvider: GROK_OFFICIAL_PROVIDER.name,
      }
    }
    if (isDeepSeekAccountProviderId(id)) {
      const tokens = await hahaDeepSeekOAuthService.loadTokens()
      return {
        hasAuth: !!tokens,
        source: tokens ? 'deepseek-oauth' : 'none',
        activeProvider: DEEPSEEK_ACCOUNT_PROVIDER.name,
      }
    }

    const provider = index.providers.find(p => p.id === id)
    if (provider?.credentialSource?.kind === 'echoflow-main-free') {
      const hasAuth = provider.credentialSource.freeModels.length > 0 && await echoFlowMainFreeService.hasLocalCredential(provider.credentialSource.accountId)
      return { hasAuth, source: hasAuth ? provider.credentialSource.kind : 'none', activeProvider: provider.name }
    }
    if (provider?.credentialSource?.kind === 'echoflowsihub-app-oauth') {
      const hasAuth = provider.credentialSource.models.length > 0 && Boolean(await echoFlowSiHubOAuthService.accessToken(provider.credentialSource))
      return { hasAuth, source: hasAuth ? provider.credentialSource.kind : 'none', activeProvider: provider.name }
    }
    if (provider) {
      const presetDefaultEnv = getPresetDefaultEnv(provider.presetId)
      const needsProxy = providerNeedsProxy(
        provider.apiFormat ?? 'anthropic',
        provider.supportsNestedToolResultMedia,
      )
      const authEnv = buildProviderAuthEnv(provider, presetDefaultEnv, needsProxy)
      if (Object.values(authEnv).some(value => value.length > 0)) {
        return { hasAuth: true, source: 'agentmates-provider', activeProvider: provider.name }
      }
    }
    if (globalDefault) return this.checkAmbientAuth()
    return provider
      ? { hasAuth: false, source: 'none', activeProvider: provider.name }
      : { hasAuth: false, source: 'none' }
  }

  /** The global default's fallbacks: process.env, then the original settings file. */
  private async checkAmbientAuth(): Promise<ProviderAuthStatus> {
    // process.env covers .env files and the inherited environment.
    if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) {
      return { hasAuth: true, source: 'env' }
    }

    return this.checkOriginalSettingsAuth()
  }

  /** The original ~/.claude/settings.json, whose env the CLI applies at startup. */
  private async checkOriginalSettingsAuth(): Promise<ProviderAuthStatus> {
    try {
      const originalPath = path.join(this.getConfigDir(), 'settings.json')
      const raw = await fs.readFile(originalPath, 'utf-8')
      const settings = JSON.parse(raw) as { env?: Record<string, string> }
      const env = settings.env ?? {}
      if (env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY) {
        return { hasAuth: true, source: 'original-settings' }
      }
    } catch {
      // File doesn't exist or invalid
    }

    return { hasAuth: false, source: 'none' }
  }

  // --- Proxy support ---

  private toProxyConfig(provider: SavedProvider): ProxyProvider | null {
    if (provider.credentialSource?.kind === 'echoflow-main-free') {
      const parsed = EchoFlowMainFreeSourceSchema.safeParse(provider.credentialSource)
      if (!parsed.success || provider.presetId !== 'echoflowai') return null
      return {
        id: provider.id, name: provider.name, echoflowMainFree: parsed.data,
        baseUrl: ECHOFLOW_MAIN_FREE_BASE_URL, apiKey: '', apiFormat: 'openai_chat',
        authStrategy: 'auth_token' as const, supportsNestedToolResultMedia: true,
        modelApiFormats: [], upstreamHeaders: {},
      }
    }
    if (provider.credentialSource?.kind === 'echoflowsihub-app-oauth') {
      const parsed = EchoFlowSiHubSourceSchema.safeParse(provider.credentialSource)
      if (!parsed.success || provider.baseUrl !== ECHOFLOWSIHUB_OAUTH.issuer || provider.presetId !== 'echoflowsihub') return null
      return {
        id: provider.id, name: provider.name, echoflowsihub: parsed.data,
        baseUrl: ECHOFLOWSIHUB_OAUTH.issuer, apiKey: '', apiFormat: provider.apiFormat,
        authStrategy: 'auth_token' as const, supportsNestedToolResultMedia: true,
        modelApiFormats: [], upstreamHeaders: {},
      }
    }
    const presetDefaultEnv = getPresetDefaultEnv(provider.presetId)
    return {
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      apiKey: resolveProviderApiKey(provider, presetDefaultEnv),
      apiFormat: resolveProviderApiFormat(provider),
      supportsNestedToolResultMedia: provider.supportsNestedToolResultMedia ?? true,
      authStrategy: provider.authStrategy ?? getPresetAuthStrategy(provider.presetId),
      modelApiFormats: getPresetModelApiFormats(provider.presetId),
      upstreamHeaders: getPresetUpstreamHeaders(provider.presetId),
      ...(provider.requestCompatibility !== undefined && { requestCompatibility: provider.requestCompatibility }),
      ...(provider.proxy !== undefined && { proxy: provider.proxy }),
    }
  }

  async getProviderForProxy(providerId?: string): Promise<(ProxyProvider & { bindingSignal?: AbortSignal }) | null> {
    if (providerId && isProcessProxyReference(providerId)) {
      const entry = processProxies.get(providerId)
      return entry ? { ...entry.config, bindingSignal: entry.binding.controller.signal } : null
    }
    if (providerId) {
      if (
        isOpenAIOfficialProviderId(providerId) ||
        isGrokOfficialProviderId(providerId) ||
        isDeepSeekAccountProviderId(providerId)
      ) {
        return null
      }
      return this.toProxyConfig(await this.getProvider(providerId))
    }

    const index = await this.readIndex()
    if (!index.activeId) return null
    if (
      isOpenAIOfficialProviderId(index.activeId) ||
      isGrokOfficialProviderId(index.activeId) ||
      isDeepSeekAccountProviderId(index.activeId)
    ) {
      return null
    }
    const provider = await this.getProvider(index.activeId).catch(() => null)
    return provider ? this.toProxyConfig(provider) : null
  }

  async getActiveProviderForProxy(): Promise<{
    baseUrl: string
    apiKey: string
    apiFormat: ApiFormat
    supportsNestedToolResultMedia: boolean
    authStrategy: ProviderAuthStrategy
    modelApiFormats: ModelApiFormatRule<ModelApiFormat>[]
    upstreamHeaders: Record<string, string>
    requestCompatibility?: RequestCompatibility
  } | null> {
    return this.getProviderForProxy()
  }

  // --- Test ---

  async testProvider(
    id: string,
    overrides?: { modelId?: string },
  ): Promise<ProviderTestResult> {
    const provider = await this.getProvider(id)
    const baseUrl = provider.baseUrl
    const modelId = overrides?.modelId || provider.models.main
    if (provider.credentialSource?.kind === 'echoflowsihub-app-oauth' || provider.credentialSource?.kind === 'echoflow-main-free') {
      const { providerTextCompletion } = await import('./providerTextCompletion.js')
      const start = Date.now()
      const result = await providerTextCompletion({ provider, modelId, system: '', user: 'Say "ok".', maxTokens: 64 })
      return {
        connectivity: {
          success: result.ok,
          latencyMs: Date.now() - start,
          modelUsed: modelId,
          ...(result.ok === false && { error: result.message, httpStatus: result.status }),
        },
      }
    }
    // The per-model rule is resolved by testProviderConfig, same as the proxy.
    const apiFormat = resolveProviderApiFormat(provider)
    const authStrategy = provider.authStrategy ?? getPresetAuthStrategy(provider.presetId)
    const presetDefaultEnv = getPresetDefaultEnv(provider.presetId)
    const apiKey = resolveProviderApiKey(provider, presetDefaultEnv)
      || (authStrategy === 'dual_dummy' && !supportsEnvironmentAuth(apiFormat) ? 'dummy' : '')

    if (!baseUrl || (!apiKey && !supportsEnvironmentAuth(apiFormat))) {
      return { connectivity: { success: false, latencyMs: 0, error: 'Missing baseUrl or apiKey' } }
    }
    return this.testProviderConfig({
      baseUrl,
      apiKey,
      modelId,
      authStrategy,
      apiFormat,
      presetId: provider.presetId,
      proxy: provider.proxy,
      supportsNestedToolResultMedia: provider.supportsNestedToolResultMedia,
      requestCompatibility: provider.requestCompatibility,
    })
  }

  async testProviderConfig(input: TestProviderInput): Promise<ProviderTestResult> {
    const modelId = normalizeModelStringForAPI(input.modelId)
    const base = input.baseUrl.replace(/\/+$/, '')
    const networkSettings = resolveProviderNetworkSettings(await loadNetworkSettings(), input.proxy)

    // The unsaved-config test has no saved provider to read a preset from, so the
    // caller passes its presetId and the server resolves the same rules the proxy
    // would. Keeps the probe honest without accepting rule data over HTTP.
    const presetId = input.presetId ?? ''
    const authStrategy = input.authStrategy ?? (presetId ? getPresetAuthStrategy(presetId) : 'api_key')
    const modelApiFormats = presetId ? getPresetModelApiFormats(presetId) : []
    const upstreamHeaders = resolveUpstreamHeaders(
      presetId ? getPresetUpstreamHeaders(presetId) : {},
      { sessionId: connectivityProbeSessionId() },
    )
    // Same resolution the proxy performs, so the probe reaches what production
    // would. Whether the *provider* needs local request handling is independent of
    // the protocol this particular model routes to.
    const providerFormat = resolveProviderApiFormat({ presetId, apiFormat: input.apiFormat })
    const modelApiRule = resolveModelApiRule(modelApiFormats, modelId)
    const format: ModelApiFormat = modelApiRule?.apiFormat ?? providerFormat
    if (!ApiFormatSchema.safeParse(format).success) {
      return { connectivity: { success: false, latencyMs: 0, error: 'Unknown provider protocol' } }
    }
    if (!input.apiKey.trim() && !supportsEnvironmentAuth(format)) {
      return { connectivity: { success: false, latencyMs: 0, error: 'Missing apiKey' } }
    }
    const target: ProbeTarget = {
      supportsNestedToolResultMedia: input.supportsNestedToolResultMedia,
      base: resolveModelApiBaseUrl(base, modelApiRule),
      apiKey: input.apiKey,
      format,
      authStrategy,
      networkSettings,
      requestCompatibility: input.requestCompatibility,
      upstreamHeaders,
    }
    const reasoning = resolveProbeReasoning(modelId, format, presetId)
    const probeRequest = (answerTokens: number): AnthropicRequest => ({
      model: modelId,
      max_tokens: answerTokens + (reasoning?.thinking.budget_tokens ?? 0),
      messages: [{ role: 'user', content: PROBE_PROMPT }],
      ...reasoning,
    })

    // ── Step 1: Basic connectivity ───────────────────────────
    // Directly call the upstream API to verify URL, key, and model.
    const step1 = await this.testConnectivity(target, probeRequest(16))

    // If connectivity failed, no point running step 2
    if (!step1.success) {
      return { connectivity: step1 }
    }

    if (!providerNeedsProxy(providerFormat, input.supportsNestedToolResultMedia)) {
      return { connectivity: step1 }
    }

    // ── Step 2: Full proxy pipeline ──────────────────────────
    // Anthropic request → transform → upstream → transform back → validate
    const step2 = await this.testProxyPipeline(
      target,
      probeRequest(64),
      shouldHoistNestedToolResultMedia({
        providerApiFormat: providerFormat,
        resolvedApiFormat: format,
        supportsNestedToolResultMedia: input.supportsNestedToolResultMedia,
      }),
    )

    return { connectivity: step1, proxy: step2 }
  }

  /** Step 1: Direct upstream call to verify connectivity, auth, and model. */
  private async testConnectivity(
    target: ProbeTarget,
    request: AnthropicRequest,
  ): Promise<ProviderTestStepResult> {
    if (isCloudProbeTarget(target)) return probeCloudProvider(target, request, 'connectivity')
    const start = Date.now()
    const { format, requestCompatibility } = target
    const modelId = request.model
    let httpStatus: number | undefined
    try {
      const body = buildDirectProbeBody(request, format, requestCompatibility)
      const post = createProbeSender(target)
      const response = await post(body)
      httpStatus = response.status
      const resBody = await response.json().catch((error: unknown) => {
        if (error instanceof SyntaxError) return null
        throw error
      }) as Record<string, unknown> | null
      const latencyMs = Date.now() - start
      const upstreamError = resBody?.error
      if (!response.ok || (upstreamError && typeof upstreamError === 'object')) {
        const message = (upstreamError as Record<string, unknown> | undefined)?.message
        const fallback = response.ok ? 'Error in response body' : `HTTP ${httpStatus}`
        const error = typeof message === 'string' && message ? redactProbeError(message, target.apiKey) : fallback
        return { success: false, latencyMs, error, modelUsed: modelId, httpStatus }
      }

      // Validate response structure
      const valid = validateResponseBody(resBody, format)
      if (valid.ok === false) {
        return { success: false, latencyMs, error: valid.error, modelUsed: modelId, httpStatus }
      }

      return { success: true, latencyMs, modelUsed: valid.model || modelId, httpStatus }
    } catch (err: unknown) {
      const error = describeProbeFailure(err, target, 'Request')
      return { success: false, latencyMs: Date.now() - start, error, modelUsed: modelId, httpStatus }
    }
  }

  /** Step 2: Full proxy pipeline — Anthropic → transform → upstream → transform back → validate. */
  private async testProxyPipeline(
    target: ProbeTarget,
    anthropicReq: AnthropicRequest,
    hoistNestedMedia: boolean,
  ): Promise<ProviderTestStepResult> {
    if (isCloudProbeTarget(target)) return probeCloudProvider(target, anthropicReq, 'proxy')
    const start = Date.now()
    const { format, requestCompatibility } = target
    const modelId = anthropicReq.model
    let httpStatus: number | undefined
    try {
      let transformedBody: unknown
      if (format === 'openai_chat') {
        transformedBody = anthropicToOpenaiChat(anthropicReq, { requestCompatibility, budgetSource: 'explicit' })
      } else if (format === 'openai_responses') {
        transformedBody = anthropicToOpenaiResponses(anthropicReq, { requestCompatibility, budgetSource: 'explicit' })
      } else {
        transformedBody = hoistNestedMedia ? hoistToolResultMediaForCompatibility(anthropicReq) : anthropicReq
      }
      const post = createProbeSender(target)
      const response = await post(transformedBody)
      httpStatus = response.status

      if (!response.ok) {
        const errText = redactProbeError(await response.text(), target.apiKey)
        const latencyMs = Date.now() - start
        return { success: false, latencyMs, modelUsed: modelId, httpStatus,
          error: `Upstream HTTP ${httpStatus}: ${errText.slice(0, 200)}` }
      }

      // Transform response back to Anthropic format
      const responseBody = await response.json()
      const anthropicRes = format === 'openai_chat'
        ? openaiChatToAnthropic(responseBody, modelId)
        : format === 'openai_responses'
          ? openaiResponsesToAnthropic(responseBody, modelId)
          : responseBody

      const latencyMs = Date.now() - start

      // Validate the final Anthropic response
      if (anthropicRes.type !== 'message' || !Array.isArray(anthropicRes.content)) {
        return { success: false, latencyMs, modelUsed: modelId,
          error: 'Proxy transform produced invalid Anthropic response' }
      }

      return { success: true, latencyMs, modelUsed: anthropicRes.model || modelId, httpStatus: response.status }
    } catch (err: unknown) {
      const error = describeProbeFailure(err, target, 'Proxy pipeline')
      return { success: false, latencyMs: Date.now() - start, error, modelUsed: modelId, httpStatus }
    }
  }
}

// ─── Helpers ───────────────────────────────────────────────

/**
 * A connectivity probe is not part of a conversation, but gateways that bind the
 * wire format to the path (OpenCode Go) reject a request carrying no session id.
 * Probes get a fresh one so the test sends the same header shape production does.
 */
function connectivityProbeSessionId(): string {
  const random = globalThis.crypto?.randomUUID?.()
  return random ? `agentmates-probe-${random}` : 'agentmates-probe'
}

const PROBE_PROMPT = 'Say "ok" and nothing else.'

type ProbeTarget = {
  base: string
  apiKey: string
  format: ModelApiFormat
  supportsNestedToolResultMedia?: boolean
  authStrategy: ProviderAuthStrategy
  networkSettings: NetworkSettings
  requestCompatibility?: RequestCompatibility
  upstreamHeaders: Record<string, string>
}

// Providers can echo a bare key without an auth header. Mask it before truncation
// and before the result reaches either the client or provider_test_failed.
function redactProbeError(message: string, apiKey: string): string {
  const key = apiKey.trim()
  return redactDiagnosticText(key ? message.replaceAll(key, '[REDACTED]') : message)
}

function describeProbeFailure(error: unknown, target: ProbeTarget, step: 'Request' | 'Proxy pipeline'): string {
  if ((error instanceof DOMException || error instanceof Error) && error.name === 'TimeoutError') {
    return `${step} timed out (${Math.round(target.networkSettings.aiRequestTimeoutMs / 1000)}s)`
  }
  return redactProbeError(error instanceof Error ? error.message : String(error), target.apiKey)
}

function resolveProbeReasoning(modelId: string, format: ModelApiFormat, presetId: string) {
  // Only the resolved Messages route needs Anthropic thinking parameters.
  if (format !== 'anthropic') return
  const profile = resolveModelReasoningProfile(
    modelId,
    format,
    undefined,
    getPresetReasoningProviderKind(presetId),
  )
  if (!profile?.claudeCodeCapabilities.split(',').includes('required_thinking')) return

  // Manual thinking needs at least 1024 tokens in addition to the short answer.
  const effort = profile.defaultReasoningEffort
  return {
    thinking: { type: 'enabled', budget_tokens: 1024 },
    ...(effort && { output_config: { effort } }),
  }
}

function buildDirectProbeBody(
  request: AnthropicRequest,
  format: ModelApiFormat,
  requestCompatibility?: RequestCompatibility,
): Record<string, unknown> {
  if (format === 'anthropic') return request
  const { outputBudget, serviceTier } = resolveRequestCompatibility(request, {
    protocol: format,
    requestCompatibility,
    budgetSource: 'explicit',
  })
  const budget = outputBudget.field === 'omit' ? undefined : outputBudget.effective
  const budgetParams = {
    ...(budget !== undefined && { [outputBudget.field]: budget }),
    ...(serviceTier && { service_tier: serviceTier }),
  }
  if (format === 'openai_chat') {
    return { model: request.model, ...budgetParams, stream: false, messages: request.messages }
  }
  return { model: request.model, ...budgetParams, input: [{ type: 'message', role: 'user', content: PROBE_PROMPT }] }
}

/** Direct and transformed probes share the route, credentials and timeout policy. */
function createProbeSender(target: ProbeTarget) {
  const { base, apiKey, format, authStrategy, networkSettings, upstreamHeaders } = target
  const headers = applyUpstreamHeaders<Record<string, string>>({}, upstreamHeaders)
  headers['Content-Type'] = 'application/json'
  let url: string
  if (format === 'anthropic') {
    url = `${normalizeAnthropicBaseUrl(base)}/v1/messages`
    headers['anthropic-version'] = '2023-06-01'
    Object.assign(headers, buildAnthropicAuthHeaders(apiKey, authStrategy))
  } else {
    url = buildOpenaiEndpoint(base, format === 'openai_chat' ? 'chat/completions' : 'responses')
    headers.Authorization = `Bearer ${apiKey}`
  }
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)
  return (payload: unknown) => fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(networkSettings.aiRequestTimeoutMs),
    ...proxyOptions,
  })
}

function buildAnthropicAuthHeaders(apiKey: string, authStrategy: ProviderAuthStrategy): Record<string, string> {
  switch (authStrategy) {
    case 'api_key':
      return { 'x-api-key': apiKey }
    case 'auth_token':
    case 'auth_token_empty_api_key':
      return { Authorization: `Bearer ${apiKey}` }
    case 'dual_same_token':
      return { 'x-api-key': apiKey, Authorization: `Bearer ${apiKey}` }
    case 'dual_dummy':
      return { 'x-api-key': 'dummy', Authorization: 'Bearer dummy' }
  }
}

function validateResponseBody(
  body: Record<string, unknown> | null,
  format: ModelApiFormat,
): { ok: true; model?: string } | { ok: false; error: string } {
  if (!body) return { ok: false, error: 'Empty response — not a valid API endpoint' }

  if (format === 'openai_chat') {
    if (!Array.isArray(body.choices) || body.choices.length === 0) {
      return { ok: false, error: 'Response missing choices — not a valid Chat Completions endpoint' }
    }
    return { ok: true, model: (body.model as string) || undefined }
  }
  if (format === 'openai_responses') {
    if (!Array.isArray(body.output)) {
      return { ok: false, error: 'Response missing output — not a valid Responses API endpoint' }
    }
    return { ok: true, model: (body.model as string) || undefined }
  }
  // anthropic
  if (body.type !== 'message' || !Array.isArray(body.content)) {
    return { ok: false, error: 'Not a valid Anthropic Messages endpoint' }
  }
  return { ok: true, model: (body.model as string) || undefined }
}
