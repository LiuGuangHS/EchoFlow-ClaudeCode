import { describe, expect, test } from 'bun:test'
import { buildOpenaiEndpoint } from './openaiEndpoint.js'

describe('buildOpenaiEndpoint', () => {
  test('preserves query parameters after a versioned gateway path', () => {
    expect(buildOpenaiEndpoint('https://gw.example/api/v4/?route=west#ignored', 'responses'))
      .toBe('https://gw.example/api/v4/responses?route=west')
  })
  test('keeps the Azure deployment for Chat and targets resource-level Responses', () => {
    const deployment = 'https://east.openai.azure.com/openai/deployments/blue'
    expect(buildOpenaiEndpoint(deployment, 'chat/completions'))
      .toBe(deployment + '/chat/completions?api-version=2024-10-21')
    expect(buildOpenaiEndpoint(deployment + '?api-version=2025-04-01-preview', 'responses'))
      .toBe('https://east.openai.azure.com/openai/responses?api-version=2025-04-01-preview')
  })
  test('distinguishes versioned Azure deployments, Foundry v1 and gateway aliases', () => {
    expect(buildOpenaiEndpoint('https://east.openai.azure.com/?api-version=2024-10-21', 'chat/completions', { modelId: 'team/one' }))
      .toBe('https://east.openai.azure.com/openai/deployments/team%2Fone/chat/completions?api-version=2024-10-21')
    expect(buildOpenaiEndpoint('https://east.services.ai.azure.com', 'responses'))
      .toBe('https://east.services.ai.azure.com/openai/v1/responses')
    expect(buildOpenaiEndpoint('https://gw.example/prefix/openai/v1/chat/completions', 'responses', { forceAzure: true }))
      .toBe('https://gw.example/prefix/openai/v1/responses')
    expect(buildOpenaiEndpoint('https://east.openai.azure.com.other.example', 'responses'))
      .toBe('https://east.openai.azure.com.other.example/v1/responses')
  })
  for (const endpoint of ['chat/completions', 'responses'] as const) {
    for (const suffix of ['', '/', '/v1', '/v1/']) {
      test(`${endpoint} accepts a gateway base ending in ${suffix || '(host)'}`, () => {
        expect(buildOpenaiEndpoint(`https://gw.apismart.ai${suffix}`, endpoint))
          .toBe(`https://gw.apismart.ai/v1/${endpoint}`)
      })
    }
    test(`${endpoint} preserves gateway path prefixes`, () => {
      expect(buildOpenaiEndpoint('https://example.com/api/v1/', endpoint))
        .toBe(`https://example.com/api/v1/${endpoint}`)
      expect(buildOpenaiEndpoint('https://example.com/api', endpoint))
        .toBe(`https://example.com/api/v1/${endpoint}`)
    })
    // #1816: gateways that version their own root serve OpenAI routes directly under it
    // (Volcengine Ark /api/v3 and /api/coding/v3, Zhipu /api/paas/v4).
    for (const base of [
      'https://ark.cn-beijing.volces.com/api/v3',
      'https://ark.cn-beijing.volces.com/api/coding/v3',
      'https://open.bigmodel.cn/api/paas/v4',
    ]) {
      test(`${endpoint} uses ${base} as-is because it already ends in a version segment`, () => {
        expect(buildOpenaiEndpoint(base, endpoint)).toBe(`${base}/${endpoint}`)
        expect(buildOpenaiEndpoint(`${base}//`, endpoint)).toBe(`${base}/${endpoint}`)
      })
    }
    test(`${endpoint} still adds /v1 to bare gateway roots`, () => {
      expect(buildOpenaiEndpoint('https://api.atlascloud.ai', endpoint))
        .toBe(`https://api.atlascloud.ai/v1/${endpoint}`)
      expect(buildOpenaiEndpoint('http://localhost:11434/', endpoint))
        .toBe(`http://localhost:11434/v1/${endpoint}`)
    })
    test(`${endpoint} only treats a plain numeric last segment as a version`, () => {
      expect(buildOpenaiEndpoint('https://example.com/v1beta', endpoint))
        .toBe(`https://example.com/v1beta/v1/${endpoint}`)
      expect(buildOpenaiEndpoint('https://example.com/api/v3/tenant', endpoint))
        .toBe(`https://example.com/api/v3/tenant/v1/${endpoint}`)
    })
  }
})
