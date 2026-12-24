import { useEffect, useMemo, useState } from 'react'
import { Pressable, View } from 'react-native'
import type { ChatState } from '../../core/chat'
import { gitStatusRows, loadChatGit, loadWorktree, worktreeRows, type ChatGitStatus } from '../../core/chatGit'
import { loadWorkflowHistory, mergeWorkflowHistory, workflowNotifications, type ChatWorkflow } from '../../core/chatWorkflows'
import type { ApiClient } from '../../core/client'
import { Callout, Card, Mono, Sheet, Spinner, TextButton, useColors } from '../kit'
import { Text } from '../Text'

type Source = {
  client?: ApiClient | null
  sessionId: string
  syncEpoch: number
}

export function useChatGit({ client, sessionId, syncEpoch, details }: Source & { details: boolean }) {
  const [revision, refresh] = useState(0)
  const [result, setResult] = useState<Source & { request: object; git: ChatGitStatus }>()
  const same = result?.client === client && result?.sessionId === sessionId && result.syncEpoch === syncEpoch
  // Opening and refreshing request PR data. A closed sheet keeps just the branch for the title.
  const request = useMemo(() => ({ client, sessionId, syncEpoch, details, revision }), [client, sessionId, syncEpoch, details, revision])
  const needed = details || !same
  useEffect(() => {
    if (!client || !needed || (!syncEpoch && !details)) return
    const controller = new AbortController()
    const publish = (git: ChatGitStatus) => {
      if (!controller.signal.aborted) setResult({ client, sessionId, syncEpoch, request, git })
    }
    void loadChatGit(client, sessionId, details, controller.signal).then(publish, () => publish({ state: 'error' }))
    return () => controller.abort()
  }, [client, sessionId, syncEpoch, details, needed, request])
  const git = same ? result.git : undefined
  return {
    branch: git && 'branch' in git ? git.branch : null,
    git: same && result.request === request ? git : undefined,
    reload: () => refresh(value => value + 1),
  }
}

export function GitSheet({ client, sessionId, git, reload, onClose }: {
  client?: ApiClient | null
  sessionId?: string
  git?: ChatGitStatus
  reload(): void
  onClose(): void
}) {
  const colors = useColors()
  const [extra, setExtra] = useState<{
    client: ApiClient; sessionId: string; git: ChatGitStatus; rows: [string, string][]
  }>()
  useEffect(() => {
    if (!client || !sessionId || git?.state !== 'ok') return
    const controller = new AbortController()
    void loadWorktree(client, sessionId, controller.signal).then(tree => {
      if (!controller.signal.aborted) setExtra({ client, sessionId, git, rows: worktreeRows(tree) })
    }).catch(() => {})
    return () => controller.abort()
  }, [client, sessionId, git])
  const details = git?.state === 'legacy' ? worktreeRows(git.worktree)
    : extra && extra.client === client && extra.sessionId === sessionId && extra.git === git ? extra.rows : []
  return (
    <Sheet visible onClose={onClose} title="Git" right={<TextButton title="刷新" onPress={reload} />}>
      {git ? (
        <Card>
          {[...gitStatusRows(git), ...details].map(([label, value]) => (
            <View key={label} style={{ minHeight: 44, gap: 4 }}>
              <Text style={{ fontSize: 13, color: colors.ink3 }}>{label}</Text>
              <Mono selectable style={{ fontSize: 14, lineHeight: 20, color: colors.ink }}>{value}</Mono>
            </View>
          ))}
        </Card>
      ) : <Spinner />}
    </Sheet>
  )
}

const statuses = { running: '运行中', completed: '已完成', stopped: '已停止', failed: '失败' }
const steps = { start: '已启动', progress: '运行中', done: '已完成', error: '失败' }
const planStates = { pending: '待处理', in_progress: '进行中', completed: '已完成' }

