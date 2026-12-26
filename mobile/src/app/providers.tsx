import { Redirect } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { ScrollView } from 'react-native'
import { useApp, useConnection } from '../state/AppContext'
import { phoneId, savePhoneModel, type LocalModel, type LocalProviders } from '../core/localRuntime'
import type { ApiClient } from '../core/client'
import type { Provider } from '../core/runtimeCatalog'
import { Button, FieldRow, Footnote, Group, InlineError, ListRow, Loading, NavBar, ScreenView, SectionHeader, Segmented, Separator } from '../ui/kit'
import { KeyboardViewport } from '../ui/KeyboardViewport'
import { goHome } from '../ui/navigation'
import { errorText } from '../ui/theme'

const empty: LocalModel = { apiFormat: 'openai_chat', baseUrl: '', model: '', apiKey: '' }

export default function Providers() {
  const { phoneInstance } = useApp()
  const { host, client } = useConnection()
  if (host?.id !== phoneId || !phoneInstance) return <Redirect href="/models" />
  return (
    <ScreenView>
      <NavBar floating title="本机模型服务" />
      {client ? <PhoneModels key={phoneInstance} client={client} instanceId={phoneInstance} /> : <Loading />}
    </ScreenView>
  )
}

function PhoneModels({ client, instanceId }: { client: ApiClient; instanceId: string }) {
  const { modelSaved } = useApp()
  const [directory, setDirectory] = useState<LocalProviders>()
  const [selected, setSelected] = useState<Provider>()
  const [form, setForm] = useState<LocalModel>(empty)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const saving = useRef(false)
  const mounted = useRef(true)

  function edit(provider?: Provider) {
    setSelected(provider)
    setForm(provider ? {
      baseUrl: provider.baseUrl, apiFormat: provider.apiFormat as LocalModel['apiFormat'],
      model: provider.models.main ?? '', apiKey: '',
    } : empty)
  }

  useEffect(() => {
    mounted.current = true
    const controller = new AbortController()
    const { signal } = controller
    client.get<LocalProviders>('/api/providers', { signal }).then(data => {
      if (signal.aborted) return
      setDirectory(data)
      edit(data.providers.find(item => item.id === data.activeId) ?? data.providers[0])
    }).catch(e => {
      if (!signal.aborted) setError(errorText(e))
    })
    return () => {
      mounted.current = false
      controller.abort()
    }
  }, [client, revision])

  async function save() {
    if (saving.current || !directory) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      await savePhoneModel(client, form, selected)
      if (!mounted.current) return
      modelSaved?.(instanceId)
      goHome()
    } catch (e) {
      if (!mounted.current) return
      setError(errorText(e))
      // A response can be lost after creation. Re-read before offering another save.
      if (!selected) {
        try {
          const current = await client.get<LocalProviders>('/api/providers')
          if (!mounted.current) return
          setDirectory(current)
          const added = current.providers.find(item => !directory.providers.some(old => old.id === item.id))
          if (added) edit(added)
        } catch {
          setDirectory(undefined)
        }
      }
    } finally {
      saving.current = false
      if (mounted.current) setBusy(false)
    }
  }

  if (!directory && !error) return <Loading />
  return (
    <KeyboardViewport style={{ flex: 1 }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 12 }}>
        <InlineError text={error} />
        {!directory ? (
          <Button title="重新读取" onPress={() => { setError(''); setRevision(value => value + 1) }} />
        ) : (
          <>
            {directory.providers.length ? (
              <Group>
                {directory.providers.map(provider => (
                  <ListRow key={provider.id} title={provider.name}
                    subtitle={provider.id === directory.activeId ? '当前默认模型' : provider.baseUrl}
                    onPress={() => { if (!busy) edit(provider) }} />
                ))}
                <ListRow title="添加模型服务" onPress={() => { if (!busy) edit() }} />
              </Group>
            ) : null}
            <SectionHeader title={selected ? '编辑模型' : '添加模型'} />
            <Segmented<LocalModel['apiFormat']>
              label="接口协议"
              value={form.apiFormat}
              options={[
                { label: 'OpenAI Chat', value: 'openai_chat' },
                { label: 'Responses', value: 'openai_responses' },
                { label: 'Anthropic', value: 'anthropic' },
              ]}
              disabled={busy}
              onChange={apiFormat => setForm({ ...form, apiFormat, apiKey: '' })}
            />
            <Group>
              <FieldRow label="服务地址" keyboardType="url" value={form.baseUrl} editable={!busy}
                placeholder={form.apiFormat === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'}
                onChangeText={baseUrl => setForm({ ...form, baseUrl, apiKey: '' })} />
              <Separator />
              <FieldRow label="模型 ID" value={form.model} editable={!busy} placeholder="服务商提供的模型名称"
                onChangeText={model => setForm({ ...form, model })} />
              <Separator />
              <FieldRow label="API 密钥" secureTextEntry autoComplete="off" editable={!busy}
                placeholder={selected?.hasApiKey ? '留空沿用原密钥' : '输入 API Key'}
                value={form.apiKey} onChangeText={apiKey => setForm({ ...form, apiKey })} />
            </Group>
            <Footnote>项目和会话保存在手机上。发送消息时，对话和相关文件内容会发给你配置的模型服务。</Footnote>
            <Button title="保存并使用" size="lg" busy={busy} onPress={save} />
          </>
        )}
      </ScrollView>
    </KeyboardViewport>
  )
}
