import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Image, Keyboard, Platform, Pressable, ScrollView, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { LinearGradient } from 'expo-linear-gradient'
import { Text } from './Text'
import type { ApiClient } from '../core/client'
import { formatBytes, type ComposerAttachment, type SkillCommand } from '../core/chatComposer'
import { pickChatMaterial } from './chatMaterials'
import { Icon, Mono, Spinner, TextButton, useColors } from './kit'
import { errorText } from './theme'
import type { RuntimeConfig } from '../core/types'
import {
  candidateTypeLabel,
  composerTrigger,
  filterComposerCandidates,
  insertComposerCandidate,
  loadComposerCandidates,
  loadSessionChoices,
  mergeComposerReferences,
  sessionTargets,
  type ComposerCandidate,
  type ComposerReference,
} from '../core/composerReferences'
import { BringSheet, type MaterialKind } from './compose/BringSheet'
import { DraftTools, type DraftTool } from './compose/DraftTools'
import { Glyph } from './compose/glyphs'
import type { ComputerUse } from '../core/useComputerUse'
import { isComputerUseReference, withComputerUseReference } from '../core/computerUse'
import {
  composerPlaceholder,
  runCapsuleA11y,
  runShortcut,
  sendSlot,
  type RunCapsule,
} from './compose/runLogic'
import { ImagePreview } from './chat/ImagePreview'
import { attachmentImageSelection, attachmentImageUri, type ImagePreviewSelection } from './chat/attachmentPreview'
import { useVoiceDictation } from '../core/useVoiceDictation'
import { VoiceFeedback, VoiceMicrophone, VoiceRecordingBar } from './compose/VoiceInput'
import { simulatedPhoneChrome } from './webChrome'
import { subscribeWebKeyboard } from './webKeyboard'

/** 网页预览里模拟 iPhone 的 Home 指示条高度，原生端和 H5 用真实安全区。 */
export function useBottomInset() {
  const insets = useSafeAreaInsets()
  return simulatedPhoneChrome ? Math.max(insets.bottom, 34) : Math.max(insets.bottom, 12)
}

/** 键盘弹起时输入框贴着键盘，不再留 Home 指示条的空隙。 */
function useKeyboardVisible() {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (Platform.OS === 'web') return subscribeWebKeyboard(setVisible)
    const subscriptions = [
      Keyboard.addListener('keyboardDidShow', () => setVisible(true)),
      Keyboard.addListener('keyboardDidHide', () => setVisible(false)),
    ]
    if (Platform.OS === 'ios') {
      subscriptions.push(
        Keyboard.addListener('keyboardWillShow', () => setVisible(true)),
        Keyboard.addListener('keyboardWillHide', () => setVisible(false))
      )
    }
    return () => subscriptions.forEach(item => item.remove())
  }, [])
  return visible
}

/** 小胶囊：视觉 32 高，点按区域 44 高。 */
function Pill({
  label,
  accessibilityLabel,
  onPress,
  removable = true,
  icon,
  mono,
}: {
  label: string
  accessibilityLabel: string
  onPress(): void
  removable?: boolean
  icon?: ReactNode
  mono?: boolean
}) {
  const colors = useColors()
  const Body = mono ? Mono : Text
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={{ height: 44, justifyContent: 'center' }}
    >
      <View
        style={{
          height: 32,
          paddingLeft: 11,
          paddingRight: removable ? 8 : 11,
          borderRadius: 16,
          backgroundColor: colors.runTint,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
        }}
      >
        {icon}
        <Body numberOfLines={1} style={{ maxWidth: 180, fontSize: 13, fontWeight: '600', color: colors.run }}>
          {label}
        </Body>
        {removable ? <Icon name="x" size={13} color={colors.run} strokeWidth={2.6} /> : null}
      </View>
    </Pressable>
  )
}

