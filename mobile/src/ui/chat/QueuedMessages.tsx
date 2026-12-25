import { View } from 'react-native'
import { Text } from '../Text'
import { type } from '../palette'
import { TextButton, useColors } from '../kit'
import type { QueuedMessage } from './queue'

/**
 * 运行中排队的追加消息：一行一条，可以立即引导进这一轮，也可以撤回到输入框。
 * 上一轮出错或没确认送达时暂停自动发送，给出原因，由用户决定发还是撤回。
 */
export function QueuedMessages({
  items,
  paused,
  onWithdraw,
  onSendNow,
  onGuide,
  guiding,
  guideDisabled,
}: {
  items: QueuedMessage[]
  paused?: string
  onWithdraw(id: string): void
  onSendNow(id: string): void
  onGuide(id: string): void
  /** 这一轮正在运行：显示「引导」。 */
  guiding?: boolean
  /** 有决定在等、配置未确认或连接没就绪时不能引导。 */
  guideDisabled?: boolean
}) {
  const colors = useColors()
  if (!items.length) return null
  return (
    <View style={{ gap: 6 }}>
      {paused ? (
        <Text style={{ ...type.meta, color: colors.attn, paddingHorizontal: 4 }}>
          {paused}
        </Text>
      ) : null}
      {items.map((item, index) => (
        <View
          key={item.id}
          style={{
            minHeight: 48,
            borderRadius: 14,
            backgroundColor: colors.card,
            boxShadow: `inset 0 0 0 1px ${colors.hair}`,
            paddingLeft: 12,
            paddingRight: 4,
            paddingVertical: 6,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text style={{ ...type.caption, color: colors.ink3 }}>
              {paused ? '排队中 · 暂停' : '排队中 · 这一轮结束后发送'}
              {item.attachments.length ? ` · ${item.attachments.length} 个材料` : ''}
              {item.team ? ' · 团队' : ''}
            </Text>
            <Text numberOfLines={1} style={{ ...type.sub, color: colors.ink }}>
              {item.text || item.references?.map((reference) => `@${reference.displayName || reference.name}`).join(' ') || '（只有材料）'}
            </Text>
          </View>
          {guiding ? (
            <QueueAction
              label="引导"
              strong
              disabled={guideDisabled}
              onPress={() => onGuide(item.id)}
              a11y={`立即引导排队的消息：${item.text}`}
            />
          ) : paused && index === 0 ? (
            <QueueAction label="发送" strong onPress={() => onSendNow(item.id)} a11y={`现在发送排队的消息：${item.text}`} />
          ) : null}
          <QueueAction label="撤回" onPress={() => onWithdraw(item.id)} a11y={`撤回排队的消息：${item.text}`} />
        </View>
      ))}
    </View>
  )
}

function QueueAction({
  label,
  onPress,
  strong,
  disabled,
  a11y,
}: {
  label: string
  onPress(): void
  strong?: boolean
  disabled?: boolean
  a11y: string
}) {
  return (
    <TextButton
      title={label}
      accessibilityLabel={a11y}
      strong={strong}
      disabled={disabled}
      hitSlop={6}
      fontSize={type.sub.fontSize}
      style={{ height: 36, paddingHorizontal: 10 }}
      onPress={onPress}
    />
  )
}
