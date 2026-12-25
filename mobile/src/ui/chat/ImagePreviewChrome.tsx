import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Text } from '../Text'
import { IconButton, TextButton } from '../kit'
import { dark, type } from '../palette'
import type { PreviewImage } from './attachmentPreview'

export const imagePreviewColors = dark

export function ImagePreviewHeader({ image, index, count, onClose }: {
  image: PreviewImage
  index: number
  count: number
  onClose(): void
}) {
  const inset = useSafeAreaInsets()
  return (
    <View style={{ paddingTop: inset.top + 8, paddingHorizontal: 16, paddingBottom: 8, backgroundColor: dark.bg, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={1} style={{ fontSize: 14, color: dark.ink }}>{image.name}</Text>
        <Text accessibilityLiveRegion="polite" style={{ fontSize: 12, color: dark.ink2 }}>{index + 1} / {count}</Text>
      </View>
      <IconButton label="关闭图片预览" onPress={onClose} icon="x" iconSize={24} color={dark.ink} hitSlop={0} />
    </View>
  )
}

export function ImagePreviewNavigation({ index, count, onSelect, hint }: {
  index: number
  count: number
  onSelect(index: number): void
  hint: string
}) {
  const inset = useSafeAreaInsets()
  return (
    <View style={{ paddingHorizontal: 16, paddingBottom: inset.bottom + 8, paddingTop: 8, backgroundColor: dark.bg, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {count > 1 ? (
        <IconButton
          label="上一张图片"
          icon="chevron-left"
          iconSize={24}
          color={dark.ink}
          hitSlop={0}
          disabled={index === 0}
          style={index === 0 ? { opacity: 0.3 } : undefined}
          onPress={() => onSelect(index - 1)}
        />
      ) : null}
      <Text style={{ flex: 1, textAlign: 'center', ...type.caption, color: dark.ink2 }}>{hint}</Text>
      {count > 1 ? (
        <IconButton
          label="下一张图片"
          icon="chevron-right"
          iconSize={24}
          color={dark.ink}
          hitSlop={0}
          disabled={index === count - 1}
          style={index === count - 1 ? { opacity: 0.3 } : undefined}
          onPress={() => onSelect(index + 1)}
        />
      ) : null}
    </View>
  )
}

export function ImagePreviewError({ onRetry }: { onRetry(): void }) {
  return (
    <View accessibilityRole="alert" style={{ padding: 20, alignItems: 'center', gap: 8, backgroundColor: dark.bg }}>
      <Text style={{ color: dark.ink, fontSize: 14, textAlign: 'center' }}>图片无法加载，请重试或关闭预览后重新选择。</Text>
      <TextButton
        title="重新加载"
        accessibilityLabel="重新加载图片"
        onPress={onRetry}
        strong
        fontSize={type.sub.fontSize}
        color={dark.ink}
        hitSlop={0}
        style={{ minHeight: 44, height: 'auto', paddingHorizontal: 20 }}
      />
    </View>
  )
}