function AttachmentChip({ attachment, onRemove, onPreview }: { attachment: ComposerAttachment; onRemove(): void; onPreview(): void }) {
  const colors = useColors()
  const remove = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`移除 ${attachment.name}`}
      hitSlop={10}
      onPress={onRemove}
      style={{
        position: 'absolute',
        top: -6,
        right: -6,
        width: 22,
        height: 22,
        borderRadius: 11,
        backgroundColor: colors.ink,
        alignItems: 'center',
        justifyContent: 'center',
        boxShadow: `0 0 0 2px ${colors.card}`,
      }}
    >
      <Icon name="x" size={10} color={colors.bg} strokeWidth={3.5} />
    </Pressable>
  )
  const uri = attachmentImageUri(attachment)
  if (uri)
    return (
      <View style={{ width: 52, height: 52 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={`预览 ${attachment.name}`} onPress={onPreview}>
          <Image
            source={{ uri }}
            style={{ width: 52, height: 52, borderRadius: 12, backgroundColor: colors.fill }}
          />
        </Pressable>
        {remove}
      </View>
    )
  return (
    <View
      style={{
        height: 52,
        maxWidth: 220,
        borderRadius: 12,
        backgroundColor: colors.fill,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 12,
      }}
    >
      <Icon name={attachment.type === 'image' ? 'image' : 'file'} size={20} color={colors.ink2} />
      <View style={{ flexShrink: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '500', color: colors.ink }}>
          {attachment.name}
        </Text>
        <Mono style={{ fontSize: 12, color: colors.ink3 }}>{formatBytes(attachment.bytes)}</Mono>
      </View>
      {remove}
    </View>
  )
}

/** `/` 和 `@` 触发的悬浮候选卡：每行右侧是类型标签。 */
function CandidateCard({
  candidates,
  loading,
  error,
  references,
  onChoose,
}: {
  candidates: ComposerCandidate[]
  loading: boolean
  error: string
  references: ComposerReference[]
  onChoose(candidate: ComposerCandidate): void
}) {
  const colors = useColors()
  return (
    <View
      style={{
        backgroundColor: colors.card,
        borderRadius: 18,
        overflow: 'hidden',
        boxShadow: `0 1px 2px rgba(28,25,23,0.06), 0 10px 28px rgba(28,25,23,0.14), 0 0 0 1px ${colors.hair}`,
      }}
    >
      <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 232 }} contentContainerStyle={{ padding: 6 }}>
        {loading ? (
          <View style={{ padding: 14 }}>
            <Spinner size={16} />
          </View>
        ) : error ? (
          <Text style={{ padding: 14, color: colors.err }}>{error}</Text>
        ) : candidates.length ? (
          candidates.map((candidate) => {
            const reference = candidate.reference
            const active =
              !!reference && references.some((value) => value.kind === reference.kind && value.id === reference.id)
            const token = `${reference ? '@' : '/'}${reference?.displayName || candidate.name}`
            return (
              <Pressable
                key={reference ? reference.kind + ':' + reference.id : 'command:' + candidate.name}
                accessibilityRole="button"
                accessibilityLabel={`使用 ${token}，${candidate.description}，${candidateTypeLabel(candidate)}`}
                accessibilityState={{ selected: active }}
                onPress={() => onChoose(candidate)}
                style={({ pressed }) => ({
                  minHeight: 48,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 12,
                  backgroundColor: pressed || active ? colors.runTint : 'transparent',
                })}
              >
                <Mono numberOfLines={1} style={{ flexShrink: 0, maxWidth: '45%', fontSize: 14, fontWeight: '500', color: active ? colors.run : colors.ink }}>
                  {token}
                </Mono>
                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 14, color: colors.ink3 }}>
                  {candidate.description}
                </Text>
                {active ? <Icon name="check" size={16} color={colors.run} strokeWidth={2.4} /> : null}
                <View style={{ height: 22, paddingHorizontal: 7, borderRadius: 7, backgroundColor: colors.fill, justifyContent: 'center' }}>
                  <Text style={{ fontSize: 12, lineHeight: 16, color: colors.ink2 }}>{candidateTypeLabel(candidate)}</Text>
                </View>
              </Pressable>
            )
          })
        ) : (
          <Text style={{ padding: 14, color: colors.ink3 }}>没有匹配项</Text>
        )}
      </ScrollView>
    </View>
  )
}

