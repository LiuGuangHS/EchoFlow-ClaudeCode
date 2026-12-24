import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { canPauseTeam, resumableMember } from '../../core/teamPlan'
import { Button, Callout, Card, Sheet, TextButton, useColors } from '../kit'
import { Text } from '../Text'
import type { TeamPlanController } from './useTeamPlan'

const labels: Record<string, string> = {
  running: '运行中', idle: '空闲', partial: '部分成员需要核对', paused: '已暂停',
  pausing: '正在暂停', resuming: '正在恢复', waiting_approval: '等待审批',
  start_failed: '启动失败', completed: '已完成', stopped: '已停止', unknown: '状态待核实',
}

export function TeamControlSheet({ team, ready, onClose }: {
  team: TeamPlanController
  ready: boolean
  onClose(): void
}) {
  const colors = useColors()
  const { plan, control, pending } = team
  const [selected, select] = useState<string[]>([])
  const [confirm, setConfirm] = useState(false)
  const resumable = control?.members.filter(resumableMember) ?? []
  const picked = resumable.filter(member => selected.includes(member.sessionId)).map(member => member.sessionId)
  const disabled = !ready || !!pending || control?.state === 'pausing' || control?.state === 'resuming'
  return (
    <Sheet visible title="团队与任务" onClose={onClose}
      right={<TextButton title="刷新" onPress={() => void team.reload()} />}>
      {team.error ? <Callout tone="error">{team.error}</Callout> : null}
      {!ready ? <Callout>连上电脑后再核对成员状态。</Callout> : null}
      {!plan || plan.state !== 'running' ? <Callout>团队状态已改变，请返回会话核对。</Callout> : (
        <View style={{ gap: 12 }}>
          <Text style={{ color: colors.ink, fontSize: 16, fontWeight: '600' }}>
            {[plan.teamName, control && labels[control.state]].filter(Boolean).join(' · ')}
          </Text>
          {control ? (
            <Card>
              {control.members.map(member => {
                const enabled = resumableMember(member) && !disabled
                const checked = picked.includes(member.sessionId)
                return (
                  <Pressable key={member.sessionId} disabled={!enabled}
                    accessibilityRole={resumableMember(member) ? 'checkbox' : 'text'}
                    accessibilityState={{ checked, disabled: !enabled }}
                    style={{ minHeight: 54, justifyContent: 'center', gap: 3 }}
                    onPress={() => select(previous => checked ? previous.filter(id => id !== member.sessionId) : [...previous, member.sessionId])}>
                    <Text style={{ color: checked ? colors.run : colors.ink, fontWeight: '600' }}>
                      {[member.name, labels[member.state] ?? labels.unknown, enabled && (checked ? '已选' : '可选')].filter(Boolean).join(' · ')}
                    </Text>
                    {member.requestIds.length ? <Text style={{ color: colors.attnInk }}>请先在会话中处理审批</Text> : null}
                    {plan.tasks.filter(task => task.ownerId === member.id).map(task => (
                      <Text key={task.id} style={{ color: colors.ink2 }}>{task.subject}</Text>
                    ))}
                  </Pressable>
                )
              })}
            </Card>
          ) : (
            <>
              <Callout>电脑暂未提供成员控制状态。</Callout>
              {plan.tasks.map(task => <Text key={task.id} style={{ color: colors.ink }}>{task.subject}</Text>)}
            </>
          )}
          {resumable.length ? (
            <Button title={picked.length ? '恢复选中的 ' + picked.length + ' 名成员' : '选择要恢复的成员'}
              disabled={disabled || !picked.length} busy={pending === 'resume'}
              onPress={() => void team.controlTeam('resume', picked)} />
          ) : null}
          {control && canPauseTeam(control) ? (
            <>
              <Button variant="secondary" disabled={disabled} busy={pending === 'pause'}
                title={confirm ? '确认暂停团队' : '暂停团队…'}
                onPress={() => {
                  if (confirm) void team.controlTeam('pause')
                  setConfirm(!confirm)
                }} />
              {confirm ? <TextButton title="取消" onPress={() => setConfirm(false)} /> : null}
            </>
          ) : null}
        </View>
      )}
    </Sheet>
  )
}
