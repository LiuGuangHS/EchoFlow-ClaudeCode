import type { ApiFormat, ProviderAuthStrategy } from '../types/provider.js'
import { buildBedrockRequestHeaders, buildOpenaiAuthHeaders, resolveVertexAuthHeaders } from './cloudAuth.js'
import { extractBedrockRegion } from './bedrockEndpoint.js'
import { isVertexEndpointUrl, normalizeGeminiModelName } from './geminiEndpoint.js'
import { isAzureOpenAIEndpoint } from './openaiEndpoint.js'

export function catalogProtocol(base: string, format?: ApiFormat) {
  if (format === 'google_vertex' || (format === 'gemini' && isVertexEndpointUrl(base))) return 'google_vertex'
  if (format === 'azure_openai' ||
    ((format === 'openai_chat' || format === 'openai_responses') && isAzureOpenAIEndpoint(base))) return 'azure_openai'
  if (format === 'gemini' || format === 'bedrock_converse') return format
}

type Protocol = ReturnType<typeof catalogProtocol>

/** Derive discovery paths from the original authority, never an upstream-supplied URL. */
export function cloudCatalogEndpoints(base: string, protocol: NonNullable<Protocol>, fullUrl?: boolean): string[] {
  const url = new URL(base)
  const path = url.pathname.replace(/\/+$/, '')
  const at = (pathname: string) => url.origin + pathname
  let candidates: string[]
  switch (protocol) {
    case 'bedrock_converse': {
      const root = path.replace(/\/(?:model\/.*|foundation-models|v1\/models)$/i, '')
      const official = extractBedrockRegion(base)
      if (official) url.hostname = url.hostname.replace(/bedrock-runtime(?=[.-])/, 'bedrock')
      candidates = [at(root + '/foundation-models')]
      if (!official) candidates.push(at(root + '/v1/models'))
      break
    }
    case 'google_vertex': {
      const root = path.replace(/\/models(?:\/.*)?$/i, '')
      const publisher = /\/publishers\/([^/]+)/i.exec(root)?.[1] ?? 'google'
      const prefix = root.replace(/\/(?:v\d+(?:beta\d*)?|projects|publishers)(?:\/.*)?$/i, '')
      const scoped = root.includes('/publishers/') ? root
        : (/\/(?:v\d+(?:beta\d*)?|locations\/[^/]+)$/.test(root) ? root : root + '/v1') + '/publishers/' + publisher
      candidates = [at(prefix + '/v1beta1/publishers/' + publisher + '/models'), at(scoped + '/models')]
      break
    }
    case 'gemini': {
      const root = path.replace(/\/models(?:\/.*)?$/i, '')
      candidates = /\/v\d+(?:(?:beta|alpha)\d*)?$/i.test(root) || root !== path
        ? [at(root + '/models')]
        : [at(root + '/v1beta/models'), at(root + '/v1/models')]
      break
    }
    case 'azure_openai': {
      const clean = path.replace(/\/(?:deployments(?:\/.*)?|chat\/completions|responses|models)$/i, '')
      const root = clean.replace(/\/v1$/i, '').replace(/\/openai$/i, '') + '/openai'
      const version = url.searchParams.get('api-version')
      const classic = at(root + '/models?api-version=' + encodeURIComponent(version || '2024-10-21'))
      const modern = at(root + '/v1/models')
      if (/\/v1$/i.test(clean)) candidates = [modern]
      else if (version || /\/deployments(?:\/|$)/i.test(path)) candidates = [classic]
      else candidates = [modern, classic]
      break
    }
  }
  return fullUrl ? candidates.slice(0, 1) : [...new Set(candidates)]
}

export async function catalogHeaders(
  protocol: Protocol,
  base: string,
  endpoint: string,
  apiKey: string,
  strategy?: ProviderAuthStrategy,
): Promise<Record<string, string>> {
  const headers = { Accept: 'application/json' }
  switch (protocol) {
    case 'bedrock_converse':
      return buildBedrockRequestHeaders({ method: 'GET', url: endpoint, rawCredential: apiKey, body: '', baseHeaders: headers })
    case 'google_vertex': {
      const target = new URL(base).origin === new URL(endpoint).origin ? base : endpoint
      return { ...headers, ...await resolveVertexAuthHeaders(apiKey, strategy, target) }
    }
    case 'gemini':
      return { ...headers, 'x-goog-api-key': apiKey }
    case 'azure_openai':
      return { ...headers, ...buildOpenaiAuthHeaders({ url: endpoint, forceAzure: true, apiKey }) }
    default:
      return { ...headers, Authorization: 'Bearer ' + apiKey }
  }
}

export function cloudCatalogRows(entries: unknown[], protocol: Protocol): unknown[] {
  if (!protocol) return entries
  const rows: unknown[] = []
  for (const entry of entries) {
    if (typeof entry === 'string') {
      rows.push(protocol === 'gemini' || protocol === 'google_vertex' ? normalizeGeminiModelName(entry) : entry)
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    if (protocol === 'google_vertex' || protocol === 'gemini') {
      const methods = row.supportedGenerationMethods
      if (Array.isArray(methods) && !methods.some(method => method === 'generateContent' || method === 'streamGenerateContent')) continue
      const id = row.name ?? row.id
      if (typeof id === 'string') rows.push({ ...row, id: normalizeGeminiModelName(id) })
    } else if (protocol === 'bedrock_converse' && row.modelId) {
      if (Array.isArray(row.outputModalities) && !row.outputModalities.includes('TEXT')) continue
      rows.push({ id: row.modelId, ownedBy: row.providerName })
    } else {
      rows.push(row)
    }
  }
  return rows
}