/**
 * 运行胶囊：盾牌 + 「模型 · 强度」+ ⌄，不加底色。权限档位不靠颜色区分：全权限换成带感叹号的盾牌，
 * 切过去时另有确认框。运行中锁住时文字变淡、带锁。
 */
function RunPill({ run, onPress }: { run: ChatComposerRun; onPress(): void }) {
  const colors = useColors()
  const inactive = !!run.disabled || !!run.locked
  const muted = !!run.locked
  const iconColor = muted ? colors.ink3 : colors.ink2
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={runCapsuleA11y(run)}
      accessibilityState={{ disabled: inactive }}
      aria-disabled={inactive}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => ({
        height: 44,
        flexShrink: 1,
        justifyContent: 'center',
        opacity: run.disabled && !run.locked ? 0.45 : pressed ? 0.7 : 1,
      })}
    >
      <View style={{ height: 34, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {run.risk === 'danger' ? (
          <Glyph name="shield-alert" size={15} color={iconColor} strokeWidth={2} />
        ) : (
          <Icon name="shield" size={15} color={iconColor} strokeWidth={2} />
        )}
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, fontWeight: '500', color: muted ? colors.ink3 : colors.ink }}>
          {run.label}
        </Text>
        {run.locked ? (
          <Glyph name="lock" size={13} color={colors.ink3} strokeWidth={2.2} />
        ) : (
          <Icon name="chevron-down" size={12} color={colors.ink3} strokeWidth={2.4} />
        )}
      </View>
    </Pressable>
  )
}

export type ChatComposerRun = RunCapsule

type Catalog = {
  client: ApiClient
  scope: string
  entries: ComposerCandidate[]
  error?: string
}

/**
 * 新任务和追问共用的输入框：输入区在上，下面一行 ＋（带什么）…… 运行胶囊（怎么跑）+ 发送。
 * 已选的技能、团队、电脑和材料缩略图是输入区里的小胶囊。底部带一段向上渐隐，
 * 放在页面底部时内容可以在它下面滚动。
 */
