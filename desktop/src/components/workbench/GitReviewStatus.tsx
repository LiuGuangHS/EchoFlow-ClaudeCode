import { useEffect, useState } from 'react'
import { GitBranch, GitPullRequest } from 'lucide-react'
import { reviewApi, type GitHead, type GitPrStatus } from '@/api/review'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { useTranslation } from '@/i18n'
import { useWorkspaceReviewStore } from '@/stores/workspaceReviewStore'

const PR_MESSAGES = {
  none: 'workspace.review.git.noPr',
  different_head: 'workspace.review.git.differentHead',
  unauthenticated: 'workspace.review.git.signIn',
  rate_limited: 'workspace.review.git.rateLimit',
  offline: 'workspace.review.git.offline',
  unavailable: 'workspace.review.git.noCli',
  error: 'workspace.review.git.failed',
} as const

const REVIEW_MESSAGES = {
  approved: 'workspace.review.git.approved',
  changes_requested: 'workspace.review.git.changesRequested',
  pending: 'workspace.review.git.pending',
  draft: 'workspace.review.git.draft',
  merged: 'workspace.review.git.merged',
  closed: 'workspace.review.git.closed',
} as const

const MERGE_MESSAGES = {
  ready: 'workspace.review.git.ready',
  blocked: 'workspace.review.git.blocked',
  conflicts: 'workspace.review.git.conflicts',
  unknown: 'workspace.review.git.unknown',
} as const

function PullRequestStatus({ pr }: { pr: GitPrStatus }) {
  const t = useTranslation()
  if (pr.state !== 'ok') {
    const failed = pr.state !== 'none' && pr.state !== 'different_head'
    return <span role={failed ? 'alert' : 'status'}>{t(PR_MESSAGES[pr.state])}</span>
  }
  const { checks } = pr
  const hasChecks = checks.failed + checks.passed + checks.pending + checks.unknown > 0
  const finished = pr.review === 'merged' || pr.review === 'closed'
  return (
    <span role="status" className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span>{t('workspace.review.git.pr', { number: pr.number, status: t(REVIEW_MESSAGES[pr.review]) })}</span>
      {!finished && <Badge wrap tone={pr.merge === 'ready' ? 'success' : pr.merge === 'unknown' ? 'neutral' : 'warning'}>
        {t(MERGE_MESSAGES[pr.merge])}
      </Badge>}
      <Badge wrap tone={checks.failed ? 'danger' : checks.pending || checks.unknown ? 'warning' : checks.passed ? 'success' : 'neutral'}>
        {hasChecks ? t('workspace.review.git.checks', checks) : t('workspace.review.git.noChecks')}
      </Badge>
    </span>
  )
}

/** Local Git metadata is available offline. Only an explicit PR request invokes gh. */
export function GitReviewStatus({ sessionId, head, active }: { sessionId: string; head: GitHead; active: boolean }) {
  const t = useTranslation()
  const [request, setRequest] = useState(0)
  const [result, setResult] = useState<{ scope: string; pr: GitPrStatus } | null>(null)
  const [loading, setLoading] = useState(false)
  const canQuery = Boolean(head.repository && head.headSha && head.branch)
  const scope = JSON.stringify([sessionId, head.revision])

  useEffect(() => {
    if (!request || !active || !canQuery) return
    const controller = new AbortController()
    const { signal } = controller
    let running = false
    const refresh = async () => {
      if (running || document.visibilityState === 'hidden') return
      running = true
      setLoading(true)
      try {
        const status = await reviewApi.getGitStatus(sessionId, head.revision, { signal })
        if (signal.aborted) return
        if (status.state !== 'ok' || status.revision !== head.revision || status.headSha !== head.headSha || status.branch !== head.branch) {
          setResult(null)
          useWorkspaceReviewStore.getState().invalidateSession(sessionId)
          return
        }
        setResult({ scope, pr: status.pr ?? { state: 'error' } })
      } catch {
        if (!signal.aborted) setResult({ scope, pr: { state: 'error' } })
      } finally {
        running = false
        if (!signal.aborted) setLoading(false)
      }
    }
    void refresh()
    const timer = setInterval(refresh, 60_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [active, canQuery, sessionId, scope, head.revision, head.headSha, head.branch, request])

  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--color-border)] px-3 py-1 text-[12px] text-[var(--color-text-secondary)]">
      <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
        <GitBranch size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
        <span className="truncate" title={head.branch ?? undefined}>{head.branch ?? t('workspace.review.git.detached')}</span>
        {head.headSha ? <span className="font-mono" title={head.headSha}>{head.headSha.slice(0, 10)}</span> : t('workspace.review.noHead')}
      </span>
      {canQuery && <Button size="sm" variant="ghost" loading={loading}
        icon={<GitPullRequest size={14} strokeWidth={1.75} aria-hidden="true" />}
        onClick={() => setRequest(value => value + 1)}>
        {t('workspace.review.git.query')}
      </Button>}
      {canQuery && result?.scope === scope && <PullRequestStatus pr={result.pr} />}
    </div>
  )
}
