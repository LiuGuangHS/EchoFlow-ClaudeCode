import { api } from './client'

export type ConnectorCatalogItem = {
  slug: string
  name: string
  nameEn: string
  description: string
  descriptionEn: string
  icon?: string
  version?: string
}

export type ConnectorDetail = {
  slug: string
  name: string
  nameEn: string
  description: string
  descriptionEn: string
  mcpName: string
  transport: 'http' | 'stdio' | 'sse'
  authMode: 'none' | 'token' | 'oauth'
  requiresToken: boolean
  requiresOAuth: boolean
  tokenLabel?: string
  commandAvailable?: boolean
  previewConfig: Record<string, unknown>
  warnings: string[]
}

export type HomeScene = {
  id: number
  slug: string
  name: string
  nameEn: string
  prompts: Array<{ title: string; prompt: string; titleEn?: string; promptEn?: string }>
}

export type PlaybookItem = {
  id: number
  slug: string
  title: string
  titleEn: string
  description: string
  descriptionEn: string
  initPrompt: string
  initPromptEn: string
  cover?: string
  experts: Array<{ slug: string; name: string; nameEn: string }>
}

export type ConnectorInstallResult = {
  ok: boolean
  mcpName: string
  scope: 'user'
  warnings: string[]
}

export type PlaybookPrepareResult = {
  prompt: string
  referencePath: string
  artifactType: 'html'
}

export const mainStationExtApi = {
  listConnectors: () => api.get<{ items: ConnectorCatalogItem[]; stale: boolean }>('/api/main-station-ext/connectors'),
  getConnector: (slug: string) => api.get<ConnectorDetail>(`/api/main-station-ext/connectors/${encodeURIComponent(slug)}`),
  installConnector: (slug: string, input: { tokenValue?: string; nameOverride?: string } = {}) =>
    api.post<ConnectorInstallResult>(`/api/main-station-ext/connectors/${encodeURIComponent(slug)}/install`, input),
  listHomeScenes: () => api.get<{ scenes: HomeScene[]; stale: boolean }>('/api/main-station-ext/home-scenes'),
  listPlaybooks: (expertSlug?: string) =>
    api.get<{ items: PlaybookItem[]; stale: boolean }>(
      expertSlug ? `/api/main-station-ext/playbooks?expertSlug=${encodeURIComponent(expertSlug)}` : '/api/main-station-ext/playbooks',
    ),
  preparePlaybook: (id: string | number) =>
    api.post<PlaybookPrepareResult>(`/api/main-station-ext/playbooks/${encodeURIComponent(String(id))}/prepare`, {}),
}