export function ChatComposer({
  client,
  sessionId,
  workDir,
  runtime,
  runtimeCommands,
  runtimeImage,
  draft,
  onDraft,
  references,
  onReferences,
  attachments,
  onAttachments,
  team,
  onTeam,
  computer,
  lean,
  empty,
  busy,
  background = false,
  queueing = false,
  disabled,
  run,
  onOpenRun,
  onBrowser,
  onSend,
  onStop,
  onError,
  above,
  caption,
  onHeight,
}: {
  client: ApiClient | null
  sessionId?: string
  workDir?: string
  runtime?: RuntimeConfig
  runtimeCommands?: SkillCommand[]
  runtimeImage?: boolean
  draft: string
  onDraft(value: string): void
  references: ComposerReference[]
  onReferences(value: ComposerReference[]): void
  attachments: ComposerAttachment[]
  onAttachments(value: ComposerAttachment[]): void
  team: boolean
  onTeam(value: boolean): void
  /** Computer authorization; the current message's selection lives in references. */
  computer: ComputerUse
  lean: boolean
  empty: boolean
  busy: boolean
  /** 这一轮已结束、团队成员还在跑：没内容时这个键是停止。 */
  background?: boolean
  queueing?: boolean
  disabled: boolean
  run: ChatComposerRun
  onOpenRun(): void
  onBrowser?(): void
  /** Returns true when the page took the draft and is clearing it. */
  onSend(): boolean | void
  /** 运行中且输入框是空的，发送位变成停止键。 */
  onStop?(): void
  onError(message: string): void
  /** 输入框上方：通知、排队中的消息。 */
  above?: ReactNode
  /** 输入框上方的一行状态说明。 */
  caption?: ReactNode
  /** 整块（含渐隐区）的高度，页面给内容留底边距用。 */
  onHeight?(height: number): void
}) {
  const colors = useColors()
  const inset = useBottomInset()
  const keyboard = useKeyboardVisible()
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const [bringOpen, setBringOpen] = useState(false)
  const [tool, setTool] = useState<DraftTool>()
  const [undo, setUndo] = useState<{ tool: DraftTool; result: string }>()
  const [selection, setSelection] = useState({ start: draft.length, end: draft.length })
  // 网页版只在输入框自己挪光标（插入候选、语音、底单）时才把光标交给输入框：
  // 打字时每次都设光标，浏览器会打断拼音等输入法的组合输入。原生端照常受控。
  const [caret, setCaret] = useState<{ start: number; end: number } | null>(null)
  const moveCaret = (position: number) => {
    const next = { start: position, end: position }
    setSelection(next)
    setCaret(next)
  }
  // React Native applies the page's clear after a send only when JS has seen every change
  // the field made (it compares event counts), and Android drops it otherwise. Two ways a
  // keyboard commit beats it, both seen on an emulator with a fast last key and send tap:
  // - the commit lands while the finger is on the button: React renders it only after the
  //   tap, so the tap would send without it and clear against a stale count. `unrendered`
  //   holds the field's change until a render shows it; such a send waits for that render.
  // - the commit lands after the clear left JS: the field keeps the sent text plus the key
  //   and reports both. `sent` holds the text a send took from the focused field until the
  //   field shows it cleared (caret back at 0) or reports text no longer starting with it.
  const unrendered = useRef<string | null>(null)
  const sendWhenRendered = useRef(false)
  const sent = useRef<string | null>(null)
  const [catalog, setCatalog] = useState<Catalog>()
  const [sessions, setSessions] = useState<Catalog>()
  const [picking, setPicking] = useState<MaterialKind | null>(null)
  const picker = useRef<{ attempt?: object; active: boolean }>({ active: true })
  const [preview, setPreview] = useState<ImagePreviewSelection | null>(null)
  const voiceCanSend = !disabled && (!busy || queueing)
  const voice = useVoiceDictation({
    client,
    contextKey: `${client?.host.id ?? ''}:${sessionId ?? 'new'}:${workDir ?? ''}`,
    draft,
    selection,
    blocked: disabled || !!picking,
    canSend: voiceCanSend,
    onDraft: (text, cursor) => {
      onDraft(text)
      moveCaret(cursor)
    },
    onSubmit: onSend,
    focus: () => requestAnimationFrame(() => input.current?.focus()),
  })
  const trigger = composerTrigger(draft, selection.start, selection.end)
  const showCandidates = !voice.live && !bringOpen && !tool && !disabled && !!trigger
  const needsCatalog = bringOpen || showCandidates
  const providerId = runtime?.providerId
  const hasRuntime = !!runtime
  const scope = JSON.stringify([sessionId, workDir, providerId, runtime?.modelId, hasRuntime, lean, runtimeCommands !== undefined])
  const currentTool = tool?.client === client && tool?.scope === scope && tool.draft === draft && !disabled ? tool : undefined
  const canUndo = !!undo && undo.tool.client === client && undo.tool.scope === scope && undo.result === draft
  useEffect(() => {
    if (tool && !currentTool) setTool(undefined)
    if (undo && !canUndo) setUndo(undefined)
  }, [tool, currentTool, undo, canUndo])
  const loaded = catalog?.client === client && catalog?.scope === scope ? catalog : undefined
  const candidates = runtimeCommands ?? loaded?.entries ?? []
  const catalogError = runtimeCommands === undefined ? loaded?.error ?? '' : ''
  const loading = !!client && needsCatalog && runtimeCommands === undefined && !loaded
  const lookup = !!client && showCandidates && trigger.kind === '@' && runtimeCommands === undefined
  const choices = lookup && sessions?.client === client && sessions.scope === scope ? sessions : undefined
  const matches = filterComposerCandidates(choices ? [...candidates, ...choices.entries] : candidates, trigger)
  const afterBring = useRef<{ open?: () => void }>({})
  const referenceState = useRef({ references, onReferences, client, scope, runtimeCommands, currentTool, draft, undo,
    disabled, attachments, onAttachments, selection, showCandidates, choices, loaded })
  useEffect(() => {
    referenceState.current = { references, onReferences, client, scope, runtimeCommands, currentTool, draft, undo,
      disabled, attachments, onAttachments, selection, showCandidates, choices, loaded }
    return () => { referenceState.current.currentTool = undefined }
  }, [references, onReferences, client, scope, runtimeCommands, currentTool, draft, undo, disabled, attachments, onAttachments,
    selection, showCandidates, choices, loaded])
  useEffect(() => {
    const owner = picker.current
    owner.active = true
    setPicking(null)
    return () => {
      owner.active = false
      owner.attempt = undefined
    }
  }, [client, scope, runtimeImage])
  function currentCatalog() {
    const current = referenceState.current
    return picker.current.active && current.client === client && current.scope === scope && current.runtimeCommands === runtimeCommands
  }
  useEffect(() => {
    if (!client || !needsCatalog || runtimeCommands !== undefined) return
    const controller = new AbortController()
    queueMicrotask(() => {
      if (!controller.signal.aborted) setCatalog(undefined)
    })
    loadComposerCandidates(
      client,
      { sessionId, workDir, runtime: hasRuntime ? { providerId: providerId ?? null, modelId: '' } : undefined, lean },
      controller.signal
    )
      .then((value) => {
        if (!controller.signal.aborted) setCatalog({ client, scope, entries: value })
      })
      .catch((e) => {
        if (!controller.signal.aborted) setCatalog({ client, scope, entries: [], error: errorText(e) })
      })
    return () => controller.abort()
  }, [client, sessionId, workDir, providerId, hasRuntime, lean, needsCatalog, runtimeCommands, scope])
  useEffect(() => {
    if (!client || !lookup) return
    const controller = new AbortController()
    const { signal } = controller
    void loadSessionChoices(client, sessionId, signal).then(rows => {
      if (signal.aborted) return
      const entries = rows.map(reference => ({
        kind: reference.kind, name: reference.id, description: reference.description, reference,
      }))
      setSessions({ client, scope, entries })
    }).catch(error => {
      if (!signal.aborted) setSessions({ client, scope, entries: [], error: errorText(error) })
    })
    return () => {
      controller.abort()
      setSessions(undefined)
    }
  }, [client, sessionId, scope, lookup])

  const hasContent = !!draft.trim() || attachments.length > 0 || references.length > 0
  const slot = sendSlot({
    hasContent,
    busy,
    background,
    queueing,
    disabled,
    picking: !!picking,
    canStop: !!onStop,
    starting: !sessionId,
  })

  function addReference(reference: ComposerReference) {
    const current = referenceState.current
    const next = mergeComposerReferences(current.references, [reference])
    if (reference.kind === 'session') {
      if (!client || reference.hostId !== client.host.id || runtimeCommands !== undefined) return false
      try {
        sessionTargets(next, client.host.id, sessionId)
      } catch (error) {
        onError(errorText(error))
        return false
      }
    }
    current.onReferences(next)
    return true
  }
  function choose(candidate: ComposerCandidate) {
    const current = referenceState.current
    if (!currentCatalog() || current.disabled || !showCandidates || (unrendered.current ?? current.draft) !== draft ||
        (unrendered.current === null && (!current.showCandidates || current.selection !== selection))) return
    if (candidate.reference?.kind === 'session') {
      if (!choices || current.choices !== choices || !choices.entries.includes(candidate)) return
    } else if (current.loaded !== loaded) return
    if (candidate.reference && !addReference(candidate.reference)) return
    const next = insertComposerCandidate(draft, trigger, candidate)
    onDraft(next.text)
    moveCaret(next.cursor)
    requestAnimationFrame(() => input.current?.focus())
  }
  async function pick(kind: MaterialKind) {
    if (picker.current.attempt || !currentCatalog() || referenceState.current.disabled) return
    const attempt = {}
    picker.current.attempt = attempt
    setPicking(kind)
    try {
      const next = await pickChatMaterial(kind)
      if (picker.current.attempt !== attempt || !next.length) return
      const current = referenceState.current
      current.onAttachments([...current.attachments, ...next])
      setBringOpen(false)
    } catch (e) {
      if (picker.current.attempt === attempt) onError(errorText(e))
    } finally {
      if (picker.current.attempt === attempt) {
        picker.current.attempt = undefined
        setPicking(null)
      }
    }
  }
  function press() {
    // Once only: a page that does not take the change must not hold the send forever.
    if (!sendWhenRendered.current && unrendered.current !== null && unrendered.current !== draft) {
      sendWhenRendered.current = true
      return
    }
    sendWhenRendered.current = false
    if (slot.kind === 'stop') return onStop?.()
    if (runtimeCommands === undefined && runShortcut(draft, references.length > 0 || attachments.length > 0)) {
      onDraft('')
      onOpenRun()
      return
    }
    const taken = onSend() === true
    // Only a focused field can have a key in flight, and only a caret away from 0 shows
    // the clear landing (selection events need focus and a change).
    sent.current =
      taken &&
      Platform.OS === 'android' &&
      draft &&
      input.current?.isFocused() &&
      (selection.start > 0 || selection.end > 0)
        ? draft
        : null
  }
  /** A change reported by the field; keys typed on top of the sent text keep only themselves. */
  function fieldText(value: string) {
    const taken = sent.current
    if (taken === null) return value
    if (value.startsWith(taken)) return value.slice(taken.length)
    sent.current = null
    return value
  }
  useEffect(() => {
    // Effects of an older render can run after newer changes were reported.
    if (unrendered.current !== draft) return
    unrendered.current = null
    if (sendWhenRendered.current) press()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per rendered draft
  }, [draft])
  function openBring() {
    input.current?.blur()
    afterBring.current.open = undefined
    setBringOpen(true)
  }
  function leaveBring(open: () => void) {
    if (!currentCatalog()) return
    setBringOpen(false)
    if (Platform.OS === 'ios' && bringOpen) afterBring.current.open = open
    else open()
  }
  function openTool(kind: DraftTool['kind']) {
    if (!client || disabled) return
    leaveBring(() => {
      const current = referenceState.current
      if (currentCatalog() && !current.disabled && current.draft === draft) {
        setTool({ kind, client, scope, draft, target: sessionId ? undefined : runtime })
      }
    })
  }
  function closeTool() {
    const current = referenceState.current
    if (!currentTool || current.currentTool !== currentTool || current.draft !== draft || !currentCatalog()) return false
    current.currentTool = undefined
    setTool(undefined)
    return true
  }
  function replaceDraft(value: string) {
    onDraft(value)
    moveCaret(value.length)
    setBringOpen(false)
    setTool(undefined)
  }

  const chips = attachments.length > 0 || references.length > 0 || team
  return (
    <View
      onLayout={(event) => onHeight?.(event.nativeEvent.layout.height)}
      style={{ paddingTop: 22, paddingHorizontal: 12, paddingBottom: keyboard ? 10 : inset, gap: 8 }}
    >
      <LinearGradient
        pointerEvents="none"
        colors={[`${colors.bg}00`, colors.bg]}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 22 }}
      />
      <View
        pointerEvents="none"
        style={{ position: 'absolute', top: 22, left: 0, right: 0, bottom: 0, backgroundColor: colors.bg }}
      />
      {above}
      {caption ? (
        typeof caption === 'string' ? (
          <Text style={{ paddingHorizontal: 8, fontSize: 12, lineHeight: 16, color: colors.ink3 }}>{caption}</Text>
        ) : (
          caption
        )
      ) : null}
      {showCandidates ? (
        <CandidateCard
          candidates={matches}
          loading={!matches.length && (loading || (lookup && !choices))}
          error={matches.length ? '' : catalogError || choices?.error || ''}
          references={references}
          onChoose={choose}
        />
      ) : null}
      <View
        style={{
          backgroundColor: colors.card,
          borderRadius: 22,
          paddingHorizontal: 6,
          paddingTop: chips ? 10 : 6,
          paddingBottom: 4,
          boxShadow: `0 1px 2px rgba(28,25,23,0.05), 0 6px 20px rgba(28,25,23,0.10), 0 0 0 1px ${colors.hair}`,
        }}
      >
        {chips ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            style={{ flexGrow: 0 }}
            contentContainerStyle={{ alignItems: 'center', gap: 10, paddingTop: 8, paddingBottom: 2, paddingLeft: 10, paddingRight: 14 }}
          >
            {attachments.map((attachment, index) => (
              <AttachmentChip
                key={attachment.id}
                attachment={attachment}
                onRemove={() => onAttachments(attachments.filter((value) => value.id !== attachment.id))}
                onPreview={() => {
                  Keyboard.dismiss()
                  setPreview(attachmentImageSelection(attachments, index))
                }}
              />
            ))}
            {references.map((reference) => (
              <Pill
                key={`${reference.kind}:${reference.id}`}
                label={isComputerUseReference(reference) ? '操作电脑' : `@${reference.displayName || reference.name}`}
                accessibilityLabel={isComputerUseReference(reference) ? '移除 操作电脑' :
                  (reference.kind === 'session' ? '移除会话 ' : '移除技能 ') + (reference.displayName || reference.name)}
                onPress={() =>
                  onReferences(references.filter((value) => value.kind !== reference.kind || value.id !== reference.id))
                }
                icon={isComputerUseReference(reference) ? <Glyph name="monitor" size={14} color={colors.run} strokeWidth={2} /> : undefined}
              />
            ))}
            {team ? (
              <Pill
                label="团队"
                accessibilityLabel="关闭这条消息的 Agent 团队"
                onPress={() => onTeam(false)}
                icon={<Icon name="users" size={14} color={colors.run} strokeWidth={2} />}
              />
            ) : null}
          </ScrollView>
        ) : null}
        <TextInput
          ref={input}
          accessibilityLabel={sessionId ? '消息' : '新任务内容'}
          value={draft}
          multiline
          editable={!disabled && !voice.live}
          onChangeText={(reported) => {
            voice.edited()
            const value = fieldText(reported)
            const cursor =
              value === reported
                ? Math.min(value.length, Math.max(0, selection.end + value.length - draft.length))
                : value.length
            unrendered.current = value
            onDraft(value)
            setSelection({ start: cursor, end: cursor })
            setCaret(null)
          }}
          selection={
            Platform.OS === 'web'
              ? caret ?? undefined
              : {
                  start: Math.min(selection.start, draft.length),
                  end: Math.min(selection.end, draft.length),
                }
          }
          onSelectionChange={({ nativeEvent }) => {
            // The caret back at 0 after a send: the clear landed.
            if (nativeEvent.selection.start === 0 && nativeEvent.selection.end === 0) sent.current = null
            setSelection(nativeEvent.selection)
            setCaret(null)
          }}
          placeholder={composerPlaceholder({ queueing, empty })}
          placeholderTextColor={colors.ink3}
          {...(Platform.OS === 'web' ? { rows: 1 } : {})}
          style={{
            // Keep the draft and caret mounted while the recording surface
            // takes its place; completion restores this same editable field.
            display: voice.live ? 'none' : 'flex',
            minHeight: 44,
            maxHeight: 136,
            height: Platform.OS === 'ios' && !draft ? 44 : undefined,
            paddingHorizontal: 10,
            paddingTop: 10,
            paddingBottom: 10,
            fontSize: 16,
            lineHeight: 23,
            color: colors.ink,
          }}
        />
        <VoiceFeedback voice={voice} blocked={disabled} onError={onError} />
        {voice.live ? <VoiceRecordingBar voice={voice} canSend={voiceCanSend} /> : <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="添加：技能、命令、材料"
            accessibilityState={{ expanded: bringOpen }}
            onPress={openBring}
            style={({ pressed }) => ({
              width: 44,
              height: 44,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.5 : 1,
            })}
          >
            <Icon name="plus" size={22} color={colors.ink} strokeWidth={2} />
          </Pressable>
          <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
            <RunPill run={run} onPress={onOpenRun} />
          </View>
          <VoiceMicrophone
            blocked={!client || disabled || !!picking}
            onPress={() => {
              input.current?.blur()
              Keyboard.dismiss()
              void voice.start()
            }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={slot.label}
            accessibilityState={{ disabled: !slot.enabled }}
            disabled={!slot.enabled}
            onPress={press}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            {/* 一直是墨色实心圆：没内容时点了不动，不另外变灰；只有有内容却发不出去（断线、配置待确认）才变淡。 */}
            <View
              style={{
                width: 36,
                height: 36,
                borderRadius: 18,
                backgroundColor: colors.btn,
                opacity: slot.kind === 'blocked' ? 0.35 : 1,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {slot.kind === 'stop' ? (
                <Icon name="stop" size={14} color={colors.btnInk} />
              ) : (
                <Icon name="arrow-up" size={18} color={colors.btnInk} strokeWidth={2.4} />
              )}
            </View>
          </Pressable>
        </View>}
      </View>
      <BringSheet
        key={JSON.stringify([client?.host.id, scope, runtimeCommands?.map(item => item.name)])}
        visible={bringOpen}
        onClose={() => setBringOpen(false)}
        onDismiss={() => {
          const { open } = afterBring.current
          afterBring.current.open = undefined
          open?.()
        }}
        client={client}
        workDir={workDir}
        lean={lean || runtimeCommands !== undefined}
        images={runtimeImage}
        candidates={candidates}
        loading={loading}
        error={catalogError}
        references={references.filter(ref => ref.kind !== 'session')}
        actions={
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16, paddingTop: 6 }}>
            {client && !disabled && runtimeCommands === undefined ? (
              <TextButton title="引用会话" onPress={() => openTool('sessions')} />
            ) : null}
            {onBrowser ? <TextButton title="浏览器" onPress={() => leaveBring(() => {
              if (currentCatalog()) onBrowser()
            })} /> : null}
            {client && !disabled && !!draft.trim() ? (
              <TextButton title="优化草稿" onPress={() => openTool('optimize')} />
            ) : null}
            {canUndo && !disabled ? (
              <TextButton title="还原原稿" onPress={() => {
                const current = referenceState.current
                if (currentCatalog() && !current.disabled && current.undo === undo && current.draft === undo.result)
                  replaceDraft(undo.tool.draft)
              }} />
            ) : null}
          </View>
        }
        draft={draft}
        picking={picking}
        onPick={(kind) => void pick(kind)}
        team={team}
        onTeam={onTeam}
        computer={computer}
        onComputerSelected={(value) => {
          if (!currentCatalog()) return
          const current = referenceState.current
          current.onReferences(withComputerUseReference(current.references, value))
        }}
        onApply={(next) => {
          if (!currentCatalog()) return
          onDraft(next.draft)
          onReferences(mergeComposerReferences(next.references, references.filter(ref => ref.kind === 'session')))
          moveCaret(next.draft.length)
          setBringOpen(false)
          requestAnimationFrame(() => input.current?.focus())
        }}
      />
      {currentTool ? (
        <DraftTools tool={currentTool} sessionId={sessionId} onClose={closeTool}
          onSelect={ref => {
            if (closeTool() && ref.kind === 'session') addReference(ref)
          }}
          onApply={result => {
            if (!closeTool()) return
            setUndo({ tool: currentTool, result })
            replaceDraft(result)
          }} />
      ) : null}
      {preview ? <ImagePreview {...preview} onClose={() => setPreview(null)} /> : null}
    </View>
  )
}
