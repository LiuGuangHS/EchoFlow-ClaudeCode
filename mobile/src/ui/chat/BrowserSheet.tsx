import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Image, Pressable, TextInput, View } from 'react-native'
import { useFocusEffect } from 'expo-router'
import {
  BrowserViewer, browserKey, browserPicture, initialBrowserView, type BrowserFrame, type BrowserTab,
} from '../../core/browserUse'
import type { ApiClient } from '../../core/client'
import { Button, Callout, Card, Sheet, Spinner, TextButton, useColors } from '../kit'
import { Text } from '../Text'

const stateNames = { active: '实况', paused: '人工接管中', closed: '已结束' }
const labels: Record<BrowserTab['action'], string> = {
  open: '打开网页', navigate: '前往网页', observe: '读取页面', click: '点击', type: '输入',
  screenshot: '截屏', takeover: '人工接管', resume: '交还控制', gap: '画面中断',
  changed: '页面已变化', frame: '页面画面', manual: '手动操作', cancel: '操作已取消', close: '已结束',
}
const issues = {
  revoked: '这台电脑已停止共享此标签页。请同步会话并检查配对状态。',
  interrupted: '实况连接中断，请重新连接以确认当前状态。',
  stale: '标签页已变化，请重新读取状态。',
  unavailable: '电脑端版本暂不支持此操作。',
}

function navigationUrl(text: string) {
  if (!text || text.length > 8192) return
  try {
    const url = new URL(text)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 8192)
      return url.href
  } catch { /* Ordinary input is sent only as text. */ }
}

// The displayed JPEG is contained inside the view. Never send a tap on a letterbox margin.
function viewportPoint(x: number, y: number, layout: { width: number; height: number }, ratio: number) {
  const width = Math.min(layout.width, layout.height * ratio)
  const height = width / ratio
  const u = (x - (layout.width - width) / 2) / width
  const v = (y - (layout.height - height) / 2) / height
  if (u >= 0 && u < 1 && v >= 0 && v < 1) return { x: u, y: v }
}

