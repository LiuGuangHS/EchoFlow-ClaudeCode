import { useEffect, useState } from 'react'
import { BackHandler, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { fetch as expoFetch } from 'expo/fetch'
import { getRandomValues } from 'expo-crypto'
import type { LocalRuntime } from '../../../modules/echoflow-local-runtime'
import { ApiClient } from '../../core/client'
import { startLocalRuntimeTest, type LocalRuntimeTestState } from '../../core/localRuntimeTest'
import { nativeSocketFactory } from '../../state/api'
import { UserBubble } from '../Message'
import { Text } from '../Text'
import { fileChange } from '../decision/fileDiff'
import { DecisionHeader } from '../decision/parts'
import { Button, Card, DiffView, InlineError, useColors } from '../kit'

type ViewState = LocalRuntimeTestState | { phase: 'starting' | 'stopping' }
const progress = {
  starting: '正在启动本机服务…',
  connecting: '正在创建临时会话…',
  configuring: '正在选择离线模拟模型…',
  running: '正在执行本机测试…',
  checking: '正在核对 tasks.md…',
  stopping: '正在清理临时项目…',
}

export function LocalRuntimeTest({ runtime, onEnd }: { runtime: LocalRuntime; onEnd(): void }) {
  const colors = useColors()
  const insets = useSafeAreaInsets()
  const [state, setState] = useState<ViewState>({ phase: 'starting' })
  const [attempt, setAttempt] = useState(0)
  const [actions, setActions] = useState<{
    stop(retry: boolean): void
    decide(action: 'allow' | 'deny'): void
  }>()

  useEffect(() => {
    let mounted = true
    let stopping = false
    let instanceId: string | undefined
    let session: ReturnType<typeof startLocalRuntimeTest> | undefined
    // 等提交本次挂载后再启动，清理时也要接住迟到的启动结果。
    const started = Promise.resolve().then(async () => {
      if (!mounted || stopping) return
      // 按钮只操作创建它的这一轮，重试后旧的点击不会转给新实例。
      setActions({ stop, decide: action => session?.decide(action) })
      try {
        const connection = await runtime.start()
        instanceId = connection.instanceId
        if (!mounted || stopping) return
        const host = {
          id: 'local-' + instanceId, name: '此手机', auth: 'lan' as const,
          url: 'http://127.0.0.1:' + connection.port,
        }
        const client = new ApiClient(host, connection.credential, { fetch: expoFetch, localInstanceId: instanceId })
        setState({ phase: 'connecting' })
        session = startLocalRuntimeTest(connection, {
          client, socketFactory: nativeSocketFactory, random: { getRandomValues },
          onState(next) {
            if (mounted && !stopping) setState(next)
          },
        })
      } catch {
        if (mounted && !stopping) setState({ phase: 'failed', error: '启动本机测试失败' })
      }
    })

    async function stop(retry: boolean) {
      if (stopping) return
      stopping = true
      session?.dispose()
      session = undefined
      if (mounted) setState({ phase: 'stopping' })
      await started
      try {
        if (instanceId) await runtime.stop(instanceId)
      } catch {
        stopping = false
        if (mounted) setState({ phase: 'failed', error: '临时项目清理失败，请重试' })
        return
      }
      if (!mounted) return
      if (retry) {
        setState({ phase: 'starting' })
        setAttempt(value => value + 1)
      } else onEnd()
    }

    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      void stop(false)
      return true
    })
    return () => {
      mounted = false
      back.remove()
      void stop(false)
    }
  }, [attempt, onEnd, runtime])

  const message = 'chat' in state ? state.chat?.items.find(item => item.type === 'user') : undefined
  const change = state.phase === 'approval' ? fileChange(state.request.toolName, state.request.input) : null
  const final = state.phase === 'done' || state.phase === 'failed'
  return (
    <ScrollView contentContainerStyle={{
      flexGrow: 1, gap: 16, paddingHorizontal: 20, paddingTop: 24, paddingBottom: Math.max(insets.bottom, 20),
    }}>
      <View style={{ gap: 6 }}>
        <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 24, fontWeight: '700' }}>
          手机本机测试
        </Text>
        <Text style={{ color: colors.ink2, fontSize: 15 }}>离线模拟模型 · 临时项目</Text>
        <Text style={{ color: colors.ink3, fontSize: 14 }}>结束或重试时会清理本轮全部临时数据。</Text>
      </View>
      {message ? (
        <View style={{ alignSelf: 'flex-end' }}>
          <UserBubble item={message} text={message.text} team={false} />
        </View>
      ) : null}
      {change ? (
        <Card>
          <DecisionHeader title="在临时项目中写入 tasks.md？" />
          <DiffView lines={change.lines} numbers="single" />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title="拒绝" variant="secondary" style={{ flex: 1 }} onPress={() => actions?.decide('deny')} />
            <Button title="批准一次" style={{ flex: 1 }} onPress={() => actions?.decide('allow')} />
          </View>
        </Card>
      ) : state.phase === 'failed' ? (
        <InlineError text={state.error} />
      ) : state.phase === 'done' ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.ink, fontSize: 16 }}>
          {state.result.exists ? '已写入 tasks.md，核对内容一致。' : '已拒绝写入，确认未创建 tasks.md。'}
        </Text>
      ) : state.phase !== 'approval' ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.ink2 }}>{progress[state.phase]}</Text>
      ) : null}
      <View style={{ flex: 1 }} />
      {final ? <Button title="重试" onPress={() => actions?.stop(true)} /> : null}
      <Button title="结束测试" variant="secondary" disabled={!actions || state.phase === 'stopping'} onPress={() => actions?.stop(false)} />
    </ScrollView>
  )
}
