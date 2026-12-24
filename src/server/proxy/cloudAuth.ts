import type { ProviderAuthStrategy } from '../types/provider.js'
import { extractBedrockRegion } from './bedrockEndpoint.js'
import { isVertexEndpointUrl } from './geminiEndpoint.js'
import { isAzureOpenAIEndpoint } from './openaiEndpoint.js'

export class CloudAuthError extends Error {}

const bearer = /^Bearer\s+/i
const jwt = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/

function credentialFields(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {
    // JSON diagnostics may echo part of a private key.
  }
  throw new CloudAuthError('Invalid cloud credential JSON')
}

export function buildOpenaiAuthHeaders(input: {
  url: string
  apiKey: string
  forceAzure?: boolean
  authStrategy?: ProviderAuthStrategy
}): Record<string, string> {
  const key = input.apiKey.trim()
  const azure = input.forceAzure || isAzureOpenAIEndpoint(input.url)
  if (azure && !bearer.test(key) && !jwt.test(key)) return { 'api-key': key }
  return { Authorization: 'Bearer ' + key.replace(bearer, '') }
}

type GoogleIdentity =
  | { kind: 'adc' }
  | { kind: 'service_account'; credentials: { client_email: string; private_key: string; project_id?: string } }

type VertexCredential = GoogleIdentity | { kind: 'api_key'; apiKey: string } | { kind: 'bearer'; token: string }

export function parseVertexCredential(raw: string, strategy?: ProviderAuthStrategy, base?: string): VertexCredential {
  const key = raw.trim()
  if (!key || /^(?:gcloud-)?adc$/i.test(key)) return { kind: 'adc' }
  if (key.startsWith('{')) {
    const { client_email, private_key, project_id, type } = credentialFields(key)
    if ((type && type !== 'service_account') || typeof client_email !== 'string' || !client_email ||
        typeof private_key !== 'string' || !private_key) {
      throw new CloudAuthError('Vertex requires service account client_email and private_key')
    }
    return {
      kind: 'service_account',
      credentials: { client_email, private_key, ...(typeof project_id === 'string' && { project_id }) },
    }
  }
  if (bearer.test(key) || key.startsWith('ya29.') || jwt.test(key)) {
    return { kind: 'bearer', token: key.replace(bearer, '') }
  }
  const express = base && isVertexEndpointUrl(base) && !/\/projects\//i.test(new URL(base).pathname)
  if (strategy === 'api_key' || express || /^(?:AIza|AQ\.)/.test(key)) return { kind: 'api_key', apiKey: key }
  return { kind: 'bearer', token: key }
}

async function googleAccessToken(identity: GoogleIdentity): Promise<string> {
  const { GoogleAuth } = await import('google-auth-library')
  const auth = new GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    ...(identity.kind === 'service_account' && { credentials: identity.credentials }),
  })
  const token = await auth.getAccessToken()
  if (!token) throw new CloudAuthError('Vertex access token unavailable')
  return token
}

export async function resolveVertexAuthHeaders(
  raw: string,
  strategy?: ProviderAuthStrategy,
  base?: string,
  options: { getAccessToken?: (identity: GoogleIdentity) => Promise<string> } = {},
): Promise<Record<string, string>> {
  const credential = parseVertexCredential(raw, strategy, base)
  if (credential.kind === 'api_key') return { 'x-goog-api-key': credential.apiKey }
  if (credential.kind === 'bearer') return { Authorization: 'Bearer ' + credential.token }
  if (credential.kind === 'adc' && (!base || !isVertexEndpointUrl(base) || new URL(base).protocol !== 'https:')) {
    throw new CloudAuthError('Vertex environment authentication requires an official HTTPS endpoint')
  }
  try {
    const token = await (options.getAccessToken ?? googleAccessToken)(credential)
    if (token) return { Authorization: 'Bearer ' + token }
  } catch {
    // SDK errors can contain the complete OAuth exchange.
  }
  throw new CloudAuthError('Could not obtain a Google Vertex access token')
}