function BrowserScreen({ client, tab, replay, endedLive, onReplay, onRefresh, onStop }: {
  client: ApiClient
  tab: BrowserTab
  replay: boolean
  endedLive: boolean
  onReplay(replay: boolean): void
  onRefresh(): void
  onStop(): void
}) {
  const colors = useColors()
  const [view, setView] = useState(initialBrowserView)
  const [index, setIndex] = useState<number>()
  const [playing, setPlaying] = useState(false)
  const [loaded, setLoaded] = useState<{ image: string; ratio: number }>()
  const aspectRatio = loaded?.ratio ?? 16 / 9
  const layout = useRef({ width: 0, height: 0 })
  const pressed = useRef<{ frame: BrowserFrame; layout: typeof layout.current } | undefined>(undefined)
  const [draft, setDraft] = useState('')
  const viewer = useRef<BrowserViewer | null>(null)
  // A new key remounts this screen only when changing owner, tab, mode or retry.
  const [target] = useState(tab)
  useEffect(() => {
    const subscription = new BrowserViewer(client, target, setView)
    viewer.current = subscription
    void subscription.open(replay)
    return () => {
      viewer.current = null
      subscription.dispose()
    }
  }, [client, target, replay])
  const { frames, phase } = view
  const last = frames.length - 1
  const live = phase === 'live'
  const position = live ? last : Math.min(index ?? (phase === 'closed' || endedLive ? last : 0), last)
  const current = frames[position]
  const picture = browserPicture(frames, position)
  const paused = current?.state === 'paused'
  const manual = live && paused && view.canControl && (view.canInput || view.pending === 'input')
  const ready = !!manual && view.canInput && !view.pending && tab.revision <= current.revision &&
    !!current.image && loaded?.image === current.image
  const url = navigationUrl(draft)
  useEffect(() => {
    queueMicrotask(() => setDraft(''))
  }, [live, paused, view.canControl, current?.revision, current?.documentId])
  function enter(navigate: boolean) {
    if (!ready || !current || !draft || (navigate && !url)) return
    const input = navigate && url ? { kind: 'navigate' as const, url } : { kind: 'text' as const, text: draft }
    void viewer.current?.input(current, input).then(accepted => {
      if (accepted) setDraft(value => value === draft ? '' : value)
    })
  }
  useEffect(() => {
    if (!playing || position >= last || live) return
    const timer = setTimeout(() => {
      setIndex(position + 1)
      if (position + 1 === last) setPlaying(false)
    }, 750)
    return () => clearTimeout(timer)
  }, [position, last, playing, live])

  if (phase === 'loading') return <Spinner />
  if (phase === 'revoked' || phase === 'stale' || phase === 'interrupted' || phase === 'unavailable') {
    return (
      <View style={{ gap: 10 }}>
        <Callout>{issues[phase]}</Callout>
        {phase !== 'revoked' && phase !== 'unavailable' ? <Button title="重新连接" onPress={onRefresh} /> : null}
      </View>
    )
  }
  return (
    <View style={{ gap: 12 }}>
      {current ? (
        <>
          <Text style={{ color: colors.ink2, fontSize: 14 }} selectable>
            {[current.origin ?? tab.origin, live ? stateNames[current.state] : '回放', labels[current.action],
              new Date(current.timestamp).toLocaleTimeString()].filter(Boolean).join(' · ')}
          </Text>
          {picture.image ? (
            <View style={{ aspectRatio, width: '100%', backgroundColor: colors.fill, overflow: 'hidden', borderRadius: 10 }}>
              <Image
                accessibilityLabel="电脑浏览器画面"
                source={{ uri: 'data:image/jpeg;base64,' + picture.image }}
                resizeMode="contain"
                style={{ width: '100%', height: '100%' }}
                onLoad={({ nativeEvent: { source } }) => {
                  if (picture.image && source?.width > 0 && source.height > 0)
                    setLoaded({ image: picture.image, ratio: source.width / source.height })
                }}
              />
              {picture.cursor ? (
                <View pointerEvents="none" style={{
                  position: 'absolute', top: `${picture.cursor.y * 100}%`, left: `${picture.cursor.x * 100}%`,
                  width: 18, height: 18, marginTop: -9, marginLeft: -9, borderRadius: 9,
                  borderWidth: 3, borderColor: colors.run, backgroundColor: colors.card,
                }} />
              ) : null}
              {ready ? (
                <Pressable
                  accessibilityRole="button" accessibilityLabel="点按画面操作电脑浏览器"
                  style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}
                  onLayout={({ nativeEvent }) => { layout.current = nativeEvent.layout }}
                  onPressIn={() => { pressed.current = { frame: current, layout: layout.current } }}
                  onPress={({ nativeEvent }) => {
                    const start = pressed.current
                    pressed.current = undefined
                    if (!start || start.frame !== current || start.layout !== layout.current) return
                    const point = viewportPoint(nativeEvent.locationX, nativeEvent.locationY, start.layout, aspectRatio)
                    if (point) void viewer.current?.input(current, { kind: 'click', ...point })
                  }}
                />
              ) : null}
            </View>
          ) : <Callout>{live ? '等待电脑传回画面。' : '此步骤没有画面。'}</Callout>}
          {live ? (
            <>
              {view.inputIssue ? <Callout>{view.inputIssue}</Callout> : null}
              {manual ? (
                <View style={{ gap: 4 }}>
                  <Text style={{ color: colors.ink2 }}>点按画面可操作网页。输入文字前，请先点选网页上的输入框。</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-around', columnGap: 18 }}>
                    {([-360, 360] as const).map(deltaY => (
                      <TextButton key={deltaY} title={deltaY > 0 ? '下滚' : '上滚'} disabled={!ready}
                        onPress={() => void viewer.current?.input(current, { kind: 'scroll', x: 0.5, y: 0.5, deltaX: 0, deltaY })} />
                    ))}
                    {([['Tab', '切换焦点'], ['Backspace', '退格'], ['Enter', '回车'], ['Escape', 'Esc']] as const).map(([key, title]) => (
                      <TextButton key={key} title={title} disabled={!ready}
                        onPress={() => void viewer.current?.input(current, { kind: 'key', key })} />
                    ))}
                  </View>
                  <TextInput value={draft} onChangeText={setDraft} maxLength={8192}
                    accessibilityLabel="浏览器输入" placeholder="文字或完整网址" placeholderTextColor={colors.ink3}
                    autoCorrect={false} autoCapitalize="none" autoComplete="off"
                    style={{ minHeight: 44, paddingHorizontal: 12, borderRadius: 12, color: colors.ink, backgroundColor: colors.fill }} />
                  <View style={{ flexDirection: 'row', justifyContent: 'space-around' }}>
                    <TextButton title="输入文字" disabled={!ready || !draft} onPress={() => enter(false)} />
                    <TextButton title="前往网址" disabled={!ready || !url} onPress={() => enter(true)} />
                  </View>
                </View>
              ) : paused && view.canControl ? (
                <Callout>等待可操作的画面。也可在电脑上操作，完成后交还给助手。</Callout>
              ) : null}
              {view.canControl ? (
                <Button
                  title={paused ? '交还给助手' : '接管此标签页'}
                  busy={view.pending === 'takeover' || view.pending === 'resume'}
                  disabled={!!view.pending || tab.revision > current.revision}
                  onPress={() => void viewer.current?.control(paused ? 'resume' : 'takeover', current.revision)}
                />
              ) : <Text style={{ color: colors.ink2 }}>当前连接仅可观看</Text>}
              {view.canCancel && view.canControl && !paused ? (
                <Button
                  variant="secondary" title="取消本页操作" disabled={!!view.pending || tab.revision > current.revision}
                  onPress={() => void viewer.current?.control('cancel', current.revision)}
                />
              ) : null}
              <Button variant="danger" title="停止整个任务…" onPress={onStop} />
            </>
          ) : (
            <View style={{ gap: 8 }}>
              <Text style={{ textAlign: 'center', color: colors.ink2 }}>{position + 1} / {last + 1}</Text>
              <View style={{ flexDirection: 'row', justifyContent: 'space-around', gap: 8 }}>
                <TextButton title="上一步" disabled={position === 0} onPress={() => {
                  setPlaying(false)
                  setIndex(position - 1)
                }} />
                <TextButton title={playing ? '暂停' : '播放'} disabled={last < 1} onPress={() => {
                  if (position === last) setIndex(0)
                  setPlaying(!playing)
                }} />
                <TextButton title="下一步" disabled={position >= last} onPress={() => {
                  setPlaying(false)
                  setIndex(position + 1)
                }} />
              </View>
            </View>
          )}
        </>
      ) : <Callout>这台电脑已清理此标签页的回放。</Callout>}
      {tab.state !== 'closed' && phase !== 'closed'
        ? <Button title={replay ? '返回实况' : '查看回放'} variant="secondary" onPress={() => onReplay(!replay)} /> : null}
    </View>
  )
}

