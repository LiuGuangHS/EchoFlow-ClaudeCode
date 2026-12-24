import { useState } from 'react'
import { ModelSelector } from '@/components/controls/ModelSelector'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { useTranslation, type TranslationKey } from '@/i18n'
import { CLAUDE_OFFICIAL_PROVIDER_ID } from '@/constants/openaiOfficialProvider'
import { useTeamPlanStore } from '@/stores/teamPlanStore'
import { formatDurationMs } from '@/lib/backgroundTasks'
import type { TeamMemberChoice, TeamRuntimeControl } from '@/api/teamPlans'
import type { RuntimeSelection } from '@/types/runtime'

const memberStatus: Record<TeamRuntimeControl['members'][number]['state'], TranslationKey> = {
  completed: 'agentTeams.phase.completed',
  waiting_approval: 'permission.awaitingApproval',
  start_failed: 'delegation.state.failed',
  resuming: 'delegation.launching',
  stopped: 'agentTeams.member.stopped',
  unknown: 'session.activity.status.unknown',
  idle: 'agentTeams.member.idle',
  running: 'agentTeams.member.working',
  paused: 'delegation.paused',
}

function selection(runtime: Required<TeamMemberChoice>['runtime']): RuntimeSelection {
  return {
    modelId: runtime.modelId,
    providerId: runtime.providerId === CLAUDE_OFFICIAL_PROVIDER_ID ? null : runtime.providerId,
    effortLevel: runtime.effortLevel as RuntimeSelection['effortLevel'],
  }
}

/** Mounted alongside the plan card, which owns the session's plan refresh. */
export function TeamRuntimeControls({ sessionId }: { sessionId: string }) {
  const entry = useTeamPlanStore(state => state.bySession[sessionId])
  if (!entry?.control || entry.plan?.state !== 'running') return null
  return <MemberSelection key={JSON.stringify([sessionId, entry.plan.incarnationId, entry.plan.planId, entry.control.revision])}
    sessionId={sessionId} control={entry.control} busy={entry.busy || entry.conflict} error={entry.error} />
}

function MemberSelection({ sessionId, control, busy, error }: {
  sessionId: string
  control: TeamRuntimeControl
  busy: boolean
  error: string | null
}) {
  const t = useTranslation()
  const apply = useTeamPlanStore(state => state.control)
  const [choices, setChoices] = useState<TeamMemberChoice[]>([])
  const selected = choices.filter(choice => control.members.some(member =>
    member.id === choice.id && member.sessionId === choice.sessionId && member.selectable))
  const disabled = busy || control.state === 'pausing' || control.state === 'resuming'
  const canPause = control.state === 'running' || control.state === 'partial'
  const held = control.members.filter(member => member.selectable || member.state === 'waiting_approval' || member.state === 'unknown')
  const showRoster = held.length > 0 || control.state === 'paused' || control.state === 'partial' || control.state === 'resuming'
  const canResume = control.members.some(member => member.selectable)
  return (
    <section className="@container min-w-0 rounded-[var(--radius-lg)] border border-[var(--color-border)] p-3"
      aria-label={t('teamPlan.roster')} aria-busy={disabled}>
      <div className="flex flex-wrap items-center gap-2">
        <span role="status" className="mr-auto text-xs text-[var(--color-text-secondary)]">
          {control.state === 'partial' ? `${t('delegation.paused')} · ${held.length}/${control.members.length}`
            : control.state === 'paused' ? t('delegation.paused') : disabled ? t('common.loading')
            : t('teamPlan.memberCount', { count: control.members.length })}
        </span>
        {canPause && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void apply(sessionId, 'pause')}>
          {t('agentTeams.replay.pause')}
        </Button>}
        {canResume && <Button size="sm" disabled={disabled || !selected.length}
          onClick={() => void apply(sessionId, 'resume', selected)}>
          {t('scheduledChat.resume')} · {t('teamPlan.selectedCount', { count: selected.length })}
        </Button>}
      </div>
      {error && <p className="mt-2 text-xs text-[var(--color-error)] [overflow-wrap:anywhere]" role="alert">{error}</p>}
      <div className="max-h-[min(40vh,24rem)] overflow-y-auto">
      {showRoster && control.members.map(member => {
        const choice = selected.find(item => item.sessionId === member.sessionId)
        const runtime = choice?.runtime ?? member.runtime
        const elapsed = member.startedAt !== undefined && member.finishedAt !== undefined
          ? formatDurationMs(member.finishedAt - member.startedAt, t) : null
        const status = t(memberStatus[member.state])
        return (
          <div key={member.sessionId} className="mt-2 grid min-w-0 items-center gap-2 @min-[480px]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
            <Checkbox size="sm" label={member.name} checked={!!choice} description={elapsed ? `${status} · ${elapsed}` : status}
              disabled={disabled || !member.selectable} containerClassName="min-w-0 [overflow-wrap:anywhere]"
              onChange={event => setChoices(event.target.checked
                ? [...selected, { id: member.id, sessionId: member.sessionId }]
                : selected.filter(item => item.sessionId !== member.sessionId))} />
            {choice ? <ModelSelector appearance="field" fluid effortEditable disabled={disabled}
              ariaLabel={`${member.name} · ${t('teamPlan.model')}`} runtimeSelection={selection(runtime)}
              onRuntimeSelectionChange={next => setChoices(selected.map(item => item === choice
                ? { ...item, runtime: {
                  modelId: next.modelId, providerId: next.providerId ?? CLAUDE_OFFICIAL_PROVIDER_ID,
                  ...(next.effortLevel ? { effortLevel: next.effortLevel } : {}),
                } } : item))} />
              : <span className="min-w-0 truncate text-xs text-[var(--color-text-secondary)]" title={runtime.modelId}>{runtime.modelId}</span>}
          </div>
        )
      })}
      </div>
    </section>
  )
}