export function buildVertexServiceTierHeaders(tier: unknown): Record<string, string> {
  if (tier !== 'priority' && tier !== 'flex') return {}
  return { 'X-Vertex-AI-LLM-Request-Type': 'shared', 'X-Vertex-AI-LLM-Shared-Request-Type': tier }
}

type BedrockCredential =
  | { kind: 'bearer'; token: string }
  | { kind: 'sigv4'; credentials: { accessKeyId: string; secretAccessKey: string; sessionToken?: string; region?: string } }

export function parseBedrockCredential(raw: string, env: Record<string, string | undefined> = process.env): BedrockCredential {
  const key = raw.trim()
  let fields: Record<string, unknown>
  if (!key || key === 'aws-env') {
    if (env.AWS_BEARER_TOKEN_BEDROCK) return { kind: 'bearer', token: env.AWS_BEARER_TOKEN_BEDROCK }
    fields = {
      accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      sessionToken: env.AWS_SESSION_TOKEN, region: env.AWS_REGION || env.AWS_DEFAULT_REGION,
    }
  } else if (key.startsWith('{')) {
    fields = credentialFields(key)
  } else if (/^(?:AKIA|ASIA)/.test(key) || (!bearer.test(key) && key.includes(':'))) {
    const [accessKeyId, secretAccessKey, ...session] = key.split(':')
    fields = { accessKeyId, secretAccessKey, sessionToken: session.join(':') }
  } else {
    return { kind: 'bearer', token: key.replace(bearer, '') }
  }
  const { accessKeyId, secretAccessKey, sessionToken, region } = fields
  if (typeof accessKeyId !== 'string' || !accessKeyId || typeof secretAccessKey !== 'string' || !secretAccessKey ||
      (sessionToken != null && typeof sessionToken !== 'string') || (region != null && typeof region !== 'string')) {
    throw new CloudAuthError('AWS Bedrock credentials are missing or invalid')
  }
  return {
    kind: 'sigv4',
    credentials: {
      accessKeyId, secretAccessKey,
      ...(typeof sessionToken === 'string' && sessionToken && { sessionToken }),
      ...(typeof region === 'string' && region && { region }),
    },
  }
}

export async function buildBedrockRequestHeaders(input: {
  url: string
  method: string
  body: string
  rawCredential: string
  baseHeaders: Record<string, string>
  signingDate?: Date
}): Promise<Record<string, string>> {
  const url = new URL(input.url)
  const endpointRegion = extractBedrockRegion(input.url)
  const key = input.rawCredential.trim()
  if ((!key || key === 'aws-env') && (!endpointRegion || url.protocol !== 'https:')) {
    throw new CloudAuthError('Bedrock environment authentication requires an official HTTPS endpoint')
  }
  const credential = parseBedrockCredential(input.rawCredential)
  if (credential.kind === 'bearer') return { ...input.baseHeaders, Authorization: 'Bearer ' + credential.token }

  const region = endpointRegion || credential.credentials.region
  if (!region) throw new CloudAuthError('Specify an AWS region for Bedrock request signing')
  // Sign the serialized UTF-8 body and the encoded model path sent by fetch.
  const [{ SignatureV4 }, { Hash }] = await Promise.all([import('@smithy/signature-v4'), import('@smithy/hash-node')])
  const signer = new SignatureV4({
    credentials: credential.credentials, region, service: 'bedrock', sha256: Hash.bind(null, 'sha256'),
  })
  const query = Object.fromEntries(Array.from(new Set(url.searchParams.keys()), key => [key, url.searchParams.getAll(key)]))
  const signed = await signer.sign({
    method: input.method, hostname: url.hostname, protocol: url.protocol, path: url.pathname,
    query, headers: { ...input.baseHeaders, host: url.host }, body: input.body,
  }, { signingDate: input.signingDate })
  return signed.headers
}