export function BrowserSheet({ client, tabs, ready, initialKey, onClose, onStop, onSync }: {
  client?: ApiClient | null
  tabs?: BrowserTab[]
  initialKey?: string
  ready: boolean
  onClose(): void
  onStop(): void
  onSync(): void
}) {
  const colors = useColors()
  const [focused, setFocused] = useState(false)
  const [active, setActive] = useState(AppState.currentState === 'active')
  const [selected, setSelected] = useState<{ key: string; client: ApiClient; replay: boolean } | undefined>(() => {
    const initial = tabs?.find(tab => browserKey(tab) === initialKey)
    return initial && client && initialKey ? { key: initialKey, client, replay: initial.state === 'closed' } : undefined
  })
  const [revision, refresh] = useState(0)
  useFocusEffect(useCallback(() => {
    setFocused(true)
    setActive(AppState.currentState === 'active')
    const listener = AppState.addEventListener('change', state => setActive(state === 'active'))
    const memory = AppState.addEventListener('memoryWarning', () => setSelected(undefined))
    return () => {
      setFocused(false)
      listener.remove()
      memory.remove()
    }
  }, []))
  const current = selected?.client === client ? selected : undefined
  const tab = current && tabs?.find(item => browserKey(item) === current.key)
  if (selected && !tab) setSelected(undefined)
  const replay = !!current?.replay || tab?.state === 'closed'
  return (
    <Sheet
      visible title={tab ? replay ? '浏览器回放' : '浏览器实况' : '浏览器'}
      left={tab ? <TextButton title="标签页" onPress={() => setSelected(undefined)} /> : undefined}
      right={<TextButton title={tab ? '停止观看' : '关闭'} onPress={onClose} />}
      onClose={onClose}
    >
      {!ready || !client ? (
        <Callout>等待重新连接到当前电脑…</Callout>
      ) : !active || !focused ? null : tab && current ? (
        <BrowserScreen
          key={JSON.stringify([current.key, replay, revision])}
          client={client} tab={tab} replay={replay}
          endedLive={!current.replay && tab.state === 'closed'}
          onReplay={value => setSelected({ ...current, replay: value })}
          onRefresh={() => refresh(n => n + 1)}
          onStop={onStop}
        />
      ) : !tabs ? (
        <View style={{ gap: 8 }}>
          <Callout>当前电脑尚未提供浏览器活动。请同步会话或更新电脑端。</Callout>
          <Button title="同步会话" variant="secondary" onPress={onSync} />
        </View>
      ) : !tabs.length ? (
        <Callout>在电脑上启用浏览器操作后，可在消息中让助手打开网页。标签页和回放会显示在这里。</Callout>
      ) : (
        <Card>
          {tabs.map((item, i) => (
            <Pressable
              key={browserKey(item)} accessibilityRole="button"
              style={{ minHeight: 54, justifyContent: 'center', gap: 4 }}
              onPress={() => setSelected({ key: browserKey(item), client, replay: item.state === 'closed' })}
            >
              <Text numberOfLines={1} style={{ color: colors.ink, fontSize: 16, fontWeight: '600' }}>
                {item.origin || '标签页 ' + (tabs.length - i)}
              </Text>
              <Text style={{ color: colors.ink2, fontSize: 13 }}>
                {[item.driver === 'builtin' ? '内置浏览器' : '系统浏览器', stateNames[item.state],
                  new Date(item.timestamp).toLocaleString(), item.state === 'closed' ? '查看回放' : '查看实况'].join(' · ')}
              </Text>
            </Pressable>
          ))}
        </Card>
      )}
    </Sheet>
  )
}
