import { describe, expect, spyOn, test } from 'bun:test'
import { isCloudProbeTarget, probeCloudProvider } from './providerRequestCompatibility.js'

const sample = { model: 'test-deployment', messages: [{ role: 'user' as const, content: 'probe' }], max_tokens: 16 }

function target(format: string, path: string) {
  return {
    base: 'https://fixture.invalid' + path,
    format, apiKey: 'fake-probe-credential', authStrategy: 'auth_token' as const,
    networkSettings: { aiRequestTimeoutMs: 1000, proxy: { mode: 'direct' as const, url: '' } },
    upstreamHeaders: { 'X-Probe': 'fixture' },
    requestCompatibility: { maxOutputTokens: 9000, outputTokenLimit: 8000 },
  }
}

describe('cloud connectivity and transformed provider probes', () => {
  const google = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] }
  for (const [format, base, suffix, auth, response] of [
    ['gemini', '', '/v1beta/models/test-deployment:generateContent', 'x-goog-api-key', google],
    ['google_vertex', '/v1/projects/p/locations/global', '/v1/projects/p/locations/global/publishers/google/models/test-deployment:generateContent', 'authorization', google],
    ['google_vertex', '/v1/publishers/anthropic', '/v1/publishers/anthropic/models/test-deployment:rawPredict', 'authorization',
      { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }] }],
    ['bedrock_converse', '', '/model/test-deployment/converse', 'authorization',
      { output: { message: { content: [{ text: 'ok' }] } }, stopReason: 'end_turn' }],
    ['azure_openai', '?api-version=2024-10-21', '/openai/deployments/test-deployment/chat/completions?api-version=2024-10-21', 'api-key',
      { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }],
  ] as const) {
    test(format + ' sends both small probes to ' + suffix, async () => {
      const config = target(format, base)
      expect(isCloudProbeTarget(config)).toBe(true)
      const budgets: number[] = []
      const mock = spyOn(globalThis, 'fetch').mockImplementation((async (input, init) => {
        expect(String(input)).toBe('https://fixture.invalid' + suffix)
        const headers = new Headers(init?.headers)
        expect(headers.get('x-probe')).toBe('fixture')
        expect(headers.get(auth)).toContain('fake-probe-credential')
        expect(init?.redirect).toBe('error')
        const body = JSON.parse(String(init?.body))
        budgets.push(body.inferenceConfig?.maxTokens ?? body.generationConfig?.maxOutputTokens ?? body.max_tokens)
        return Response.json(response)
      }) as typeof fetch)
      try {
        expect(await probeCloudProvider(config, sample, 'connectivity')).toMatchObject({ success: true, httpStatus: 200 })
        expect(await probeCloudProvider(config, { ...sample, max_tokens: 64 }, 'proxy')).toMatchObject({ success: true, httpStatus: 200 })
        expect(budgets).toEqual([16, 64])
      } finally {
        mock.mockRestore()
      }
    })
  }

  test('an upstream rejection keeps the error detail, status and credential isolation', async () => {
    const config = target('bedrock_converse', '')
    const mock = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ message: 'Access denied ' + config.apiKey }, { status: 403 }))
    try {
      const result = await probeCloudProvider(config, sample, 'connectivity')
      expect(result).toMatchObject({ success: false, httpStatus: 403 })
      expect(result.error).toContain('Access denied')
      expect(result.error).not.toContain(config.apiKey)
      expect(mock).toHaveBeenCalledTimes(1)
    } finally {
      mock.mockRestore()
    }
  })
})
