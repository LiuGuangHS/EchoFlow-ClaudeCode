import { RequestCompatibilityError } from './transform/requestCompatibility.js'

export function extractBedrockRegion(base: string, fallback?: string): string | undefined {
  const host = new URL(base).hostname
  return /(?:^|\.)bedrock(?:-runtime)?(?:-fips)?\.([a-z0-9-]+)\.(?:amazonaws\.com(?:\.cn)?|api\.aws)$/.exec(host)?.[1] ?? fallback
}

export function buildBedrockConverseEndpoint(base: string, model: string, stream: boolean): string {
  const url = new URL(base)
  url.hash = ''
  const prefix = url.pathname.replace(/\/+$/, '').replace(/\/model(?:\/.*)?$/i, '')
  if (!model.trim() || model === '.' || model === '..') throw new RequestCompatibilityError('Invalid Bedrock model ID')
  url.pathname = prefix + '/model/' + encodeURIComponent(model) + (stream ? '/converse-stream' : '/converse')
  return url.toString()
}
