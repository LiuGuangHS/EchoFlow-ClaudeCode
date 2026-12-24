// A base whose last segment is already an API version (OpenAI-style /v1, Volcengine
// Ark's /api/v3, Zhipu's /api/paas/v4) serves the endpoints directly under it, the
// way OpenAI SDK clients treat base_url. Only bare gateway roots get the
// conventional /v1. Matches the /models probe rule in providerModelCatalog.
const VERSIONED_BASE_RE = /\/v\d+$/

export function isAzureOpenAIEndpoint(baseUrl: string): boolean {
  const { hostname } = new URL(baseUrl)
  return /\.(?:openai|services\.ai|cognitiveservices)\.azure\.(?:com|cn|us)$/i.test(hostname)
}

export function buildOpenaiEndpoint(
  baseUrl: string,
  endpoint: 'chat/completions' | 'responses',
  options: { forceAzure?: boolean; modelId?: string } = {},
): string {
  const url = new URL(baseUrl)
  url.hash = ''
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses)$/i, '')
  if (options.forceAzure || isAzureOpenAIEndpoint(baseUrl)) {
    const deployment = path.match(/\/deployments\/([^/]+)$/i)
    const root = path.replace(/\/deployments(?:\/[^/]+)?$/i, '').replace(/\/v1$/i, '').replace(/\/openai$/i, '') + '/openai'
    // Azure classic scopes Chat to a deployment, but scopes Responses to the resource.
    if (deployment || /\/deployments$/i.test(path) || (url.searchParams.has('api-version') && !/\/v1$/i.test(path))) {
      if (!url.searchParams.get('api-version')) url.searchParams.set('api-version', '2024-10-21')
      const name = deployment?.[1] ?? encodeURIComponent(options.modelId?.trim() ?? '')
      if (endpoint === 'chat/completions' && (!name || name === '.' || name === '..')) {
        throw new Error('Azure Chat requires a deployment name')
      }
      url.pathname = endpoint === 'responses' ? root + '/responses' : root + '/deployments/' + name + '/chat/completions'
    } else {
      url.pathname = root + '/v1/' + endpoint
    }
  } else {
    url.pathname = (VERSIONED_BASE_RE.test(path) ? path : path + '/v1') + '/' + endpoint
  }
  return url.toString()
}
