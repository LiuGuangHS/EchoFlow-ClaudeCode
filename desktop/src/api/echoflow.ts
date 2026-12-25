import { api } from './client'
import type {
  ApiFormat,
  CreateProviderInput,
  ProviderModelsResult,
  ProviderTestResult,
  SavedProvider,
  TestProviderConfigInput,
} from '../types/provider'

export type EchoFlowEndpoint = 'main' | 'dedicated'

export const ECHOFLOW_BASE_URLS: Record<EchoFlowEndpoint, string> = {
  main: 'https://api.echoflowai.cc',
  dedicated: 'https://expapi.echoflowai.cc',
}

export interface EchoFlowTokenOption {
  id: string
  name: string
  keyPreview: string
  hasKey?: boolean
  status?: string
  group?: string
  groupIds?: number[]
  routingPriority?: string
  automatic?: boolean
  remainQuota?: number
  unlimitedQuota?: boolean
  remainQuotaText?: string
}

export interface EchoFlowAccount {
  userId: string
  balance?: number
  currencySymbol?: string
  currencyTokens?: boolean
  userGroup?: string
  username?: string
  tokens?: EchoFlowTokenOption[]
  refreshedAt?: number
  endpoint?: EchoFlowEndpoint
  /** False when the stored credential is a session this process no longer holds. */
  live?: boolean
}

export type EchoFlowFreeTierStatus = {
  signedIn: boolean
  ready: boolean
  enabled: boolean
  expiresAt?: number
  freeModels: string[]
  /** Kept for compatibility with older local state; the free model list is authoritative. */
  chatFreeModels: string[]
  perMinute?: number
  perDay?: number
  usedToday?: number
  remainingToday?: number
  resetAt?: number
  message?: string
}

export type EchoFlowTokenSource = {
  endpoint: EchoFlowEndpoint
  tokenId: string
  userId?: string
  tokenName: string
  keyPreview: string
  remainQuota?: number
  unlimitedQuota?: boolean
  remainQuotaText?: string
}

export type EchoFlowProviderCreateInput = Omit<CreateProviderInput, 'presetId' | 'apiKey'> & EchoFlowTokenSource
export type EchoFlowProviderTestInput = Omit<TestProviderConfigInput, 'apiKey'> & Pick<EchoFlowTokenSource, 'endpoint' | 'tokenId' | 'userId'>
export type EchoFlowProviderModelsInput = Pick<EchoFlowTokenSource, 'endpoint' | 'tokenId' | 'userId'>

type EchoFlowTokenSelectionResponse =
  | { token: Pick<EchoFlowTokenOption, 'id' | 'name' | 'keyPreview'> }
  | { provider: { id: string } }

export type EchoFlowSiHubStatus =
  | { loggedIn: false }
  | { loggedIn: true; subject: string; bindingId?: string; name?: string; expiresAt: number }

export type EchoFlowChannelSource =
  | { kind: 'account'; endpoint: EchoFlowEndpoint; userId: string; id: string }
  | { kind: 'personal'; id: string }
  | { kind: 'oauth'; subject: string; bindingId: string }
export type EchoFlowCatalog = {
  models: { id: string; protocol?: string }[]
  group?: string
  id?: string
}

export type EchoFlowAccountGroup = {
  id?: number | string
  name: string
  label?: string
  ratio?: number
  description?: string
  available?: boolean
}

export type EchoFlowDesktopAuthStatus = {
  status: 'pending' | 'authorized' | 'failed' | 'expired' | 'cancelled'
  account?: EchoFlowAccount
  message?: string
}

export type EchoFlowSiHubBrowserAuthStart = {
  state: string
  authorizeUrl: string
  redirectUri: string
  expiresAt: number
}

export type EchoFlowSiHubBrowserAuthResult =
  | { ok: true }
  | { pending: true; syncFailed: true }
type PersonalKeyChange =
  | { action: 'add'; name: string; key: string }
  | { action: 'rename'; id: string; name: string }
  | { action: 'remove'; id: string }

