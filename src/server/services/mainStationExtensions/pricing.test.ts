import { afterEach, describe, expect, mock, test } from 'bun:test'
import { applyMainStationPricingFilter, clearMainStationPricingCache, fetchMainStationPricing, isChatPricingModel, referencePricingFor } from './pricing.js'
import { applyMissingCapabilityLimits, mergeMissingCapabilityLimits, parseModelCapabilityMap } from './capabilities.js'

afterEach(() => {
  clearMainStationPricingCache()
})

const PRICING_BODY = {
  success: true,
  group_ratio: { default: 2, vip: 0.5 },
  data: [
    { model_name: 'claude-chat', model_ratio: 1.5, completion_ratio: 5, supported_endpoint_types: ['openai-chat-completions'], model_type: 'chat', enable_groups: ['default'] },
    { model_name: 'fixed-chat', model_price: 0.02, quota_type: 1, supported_endpoint_types: ['openai-chat-completions'] },
    { model_name: 'dall-e-3', model_ratio: 2 },
    { model_name: 'sora-video', model_type: 'video' },
    { model_name: 'text-embedding-3-large', supported_endpoint_types: ['embedding'] },
    { model_name: 'flux-dev', model_type: 'chat' },
  ],
}

describe('main-station pricing', () => {
  test('reads top-level group_ratio and computes token and fixed USD prices', async () => {
    const snapshot = await fetchMainStationPricing('https://station.test', {
      fetchImpl: (async () => Response.json(PRICING_BODY)) as unknown as typeof fetch,
    })
    expect(snapshot.groupRatio).toEqual({ default: 2, vip: 0.5 })
    const chat = snapshot.byModel.get('claude-chat')!
    // model_ratio 1.5 * 2 * groupRatio 2 = 6 per 1M input; completion 5 => 30 output
    expect(referencePricingFor(chat, snapshot.groupRatio)).toMatchObject({ inputPerMillionUsd: 6, outputPerMillionUsd: 30 })
    expect(referencePricingFor(chat, snapshot.groupRatio, 'vip')).toMatchObject({ inputPerMillionUsd: 1.5, outputPerMillionUsd: 7.5 })
    const fixed = snapshot.byModel.get('fixed-chat')!
    expect(referencePricingFor(fixed, snapshot.groupRatio)).toMatchObject({ fixedPriceUsd: 0.02 })
  })

  test('caches for 60s and coalesces concurrent requests into one fetch', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      await new Promise(resolve => setTimeout(resolve, 10))
      return Response.json(PRICING_BODY)
    }) as unknown as typeof fetch
    const [a, b, c] = await Promise.all([
      fetchMainStationPricing('https://station.test', { fetchImpl }),
      fetchMainStationPricing('https://station.test', { fetchImpl }),
      fetchMainStationPricing('https://station.test', { fetchImpl }),
    ])
    expect(a).toBe(b)
    expect(b).toBe(c)
    await fetchMainStationPricing('https://station.test', { fetchImpl })
    expect(calls).toBe(1)
  })

  test('filters non-chat models and keeps chat models with price labels', async () => {
    const result = await applyMainStationPricingFilter<{ id: string; priceLabel?: string }>({
      ok: true,
      models: [{ id: 'claude-chat' }, { id: 'dall-e-3' }, { id: 'sora-video' }, { id: 'text-embedding-3-large' }, { id: 'flux-dev' }, { id: 'unlisted-model' }],
    }, 'https://station.test', {
      fetchImpl: (async () => Response.json(PRICING_BODY)) as unknown as typeof fetch,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.models.map(m => m.id)).toEqual(['claude-chat', 'unlisted-model'])
    expect(result.models[0]!.priceLabel).toContain('$6')
  })

  test('keeps original model list intact when pricing fetch fails or has no chat rows', async () => {
    const original = [{ id: 'm1' }, { id: 'm2' }]
    const failed = await applyMainStationPricingFilter({ ok: true, models: original }, 'https://station.test', {
      fetchImpl: (async () => { throw new Error('network down') }) as unknown as typeof fetch,
    })
    expect(failed).toEqual({ ok: true, models: original })

    const nonChatOnly = await applyMainStationPricingFilter({ ok: true, models: [{ id: 'dall-e-3' }] }, 'https://station.test', {
      fetchImpl: (async () => Response.json({ data: [{ model_name: 'dall-e-3' }], group_ratio: {} })) as unknown as typeof fetch,
    })
    expect(nonChatOnly).toEqual({ ok: true, models: [{ id: 'dall-e-3' }] })
  })

  test('isChatPricingModel uses conservative endpoint heuristics', () => {
    expect(isChatPricingModel({ model_name: 'my-model', supported_endpoint_types: ['image-generation'] })).toBe(false)
    expect(isChatPricingModel({ model_name: 'my-model', supported_endpoint_types: ['image-generation', 'openai-chat-completions'] })).toBe(true)
    expect(isChatPricingModel({ model_name: 'qwen-max', model_type: 'text' })).toBe(true)
  })
})

describe('modelCapabilities merge', () => {
  test('parses enabled items matching scope and fills only missing fields', () => {
    const map = parseModelCapabilityMap({
      modelCapabilities: {
        rollout: { enabled: true },
        items: [
          { model_name: 'model-a', provider_scope: 'yunwu', category: 'chat', context_window: 200000, max_output_tokens: 8192, input: ['text', 'image'] },
          { model_name: 'model-b', provider_scope: 'other-provider', context_window: 1000000 },
          { model_name: 'model-c', provider_scope: 'yunwu', context_window: 128 },
        ],
      },
    })
    expect(map.has('model-b')).toBe(false)
    expect(map.has('model-c')).toBe(false)
    const merged = mergeMissingCapabilityLimits(['model-a', 'model-c'], map, {
      contextWindows: { 'model-a': 64000 },
    })
    expect(merged.contextWindows['model-a']).toBe(64000)
    expect(merged.maxOutputTokens['model-a']).toBe(8192)
  })

  test('disabled rollout yields empty map', () => {
    const map = parseModelCapabilityMap({ modelCapabilities: { rollout: { enabled: false }, items: [{ model_name: 'x', context_window: 200000 }] } })
    expect(map.size).toBe(0)
  })

  test('fills only missing model limits without overwriting explicit values', () => {
    const map = parseModelCapabilityMap({ modelCapabilities: { rollout: { enabled: true }, items: [
      { model_name: 'model-a', provider_scope: 'echoflow', category: 'chat', context_window: 200000, max_output_tokens: 32000 },
    ] } })
    expect(applyMissingCapabilityLimits([
      { id: 'model-a' },
      { id: 'model-a', contextWindow: 1000, maxOutputTokens: 2000 },
    ], map)).toEqual([
      { id: 'model-a', contextWindow: 200000, maxOutputTokens: 32000 },
      { id: 'model-a', contextWindow: 1000, maxOutputTokens: 2000 },
    ])
  })
})
