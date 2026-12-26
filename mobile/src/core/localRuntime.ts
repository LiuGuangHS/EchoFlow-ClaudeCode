import type { LocalConnection, LocalRuntime } from '../../modules/echoflow-local-runtime'
import type { ApiClient } from './client'
import type { Provider } from './runtimeCatalog'
import type { Host } from './types'

// Paired IDs cannot contain '@'. This host is constructed only from a native receipt.
export const phoneId = '@phone'
export type PhoneRuntime = LocalConnection & { host: Host; configured: boolean }
export type LocalModel = {
  apiFormat: 'anthropic' | 'openai_chat' | 'openai_responses'
  baseUrl: string
  model: string
  apiKey: string
}
export type LocalProviders = { activeId: string | null; providers: Provider[] }

export async function openPhone(
  runtime: LocalRuntime,
  createClient: (host: Host, credential: string, instanceId: string) => ApiClient
): Promise<PhoneRuntime> {
  const connection = await runtime.start()
  const { instanceId, credential, port } = connection
  try {
    const host: Host = { id: phoneId, name: '此手机', url: 'http://127.0.0.1:' + port, auth: 'lan' }
    const client = createClient(host, credential, instanceId)
    await client.verify()
    const { activeId, providers } = await client.get<LocalProviders>('/api/providers')
    const configured = providers.some(provider => provider.id === activeId && provider.hasApiKey)
    return { ...connection, host, configured }
  } catch (error) {
    await runtime.stop(instanceId)
    throw error
  }
}

export function projectDirectory(root: string, name: string) {
  const trimmed = name.trim()
  if (!trimmed) return root
  if (trimmed.startsWith('.') || /[\\/\0]/.test(trimmed) || trimmed.length > 64)
    throw new Error('项目名限 64 个字符，不能以点开头或包含路径分隔符。')
  return root + '/' + trimmed
}

export function modelInput(value: LocalModel, existing?: Provider) {
  const baseUrl = value.baseUrl.trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new Error('请输入完整的模型服务地址。')
  }
  const loopback = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if ((!loopback && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash)
    throw new Error('请使用 HTTPS 服务地址，密钥请单独填写。手机本机地址可使用 HTTP。')
  const apiKey = value.apiKey.trim()
  const model = value.model.trim()
  const apiFormat = value.apiFormat
  if (!model) throw new Error('请输入模型 ID。')
  if (!apiKey && (!existing?.hasApiKey || existing.baseUrl !== baseUrl || existing.apiFormat !== apiFormat))
    throw new Error('请填写这个服务的 API 密钥。')
  return {
    presetId: 'custom', name: model, baseUrl, apiKey, apiFormat,
    authStrategy: apiFormat === 'anthropic' ? 'api_key' : 'auth_token',
    models: { main: model, haiku: model, sonnet: model, opus: model },
  }
}

export async function savePhoneModel(client: ApiClient, value: LocalModel, existing?: Provider) {
  if (client.host.id !== phoneId) throw new Error('请先切换到此手机。')
  const input = modelInput(value, existing)
  const result = existing
    ? await client.put<{ provider: Provider }>('/api/providers/' + encodeURIComponent(existing.id), input)
    : await client.post<{ provider: Provider }>('/api/providers', input)
  await activatePhoneModel(client, result.provider)
}

export async function activatePhoneModel(client: ApiClient, provider: Provider) {
  if (client.host.id !== phoneId || !provider.id || !provider.models.main)
    throw new Error('请检查本机模型配置。')
  await client.post('/api/providers/' + encodeURIComponent(provider.id) + '/activate', {})
  await client.put('/api/models/current', { modelId: provider.models.main })
}
