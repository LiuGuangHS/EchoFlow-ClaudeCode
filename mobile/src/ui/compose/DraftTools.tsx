import { useEffect, useState } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { ApiError, type ApiClient } from '../../core/client'
import { optimizeDraft } from '../../core/chatComposer'
import type { RuntimeConfig } from '../../core/types'
import { loadSessionChoices, type ComposerReference } from '../../core/composerReferences'
import { Button, Callout, Card, Sheet, Spinner, TextButton, useColors } from '../kit'
import { Text } from '../Text'
import { errorText } from '../theme'

export type DraftTool = {
  kind: 'sessions' | 'optimize'
  client: ApiClient
  scope: string
  draft: string
  target?: Pick<RuntimeConfig, 'providerId' | 'modelId'>
}

function draftError(error: unknown, sessions: boolean) {
  if (!(error instanceof ApiError)) return errorText(error)
  if (error.status === 404 || error.status === 405) return '当前电脑端暂不支持此功能，请更新电脑端。'
  if (sessions) return errorText(error)
  switch (error.status) {
    case 400: return '请检查草稿长度和电脑上的模型选择。'
    case 401: return error.code === 'PROMPT_OPTIMIZE_AUTH'
      ? '模型服务验证失败，请在电脑上检查账号。' : '连接授权已失效，请重新配对电脑。'
    case 409: return '电脑暂时无法优化草稿，请确认当前模型可用，稍后重试。'
    case 429: return '模型服务请求过多，请稍后重试。'
    case 504: return '草稿优化超时，请稍后重试。'
    case 502: return '模型服务未能完成草稿优化，请稍后重试。'
    default: return errorText(error)
  }
}

export function DraftTools({ tool, sessionId, onSelect, onApply, onClose }: {
  tool: DraftTool
  sessionId?: string
  onSelect(reference: ComposerReference): void
  onApply(text: string): void
  onClose(): void
}) {
  const colors = useColors()
  const [query, setQuery] = useState('')
  const [response, setResponse] = useState<{
    tool: DraftTool
    sessionId?: string
    choices?: ComposerReference[]
    suggestion?: string
    error?: string
  }>()
  const { choices, suggestion, error } = response?.tool === tool && response.sessionId === sessionId ? response : {}
  const sessions = tool.kind === 'sessions'
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    async function load() {
      if (sessions) {
        const result = await loadSessionChoices(tool.client, sessionId, signal)
        if (!signal.aborted) setResponse({ tool, sessionId, choices: result })
        return
      }
      const result = await optimizeDraft(tool.client, tool.draft, signal, sessionId, tool.target)
      if (!signal.aborted) setResponse({ tool, sessionId, suggestion: result })
    }
    // A Strict Mode effect replay or immediate close must not issue two requests.
    void Promise.resolve().then(() => { if (!signal.aborted) return load() }).catch(reason => {
      if (signal.aborted) return
      setResponse({ tool, sessionId, error: draftError(reason, sessions) })
    })
    return () => controller.abort()
  }, [tool, sessions, sessionId])
  const needle = query.trim().toLowerCase()
  const rows = choices?.filter(ref => [ref.displayName, ref.description, ref.id].some(field => field.toLowerCase().includes(needle)))
  return (
    <Sheet visible title={sessions ? '引用会话' : '优化草稿'} onClose={onClose}
      right={<TextButton title="取消" onPress={onClose} />}>
      {error ? <Callout tone="error">{error}</Callout> : sessions && rows ? (
        <View style={{ gap: 12 }}>
          <TextInput value={query} onChangeText={setQuery} placeholder="查找这台电脑上的最近会话"
            accessibilityLabel="查找会话" placeholderTextColor={colors.ink3}
            style={{ minHeight: 44, paddingHorizontal: 12, borderRadius: 12, color: colors.ink, backgroundColor: colors.fill }} />
          {!rows.length ? <Callout>没有匹配的会话。</Callout> : (
            <Card>
              {rows.map(ref => (
                <Pressable key={ref.id} accessibilityRole="button" onPress={() => onSelect(ref)}
                  style={{ minHeight: 54, gap: 3, justifyContent: 'center' }}>
                  <Text numberOfLines={1} style={{ fontWeight: '600', color: colors.ink }}>{ref.displayName}</Text>
                  <Text numberOfLines={1} style={{ color: colors.ink3, fontSize: 13 }}>{ref.description || ref.id}</Text>
                </Pressable>
              ))}
            </Card>
          )}
        </View>
      ) : suggestion ? (
        <View style={{ gap: 12 }}>
          <Text selectable style={{ color: colors.ink, lineHeight: 22 }}>{suggestion}</Text>
          <Button title="替换输入框中的草稿" onPress={() => onApply(suggestion)} />
        </View>
      ) : <Spinner />}
    </Sheet>
  )
}