function WorkflowCard({ run, initial, onAgent }: { run: ChatWorkflow; initial: boolean; onAgent?(id: string): void }) {
  const [open, setOpen] = useState(initial)
  const colors = useColors()
  const phases = new Map<number, string>()
  const agents = run.progress.filter(row => row.type === 'workflow_agent')
  for (const row of run.progress) {
    if (row.type === 'workflow_phase') phases.set(row.index, row.title)
  }
  const status = statuses[run.status]
  const color = { completed: colors.ok, failed: colors.err, running: colors.run, stopped: colors.ink3 }[run.status]
  const stamp = run.startedAt && run.startedAt < 8.64e15 ? new Date(run.startedAt).toLocaleString() : undefined
  const subtitle = [stamp, run.ownerAgentId, agents.length ? agents.length + ' 个成员' : undefined].filter(Boolean).join(' · ')
  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(value => !value)}
        style={{ gap: 5, minHeight: 44, justifyContent: 'center' }}
      >
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <Text style={{ flex: 1, fontSize: 16, fontWeight: '600', color: colors.ink }}>{run.name}</Text>
          <Text style={{ fontSize: 14, color }}>{status}</Text>
        </View>
        {subtitle ? <Text style={{ fontSize: 13, color: colors.ink3 }}>{subtitle}</Text> : null}
      </Pressable>
      {open ? (
        <>
          <Mono selectable style={{ color: colors.ink3, fontSize: 12 }}>{run.runId ?? run.taskId}</Mono>
          {agents.slice().sort((a, b) => a.index - b.index).map(agent => {
            const phase = agent.phaseTitle ?? phases.get(agent.phaseIndex ?? -1)
            return (
              <View key={agent.index} style={{ gap: 3 }}>
                <Text style={{ color: colors.ink, fontSize: 14, lineHeight: 21 }}>
                  {[phase, agent.label, agent.skipped ? '已跳过' : steps[agent.state]].filter(Boolean).join(' · ')}
                </Text>
                {agent.error ? <Text selectable style={{ color: colors.err }}>{agent.error}</Text> : null}
                {agent.agentId && onAgent ? <TextButton title="查看成员记录" onPress={() => onAgent(agent.agentId!)} /> : null}
              </View>
            )
          })}
          {!agents.length && [...phases].map(([index, title]) => (
            <Text key={index} style={{ color: colors.ink2 }}>{title}</Text>
          ))}
          {run.error ? <Callout tone="error">{run.error}</Callout> : null}
          {run.result ? <Text selectable style={{ color: colors.ink, lineHeight: 21 }}>{run.result}</Text> : null}
        </>
      ) : null}
    </Card>
  )
}

export function WorkflowSheet({ client, sessionId, syncEpoch, backgroundKey, runs, notifications, plan, onClose, onAgent }: Source & {
  backgroundKey: string
  runs?: ChatWorkflow[]
  notifications?: unknown[]
  plan?: ChatState['runtimePlan']
  onAgent?(id: string): void
  onClose(): void
}) {
  const colors = useColors()
  const [revision, refresh] = useState(0)
  const [history, setHistory] = useState<Source & { runs?: ChatWorkflow[]; request: object }>()
  const request = useMemo(() => ({ backgroundKey, revision }), [backgroundKey, revision])
  useEffect(() => {
    if (!client) return
    const controller = new AbortController()
    const settle = (runs?: ChatWorkflow[]) => {
      if (!controller.signal.aborted) setHistory({ client, sessionId, syncEpoch, runs, request })
    }
    void loadWorkflowHistory(client, sessionId, controller.signal).then(settle, () => settle())
    return () => controller.abort()
  }, [client, sessionId, syncEpoch, request])
  const current = history?.client === client && history?.sessionId === sessionId && history.syncEpoch === syncEpoch
    ? history : undefined
  const loading = !!client && current?.request !== request
  const cached = useMemo(() => workflowNotifications(notifications), [notifications])
  const workflows = useMemo(() => mergeWorkflowHistory(runs ?? [], mergeWorkflowHistory(current?.runs ?? [], cached)),
    [runs, current?.runs, cached])
  return (
    <Sheet
      visible title={plan?.length ? '计划与工作流' : '工作流'} onClose={onClose}
      right={<TextButton title="刷新" onPress={() => refresh(value => value + 1)} />}
    >
      {plan?.length ? (
        <Card>
          <Text accessibilityRole="header" style={{ color: colors.ink, fontWeight: '600' }}>当前计划</Text>
          {plan.map((item, index) => (
            <Text key={index} style={{ color: item.status === 'in_progress' ? colors.run : colors.ink2, lineHeight: 21 }}>
              {planStates[item.status] + ' · ' + item.content}
            </Text>
          ))}
        </Card>
      ) : null}
      {loading ? <Spinner /> : !current?.runs ? <Callout>暂时无法读取工作流历史。</Callout> : null}
      {workflows.length === 0 && current?.runs && !loading ? (
        <Text style={{ color: colors.ink3, paddingVertical: 16 }}>这个会话还没有工作流。</Text>
      ) : null}
      {workflows.map((run, index) => (
        <WorkflowCard key={JSON.stringify([run.ownerAgentId, run.runId, run.taskId])} run={run} initial={index === 0} onAgent={onAgent} />
      ))}
    </Sheet>
  )
}
