import { RequestCompatibilityError } from './transform/requestCompatibility.js'

const vertexHost = /^(?:[a-z0-9-]+-)?aiplatform(?:\.[a-z0-9-]+\.rep)?\.googleapis\.com$/i
const publisherPath = /\/publishers\/([^/]+)(?:\/|$)/i

export function isVertexEndpointUrl(base: string): boolean {
  return vertexHost.test(new URL(base).hostname)
}

export function normalizeGeminiModelName(name: string): string {
  return name.trim().replace(/^(?:publishers\/[^/]+\/)?models\//i, '')
}

export function isVertexAnthropicTarget(base: string, model: string): boolean {
  const publisher = publisherPath.exec(new URL(base).pathname)?.[1] ?? publisherPath.exec('/' + model.trim())?.[1]
  if (publisher) return publisher.toLowerCase() === 'anthropic'
  return /^claude(?:-|$)/i.test(normalizeGeminiModelName(model))
}

function modelEndpoint(base: string, model: string, publisher?: 'google' | 'anthropic'): URL {
  const url = new URL(base)
  url.hash = ''
  const parts = normalizeGeminiModelName(model).split('/')
  if (parts.some(part => !part || part === '.' || part === '..')) {
    throw new RequestCompatibilityError('Invalid Google model path')
  }
  let path = url.pathname.replace(/\/+$/, '').replace(/\/models(?:\/.*)?$/i, '')
  if (publisher) {
    if (!publisherPath.test(path)) {
      if (!/\/(?:v\d+(?:(?:beta|alpha)\d*)?|locations\/[^/]+)$/i.test(path)) path += '/v1'
      path += '/publishers/' + publisher
    }
  } else if (!/\/v\d+(?:(?:beta|alpha)\d*)?$/i.test(path) && !/\/models(?:\/|$)/i.test(url.pathname)) {
    path += '/v1beta'
  }
  url.pathname = path + '/models/' + parts.map(encodeURIComponent).join('/')
  if (url.searchParams.get('alt')?.toLowerCase() === 'sse') url.searchParams.delete('alt')
  return url
}

export function buildGeminiEndpoint(base: string, model: string, stream: boolean, options: { isVertex?: boolean } = {}): string {
  const vertex = options.isVertex || isVertexEndpointUrl(base) || /\/(?:publishers|locations)\//i.test(new URL(base).pathname)
  const url = modelEndpoint(base, model, vertex ? 'google' : undefined)
  url.pathname += stream ? ':streamGenerateContent' : ':generateContent'
  if (stream) url.searchParams.set('alt', 'sse')
  return url.toString()
}

export function buildVertexAnthropicEndpoint(base: string, model: string, stream: boolean): string {
  const url = modelEndpoint(base, model, 'anthropic')
  url.pathname += stream ? ':streamRawPredict' : ':rawPredict'
  return url.toString()
}
