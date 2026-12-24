// desktop/src/api/providers.ts

import { api } from './client'
import type {
  SavedProvider,
  CreateProviderInput,
  UpdateProviderInput,
  TestProviderConfigInput,
  ProviderTestResult,
  CcSwitchScanResult,
  CcSwitchImportResult,
  ProviderModelsInput,
  ProviderModelsResult,
  ProviderQuota,
  QuotaProviderId,
  ModelMapping,
  MagpieState,
  OpenMagpieResult,
} from '../types/provider'
import { LEGACY_PERSISTED_TAGS } from '../../../src/shared/brandCompatibility'

type ProvidersResponse = { providers: SavedProvider[]; activeId: string | null }
type ProvidersListResponse = ProvidersResponse & {
  providerOrder?: string[]
  /** Saved alias mapping of the built-in DeepSeek account provider. */
  deepSeekAccountModels?: ModelMapping
}
type ProvidersReorderResponse = { providers: SavedProvider[]; providerOrder?: string[] }
type ProviderResponse = { provider: SavedProvider }
type TestResultResponse = { result: ProviderTestResult }
type OfficialProviderModelsResponse = { models: ModelMapping }
type AuthStatusResponse = {
  hasAuth: boolean
  source: 'agentmates-provider' | typeof LEGACY_PERSISTED_TAGS.providerSource | 'claude-oauth' | 'openai-oauth' | 'grok-oauth' | 'deepseek-oauth' | 'echoflowsihub-app-oauth' | 'echoflow-main-free' | 'original-settings' | 'env' | 'none'
  activeProvider?: string
}

export const providersApi = {
  list() {
    return api.get<ProvidersListResponse>('/api/providers')
  },

  /**
   * Without `providerId` the server judges the global default provider; with
   * one (a saved provider id or a built-in id such as `claude-official`) it
   * judges only that provider's credentials.
   */
  authStatus(providerId?: string) {
    const query = providerId ? `?providerId=${encodeURIComponent(providerId)}` : ''
    return api.get<AuthStatusResponse>(`/api/providers/auth-status${query}`)
  },

  getSettings() {
    return api.get<Record<string, unknown>>('/api/providers/settings')
  },

  updateSettings(settings: Record<string, unknown>) {
    return api.put<{ ok: true }>('/api/providers/settings', settings)
  },

  create(input: CreateProviderInput) {
    return api.post<ProviderResponse>('/api/providers', input)
  },

  update(id: string, input: UpdateProviderInput) {
    return api.put<ProviderResponse>(`/api/providers/${id}`, input)
  },

  delete(id: string) {
    return api.delete<{ ok: true }>(`/api/providers/${id}`)
  },

  activate(id: string) {
    return api.post<{ ok: true }>(`/api/providers/${id}/activate`)
  },

  activateOfficial() {
    return api.post<{ ok: true }>('/api/providers/official')
  },

  quota(id: QuotaProviderId, refresh = false) {
    return api.get<ProviderQuota>(`/api/providers/${id}/quota${refresh ? '?refresh=1' : ''}`)
  },

  getOfficialModels(id: string) {
    return api.get<OfficialProviderModelsResponse>(`/api/providers/${id}/models`)
  },

  updateOfficialModels(id: string, models: ModelMapping) {
    return api.put<OfficialProviderModelsResponse>(`/api/providers/${id}/models`, { models })
  },

  reorder(orderedIds: string[]) {
    return api.put<ProvidersReorderResponse>('/api/providers/reorder', { orderedIds })
  },

  test(id: string, overrides?: { modelId?: string }) {
    return api.post<TestResultResponse>(`/api/providers/${id}/test`, overrides)
  },

  testConfig(input: TestProviderConfigInput) {
    return api.post<TestResultResponse>('/api/providers/test', input)
  },

  scanCcSwitch() {
    return api.get<CcSwitchScanResult>('/api/providers/cc-switch/scan')
  },

  /** The local Magpie gateway and its catalog; `refresh` skips the server's short cache. */
  magpie(refresh = false, providerId?: string) {
    const query = new URLSearchParams()
    if (refresh) query.set('refresh', '1')
    if (providerId) query.set('providerId', providerId)
    return api.get<MagpieState>('/api/providers/magpie' + (query.size ? '?' + query : ''))
  },

  openMagpie() {
    return api.post<OpenMagpieResult>('/api/providers/magpie/open')
  },

  importCcSwitch(sourceIds: string[]) {
    return api.post<CcSwitchImportResult>('/api/providers/cc-switch/import', { sourceIds })
  },

  /**
   * Upstream failures are reported as HTTP 200 with `ok: false`, so this only
   * rejects when our own server is unreachable.
   */
  fetchModels(input: ProviderModelsInput) {
    return api.post<ProviderModelsResult>('/api/providers/models', input)
  },
}
