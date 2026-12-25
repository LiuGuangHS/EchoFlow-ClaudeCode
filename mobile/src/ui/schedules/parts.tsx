import type { PropsWithChildren } from 'react'
import { TextInput, View } from 'react-native'
import { isClockValid, taskScheduleParts, type Tone } from '../../core/schedulesView'
import type { ScheduledTask } from '../../core/operations'
import { monoFont, type } from '../palette'
import { Dot, Mono, useColors } from '../kit'
import { Text } from '../Text'

export function useToneColor() {
  const colors = useColors()
  return (tone: Tone) =>
    tone === 'ok'
      ? colors.ok
      : tone === 'err'
        ? colors.err
        : tone === 'attn'
          ? colors.attnDot
          : tone === 'run'
            ? colors.run
            : colors.faint
}

/** “工作日 09:00 · 项目 · …”，时间用等宽；读不懂的 cron 原样等宽显示。 */
export function ScheduleLine({
  task,
  extras,
  size = 13,
  color,
}: {
  task: Pick<ScheduledTask, 'cron' | 'schedule'>
  extras: string[]
  size?: number
  color?: string
}) {
  const colors = useColors()
  const parts = taskScheduleParts(task)
  const tail = [task.schedule?.timeZone, ...extras].filter(Boolean).map((item) => ` · ${item}`).join('')
  return (
    <Text numberOfLines={1} style={{ fontSize: size, lineHeight: size + 5, color: color ?? colors.ink2 }}>
      {parts ? `${parts.repeat} ` : null}
      <Mono style={{ fontSize: size }}>{parts ? parts.time : task.schedule?.kind === 'cron' ? task.schedule.expression : task.cron}</Mono>
      {tail}
    </Text>
  )
}

/** 带圆点的一行状态文字（定时任务的最近运行）。 */
export function DotLine({ tone, text }: { tone: Tone; text: string }) {
  const colors = useColors()
  const toneColor = useToneColor()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Dot color={toneColor(tone)} size={6} />
      <Text
        numberOfLines={1}
        style={{ flexShrink: 1, ...type.meta, color: tone === 'err' ? colors.err : colors.ink3 }}
      >
        {text}
      </Text>
    </View>
  )
}

/** 分组表单的一行：左侧 64 宽标签，右侧内容。 */
export function FormRow({
  label,
  children,
  labelFlex,
  minHeight = 50,
}: PropsWithChildren<{ label: string; labelFlex?: boolean; minHeight?: number }>) {
  const colors = useColors()
  return (
    <View style={{ minHeight, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14 }}>
      <Text style={[{ fontSize: 16, color: colors.ink }, labelFlex ? { flex: 1 } : { width: 64 }]}>
        {label}
      </Text>
      {children}
    </View>
  )
}

/** 可编辑的 HH:mm 时间胶囊：fill 底、等宽；不合法时变红。 */
export function TimeField({
  value,
  onChangeText,
  editable = true,
  onSubmitEditing,
}: {
  value: string
  onChangeText(value: string): void
  editable?: boolean
  onSubmitEditing?(): void
}) {
  const colors = useColors()
  const invalid = !isClockValid(value)
  return (
    <TextInput
      accessibilityLabel="执行时间（HH:mm）"
      accessibilityHint={invalid ? '请输入有效时间，例如 09:00' : undefined}
      value={value}
      onChangeText={onChangeText}
      editable={editable}
      keyboardType="numbers-and-punctuation"
      maxLength={5}
      placeholder="09:00"
      placeholderTextColor={colors.ink3}
      selectTextOnFocus
      returnKeyType="done"
      onSubmitEditing={onSubmitEditing}
      style={{
        height: 34,
        width: 76,
        paddingHorizontal: 12,
        paddingVertical: 0,
        borderRadius: 9,
        backgroundColor: colors.fill,
        fontFamily: monoFont,
        fontSize: 16,
        textAlign: 'center',
        color: invalid ? colors.err : colors.ink,
      }}
    />
  )
}
