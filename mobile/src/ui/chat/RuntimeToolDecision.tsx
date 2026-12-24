import { ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { RuntimeApproval } from '../../core/chatRuntime'
import type { PermissionRequest } from '../../core/types'
import { Button, Card, CodeBlock, DiffView, TextButton, useColors } from '../kit'
import { Text } from '../Text'
import { approvalSubject, approvalTitle } from '../decision/decisionCopy'
import { fileChange } from '../decision/fileDiff'

/** Render the server-projected input, with the actual effects offered by this runtime. */
export function RuntimeToolDecision({ request, choices, ready, waiting, total, respond, onStop }: {
  request: PermissionRequest
  choices?: RuntimeApproval
  ready: boolean
  waiting?: string
  total: number
  respond(action: 'allow' | 'deny' | 'always'): void
  onStop(): void
}) {
  const colors = useColors()
  const insets = useSafeAreaInsets()
  const input = request.input && typeof request.input === 'object' && !Array.isArray(request.input)
    ? request.input as Record<string, unknown> : {}
  const change = fileChange(request.toolName, input)
  const subject = approvalSubject(request.toolName, input)
  const agent = request.toolName === 'Agent' && typeof input.prompt === 'string'
  const title = agent ? '想启动子 Agent' : request.toolName === 'RuntimeTool' ? '工具审批' : approvalTitle(request.toolName)
  return (
    <Card style={{ paddingBottom: Math.max(16, insets.bottom), borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Text accessibilityRole="header" style={{ flex: 1, color: colors.ink, fontSize: 16, fontWeight: '600' }}>
          {title}{total > 1 ? ' · 1 / ' + total : ''}
        </Text>
        <TextButton title="停止整个任务" onPress={onStop} />
      </View>
      <ScrollView style={{ maxHeight: change ? 260 : 180 }}>
        {typeof request.description === 'string' ? (
          <Text selectable style={{ color: colors.ink2, lineHeight: 21 }}>{request.description}</Text>
        ) : null}
        {agent ? (
          <Text selectable style={{ color: colors.ink, lineHeight: 21 }}>
            {[input.subagent_type, input.description, input.prompt].filter(value => typeof value === 'string').join('\n')}
          </Text>
        ) : request.toolName !== 'RuntimeTool' || !request.description ? (
          <CodeBlock prompt={subject.prompt}>{subject.text}</CodeBlock>
        ) : null}
        {change ? <DiffView lines={change.lines} numbers="single" /> : null}
      </ScrollView>
      {!waiting && choices?.alwaysLabel ? (
        <Button title={choices.alwaysLabel} variant="secondary" disabled={!ready} onPress={() => respond('always')} />
      ) : null}
      {waiting || (!choices?.allow && !choices?.deny && !choices?.alwaysLabel) ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.ink2 }}>
          {waiting || '请在电脑上处理此审批。'}
        </Text>
      ) : (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {choices.deny ? <Button title="拒绝" size="lg" variant="secondary" style={{ flex: 1 }}
            disabled={!ready} onPress={() => respond('deny')} /> : null}
          {choices.allow ? <Button title="仅允许这次" size="lg" style={{ flex: 1 }}
            disabled={!ready} onPress={() => respond('allow')} /> : null}
        </View>
      )}
    </Card>
  )
}
