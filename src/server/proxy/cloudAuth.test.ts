import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  buildBedrockRequestHeaders, buildOpenaiAuthHeaders, buildVertexServiceTierHeaders,
  parseBedrockCredential, parseVertexCredential, resolveVertexAuthHeaders,
} from './cloudAuth.js'
import { buildGeminiEndpoint, isVertexAnthropicTarget, isVertexEndpointUrl } from './geminiEndpoint.js'
import { buildBedrockConverseEndpoint } from './bedrockEndpoint.js'

describe('cloud credentials are resolved only for their wire protocol', () => {
  test('Vertex Express Mode, auth tokens and explicit publishers override the custom preset default', async () => {
    const root = 'https://aiplatform.googleapis.com'
    const project = root + '/v1/projects/fixture/locations/global'
    for (const host of [root, 'https://eu-west1-aiplatform.googleapis.com', 'https://aiplatform.eu.rep.googleapis.com']) {
      expect(isVertexEndpointUrl(host)).toBe(true)
      expect(await resolveVertexAuthHeaders('opaque', 'auth_token', host)).toEqual({ 'x-goog-api-key': 'opaque' })
    }
    expect(isVertexEndpointUrl(root + '.invalid')).toBe(false)
    expect(isVertexAnthropicTarget(project + '/publishers/google', 'claude-test')).toBe(false)
    expect(isVertexAnthropicTarget(project, 'publishers/anthropic/models/custom')).toBe(true)
    expect(await resolveVertexAuthHeaders('AQ.fixture', 'auth_token', project)).toEqual({ 'x-goog-api-key': 'AQ.fixture' })
    expect(await resolveVertexAuthHeaders('opaque', 'auth_token', project)).toEqual({ Authorization: 'Bearer opaque' })
    expect(await resolveVertexAuthHeaders('Bearer explicit', 'api_key', root)).toEqual({ Authorization: 'Bearer explicit' })
    expect(buildVertexServiceTierHeaders('auto')).toEqual({})
    expect(buildVertexServiceTierHeaders('priority')).toMatchObject({ 'X-Vertex-AI-LLM-Shared-Request-Type': 'priority' })
    expect(buildGeminiEndpoint(project + '/publishers/google/models/old:generateContent?route=t', 'models/a/b+c', true))
      .toBe(project + '/publishers/google/models/a/b%2Bc:streamGenerateContent?route=t&alt=sse')
  })

  test('service account and ADC token resolution use an injected token service with no credential files', async () => {
    const identity = JSON.stringify({ client_email: 'agent@example.invalid', private_key: 'fixture', project_id: 'p' })
    for (const key of ['adc', 'gcloud-adc', '', identity]) {
      const headers = await resolveVertexAuthHeaders(key, 'api_key', 'https://aiplatform.googleapis.com', {
        async getAccessToken(parsed) { return 'mock-' + parsed.kind },
      })
      expect(headers).toEqual({ Authorization: key === identity ? 'Bearer mock-service_account' : 'Bearer mock-adc' })
    }
    expect(() => parseVertexCredential('{"private_key": "sensitive"')).toThrow('Invalid cloud credential')
    expect(() => parseVertexCredential('{"type": "external_account"}')).toThrow('service account')
    await expect(resolveVertexAuthHeaders(identity, 'auth_token', undefined, {
      async getAccessToken() { throw new Error('sensitive') },
    })).rejects.toThrow('Could not obtain a Google Vertex access token')
  })

  test('recognizes Entra JWT and keeps the Azure API key local to Azure', () => {
    const url = 'https://fixture.openai.azure.com'
    const apiKey = 'eyJfixture.payload.signature'
    expect(buildOpenaiAuthHeaders({ url, apiKey, authStrategy: 'api_key' })).toEqual({ Authorization: 'Bearer ' + apiKey })
    expect(buildOpenaiAuthHeaders({ url, apiKey: 'opaque', authStrategy: 'auth_token' })).toEqual({ 'api-key': 'opaque' })
    expect(buildOpenaiAuthHeaders({ url: url + '.invalid', apiKey: 'opaque' })).toEqual({ Authorization: 'Bearer opaque' })
  })

  test('Bedrock environment input accepts a synthetic session or API key and rejects missing credentials', () => {
    expect(parseBedrockCredential('aws-env', { AWS_BEARER_TOKEN_BEDROCK: 'mock' })).toEqual({ kind: 'bearer', token: 'mock' })
    expect(parseBedrockCredential('aws-env', {
      AWS_ACCESS_KEY_ID: 'access', AWS_SECRET_ACCESS_KEY: 'fake', AWS_SESSION_TOKEN: 'session', AWS_DEFAULT_REGION: 'us-east-2',
    })).toEqual({ kind: 'sigv4', credentials: {
      accessKeyId: 'access', secretAccessKey: 'fake', sessionToken: 'session', region: 'us-east-2',
    } })
    expect(() => parseBedrockCredential('aws-env', {})).toThrow('credentials are missing')
    expect(() => parseBedrockCredential('AKIAINCOMPLETE')).toThrow('credentials are missing')
  })

  test('Bedrock signs the exact serialized body and binds query, model ID and region to the signature', async () => {
    const url = buildBedrockConverseEndpoint('https://fixture.invalid/p/model/old/converse?tag=one&tag=two', 'model:0', true)
    expect(url).toBe('https://fixture.invalid/p/model/model%3A0/converse-stream?tag=one&tag=two')
    const body = JSON.stringify({ messages: [{ role: 'user', content: [{ text: '测试' }] }] })
    const sign = (target: string) => buildBedrockRequestHeaders({
      url: target, method: 'POST', body, signingDate: new Date('2026-01-15T12:00:00Z'),
      baseHeaders: { 'Content-Type': 'application/json' },
      rawCredential: JSON.stringify({ accessKeyId: 'mock', secretAccessKey: 'fake', region: 'us-east-2' }),
    })
    const signed = await sign(url)
    expect(signed['x-amz-content-sha256']).toBe(createHash('sha256').update(body).digest('hex'))
    expect(signed.authorization).toContain('mock/20260115/us-east-2/bedrock/aws4_request')
    expect((await sign(url.replace('one', 'three'))).authorization).not.toBe(signed.authorization)
    expect((await sign(url.replace('%3A0', '%3A1'))).authorization).not.toBe(signed.authorization)
    expect((await sign(url)).authorization).toBe(signed.authorization)
  })
})