export const echoflowApi = {
  personalKeys: () => api.get<{ keys: EchoFlowTokenOption[] }>('/api/echoflow/personal-keys'),
  changePersonalKey: (change: PersonalKeyChange) =>
    api.post<{ key: EchoFlowTokenOption }>('/api/echoflow/personal-keys', change),
  channel: (source: EchoFlowChannelSource, selection?: { model: string; apiFormat?: ApiFormat; group?: string }) =>
    source.kind === 'oauth'
      ? api.post<EchoFlowCatalog>('/api/echoflowsihub-app-oauth/models', {
          subject: source.subject, bindingId: source.bindingId, model: selection?.model,
        })
      : api.post<EchoFlowCatalog>('/api/echoflow/channel', { source, ...selection }),
  echoflowsihubStatus: () => api.get<EchoFlowSiHubStatus>('/api/echoflowsihub-app-oauth'),
  echoflowsihubSync: (subject: string, bindingId: string) =>
    api.post<EchoFlowCatalog>('/api/echoflowsihub-app-oauth/models', { subject, bindingId, sync: true }),
  echoflowsihubLogout: () => api.delete<{ revoked: boolean }>('/api/echoflowsihub-app-oauth'),
  echoflowsihubBrowserStart: () =>
    api.post<EchoFlowSiHubBrowserAuthStart>('/api/echoflowsihub-app-oauth/browser-start', {}),
  echoflowsihubBrowserCallback: (callback: string) =>
    api.post<EchoFlowSiHubBrowserAuthResult>('/api/echoflowsihub-app-oauth/callback', { callback }),
  echoflowsihubBrowserCancel: (state: string) =>
    api.post<{ ok: true }>('/api/echoflowsihub-app-oauth/cancel', { state }),
  getAccounts: () => api.get<{
    account: EchoFlowAccount | null
    accounts: Record<EchoFlowEndpoint, EchoFlowAccount | null>
  }>('/api/echoflow'),
  bindAccount: (endpoint: EchoFlowEndpoint, userId: string, managementToken: string) =>
    api.post<{ account: EchoFlowAccount }>('/api/echoflow/account', { userId, managementToken, endpoint }),
  refreshAccount: (endpoint: EchoFlowEndpoint) =>
    api.put<{ account: EchoFlowAccount }>('/api/echoflow/account', { endpoint }),
  updateEndpoint: (endpoint: EchoFlowEndpoint) =>
    api.patch<{ account: EchoFlowAccount }>('/api/echoflow/account', { endpoint }),
  selectToken: (endpoint: EchoFlowEndpoint, tokenId: string, providerId?: string) =>
    api.post<EchoFlowTokenSelectionResponse>('/api/echoflow/select-token', { endpoint, tokenId, ...(providerId ? { providerId } : {}) }),
  getTokenKey: (endpoint: EchoFlowEndpoint, tokenId: string) =>
    api.post<{ token: { id: string; name: string; key: string } }>('/api/echoflow/token', { endpoint, tokenId }),
  createToken: (endpoint: EchoFlowEndpoint, name?: string) =>
    api.post<{ account: EchoFlowAccount }>('/api/echoflow/create-token', { endpoint, ...(name ? { name } : {}) }),
  freeTier: (force = false) =>
    api.get<{ status: EchoFlowFreeTierStatus }>(`/api/echoflow/free-tier${force ? '?refresh=1' : ''}`),
  createFreeProvider: (input: { tokenId?: string; model?: string; name?: string } = {}) =>
    api.post<{ provider: SavedProvider }>('/api/echoflow/free-provider', input),
  resetTokenKey: (tokenId: string) =>
    api.post<{ token: Pick<EchoFlowTokenOption, 'id' | 'name' | 'keyPreview'> }>('/api/echoflow/reset-token-key', { endpoint: 'main', tokenId }),
  bindTokenKey: (endpoint: EchoFlowEndpoint, tokenId: string, key: string) =>
    api.post<{ token: EchoFlowTokenOption }>('/api/echoflow/bind-token-key', { endpoint, tokenId, key }),
  updateTokens: (input: {
    ids: string[]
    updateFields: string[]
    fields: { name?: string; groupIds?: number[]; routingPriority?: string; unlimitedQuota?: boolean }
  }) => api.put<{ tokens: EchoFlowTokenOption[] }>('/api/echoflow/update-tokens', { endpoint: 'main', ...input }),
  listGroups: (endpoint: EchoFlowEndpoint = 'main') =>
    api.get<{ groups: EchoFlowAccountGroup[]; ratios?: Record<string, number> }>(`/api/echoflow/groups?endpoint=${endpoint}`),
  tokenUsage: () =>
    api.get<{ usage: Record<string, number>; tokenUsage: Record<string, number> }>('/api/echoflow/token-usage'),
  startDesktopAuth: () =>
    api.post<{ attemptId: string; authUrl: string; expiresAt: number }>('/api/echoflow/desktop-auth-start', {}),
  desktopAuthStatus: (attemptId: string) =>
    api.get<EchoFlowDesktopAuthStatus>(`/api/echoflow/desktop-auth-status?attemptId=${encodeURIComponent(attemptId)}`),
  cancelDesktopAuth: (attemptId: string) =>
    api.post<EchoFlowDesktopAuthStatus>('/api/echoflow/desktop-auth-cancel', { attemptId }),
  createProviderFromToken: (input: EchoFlowProviderCreateInput) =>
    api.post<{ provider: SavedProvider }>('/api/echoflow/provider', input),
  testProviderFromToken: (input: EchoFlowProviderTestInput) =>
    api.post<{ result: ProviderTestResult }>('/api/echoflow/test-provider', input),
  fetchModelsFromToken: (input: EchoFlowProviderModelsInput) =>
    api.post<ProviderModelsResult>('/api/echoflow/models', input),
  disconnectAccount: (endpoint: EchoFlowEndpoint) =>
    api.delete<{ ok: true }>('/api/echoflow/account', { endpoint }),
}
