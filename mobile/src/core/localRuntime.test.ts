import { expect, test } from 'bun:test'
import { ApiClient, type FetchAdapter } from './client'
import { modelInput, openPhone, phoneId, projectDirectory, savePhoneModel, type LocalModel } from './localRuntime'
import { loadRuntimeDirectory, type Provider } from './runtimeCatalog'

const launch = { instanceId: 'native-id', credential: 'launch-secret', port: 41911, workDir: '/private/project' }
const form: LocalModel = {
  apiFormat: 'openai_chat', baseUrl: 'https://api.example.org/v1/', apiKey: 'fake-key', model: 'my-model',
}
const saved: Provider = { ...modelInput(form), id: 'saved', hasApiKey: true }
const host = { id: phoneId, url: 'http://127.0.0.1:41911', name: '此手机', auth: 'lan' as const }

test('the local device verifies its launch and restores an existing provider without creating any tasks', async () => {
  const paths: string[] = []
  const fetch: FetchAdapter = async (url, init) => {
    const path = new URL(url).pathname
    paths.push(init.method + ' ' + path)
    expect(init.headers.Authorization).toBe('Bearer ' + launch.credential)
    return Response.json(path === '/api/status' ? { status: 'ok', instanceId: launch.instanceId }
      : { activeId: saved.id, providers: [saved] })
  }
  const phone = await openPhone({
    available: true, async start() { return launch }, async stop() { throw new Error('unexpected stop') },
  }, (device, key, localInstanceId) => new ApiClient(device, key, { localInstanceId, fetch }))
  expect(phone.configured).toBe(true)
  expect(phone.host).toEqual(host)
  expect(paths).toEqual(['GET /api/status', 'GET /api/providers'])
})

test('a mismatched launch is stopped before reading providers or sessions', async () => {
  const stopped: string[] = []
  await expect(openPhone({
    available: true, async start() { return launch }, async stop(id) { stopped.push(id) },
  }, (device, key, localInstanceId) => new ApiClient(device, key, {
    localInstanceId, fetch: async () => Response.json({ status: 'ok', instanceId: 'previous' }),
  }))).rejects.toMatchObject({ code: 'LOCAL_INSTANCE_MISMATCH' })
  expect(stopped).toEqual([launch.instanceId])
})

test('configure and switch a real custom model using the provider and model APIs only', async () => {
  const paths: string[] = []
  const client = new ApiClient(host, launch.credential, {
    fetch: async (url, init) => {
      const path = new URL(url).pathname
      paths.push(init.method + ' ' + path)
      if (path === '/api/providers' && init.method === 'POST') {
        expect(JSON.parse(String(init.body))).toMatchObject({ apiFormat: 'openai_chat', models: { main: form.model } })
        return Response.json({ provider: saved })
      }
      if (path === '/api/models/current') expect(JSON.parse(String(init.body))).toEqual({ modelId: form.model })
      if (path === '/api/providers') return Response.json({ providers: [saved], activeId: saved.id })
      if (path === '/api/providers/presets') return Response.json({ presets: [] })
      return Response.json({})
    },
  })
  await savePhoneModel(client, form)
  expect(paths).toEqual(['POST /api/providers', 'POST /api/providers/saved/activate', 'PUT /api/models/current'])
  const models = await loadRuntimeDirectory(client, new AbortController().signal)
  expect(models.sources.map(item => item.id)).toEqual(['saved'])
  expect(paths.some(path => path.includes('auth-status'))).toBe(false)
  await expect(savePhoneModel(new ApiClient({ ...host, id: 'paired' }, 'remote'), form)).rejects.toThrow('切换')
})

test('a saved key is never silently reused for a different endpoint or protocol', () => {
  expect(modelInput({ ...form, apiKey: '' }, saved).apiKey).toBe('')
  expect(() => modelInput({ ...form, apiKey: '', baseUrl: 'https://other.example.org' }, saved)).toThrow('密钥')
  expect(() => modelInput({ ...form, apiKey: '', apiFormat: 'anthropic' }, saved)).toThrow('密钥')
  for (const baseUrl of ['http://other.example.org', 'https://a:b@example.org', 'https://example.org/?secret=bad'])
    expect(() => modelInput({ ...form, baseUrl })).toThrow('HTTPS')
})

test('named projects stay directly inside the private project root', () => {
  expect(projectDirectory(launch.workDir, '')).toBe(launch.workDir)
  expect(projectDirectory(launch.workDir, ' 笔记 ')).toBe('/private/project/笔记')
  for (const name of ['..', '.claude', 'a/b', 'a\\b', 'a'.repeat(65)])
    expect(() => projectDirectory(launch.workDir, name)).toThrow()
})
