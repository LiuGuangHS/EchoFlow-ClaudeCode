import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'
import { deriveReviewState, type PrReviewState } from '../../utils/ghPrStatus.js'
import { readWorkspaceGitHead, type WorkspaceGitHead, type WorkspaceGitIdentity } from './workspaceGit.js'

const execFile = promisify(execFileCallback)

type Checks = { passed: number; failed: number; pending: number; unknown: number }
type GitPrStatus =
  | { state: 'none' | 'different_head' | 'unauthenticated' | 'rate_limited' | 'offline' | 'unavailable' | 'error' }
  | {
      state: 'ok'
      number: number
      review: PrReviewState
      merge: 'ready' | 'conflicts' | 'blocked' | 'unknown'
      checks: Checks
    }

export type WorkspaceGitStatus = WorkspaceGitIdentity & { pr?: GitPrStatus }

function classifyFailure(error: unknown): GitPrStatus {
  const { code, stderr, killed } = error as { code?: string | number; stderr?: string; killed?: boolean }
  if (code === 'ENOENT') return { state: 'unavailable' }
  const message = stderr ?? ''
  if (/rate limit|HTTP 429|too many requests/i.test(message)) return { state: 'rate_limited' }
  if (code === 4 || /gh auth login|not logged in|authentication required|bad credentials|HTTP 401/i.test(message)) {
    return { state: 'unauthenticated' }
  }
  if (killed || /connect|timed? ?out|network|no such host|dial tcp|unreachable/i.test(message)) {
    return { state: 'offline' }
  }
  return { state: 'error' }
}

function summarizeChecks(checks: unknown[]): Checks {
  const counts = { passed: 0, failed: 0, pending: 0, unknown: 0 }
  for (const check of checks) {
    const item = check as { conclusion?: string; state?: string; status?: string } | null
    switch (item?.conclusion || item?.state || item?.status) {
      case 'SUCCESS':
        counts.passed++
        break
      case 'NEUTRAL':
      case 'SKIPPED':
        break
      case 'FAILURE':
      case 'CANCELLED':
      case 'TIMED_OUT':
      case 'ERROR':
      case 'ACTION_REQUIRED':
      case 'STARTUP_FAILURE':
      case 'STALE':
        counts.failed++
        break
      case 'PENDING':
      case 'EXPECTED':
      case 'IN_PROGRESS':
      case 'WAITING':
      case 'QUEUED':
      case 'REQUESTED':
        counts.pending++
        break
      default:
        counts.unknown++
    }
  }
  return counts
}

function parsePullRequests(stdout: string, head: WorkspaceGitHead): GitPrStatus {
  const rows: unknown = JSON.parse(stdout)
  if (!Array.isArray(rows)) return { state: 'error' }
  const candidates = rows.filter(row => row?.headRefName === head.branch && row.isCrossRepository === false)
  if (!candidates.length) return { state: 'none' }
  const pr = candidates.find(row => row.state === 'OPEN') ?? candidates[0]
  if (pr.headRefOid !== head.headSha) return { state: 'different_head' }
  if (!Number.isSafeInteger(pr.number) || pr.number < 1 || !['OPEN', 'CLOSED', 'MERGED'].includes(pr.state) ||
      !Array.isArray(pr.statusCheckRollup)) return { state: 'error' }
  const review = pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed'
    : deriveReviewState(pr.isDraft === true, pr.reviewDecision)
  let merge: 'ready' | 'blocked' | 'conflicts' | 'unknown' = 'unknown'
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') merge = 'conflicts'
  else if (pr.isDraft || ['BEHIND', 'BLOCKED', 'DRAFT', 'UNSTABLE'].includes(pr.mergeStateStatus)) merge = 'blocked'
  else if (pr.mergeStateStatus === 'CLEAN' && pr.mergeable === 'MERGEABLE') merge = 'ready'
  return { state: 'ok', number: pr.number, review, merge, checks: summarizeChecks(pr.statusCheckRollup) }
}

/** Only the current local checkout can select the repository and branch passed to gh. */
export class GitPrStatusService {
  private readonly pending = new Map<string, Promise<GitPrStatus>>()

  constructor(private readonly gh: readonly [string, ...string[]] = ['gh']) {}

  async getStatus(workDir: string, expectedRevision?: string): Promise<WorkspaceGitStatus> {
    const head = await readWorkspaceGitHead(workDir)
    if (head.state !== 'ok' || !head.repository || !head.branch || !head.headSha ||
        head.revision !== expectedRevision) return head

    let request = this.pending.get(head.revision)
    if (!request) {
      request = this.query(workDir, head, head.repository, head.branch)
        .finally(() => this.pending.delete(head.revision))
      this.pending.set(head.revision, request)
    }
    const pr = await request
    // gh can take several seconds. A checkout, new commit or changed origin
    // during that time supersedes both the PR and its check rollup.
    const current = await readWorkspaceGitHead(workDir)
    return current.state === 'ok' && current.revision === head.revision ? { ...current, pr } : current
  }

  private async query(workDir: string, head: WorkspaceGitHead, repository: string, branch: string): Promise<GitPrStatus> {
    try {
      const [command, ...args] = this.gh
      const { stdout } = await execFile(command, [
        ...args,
        'pr', 'list', '--repo', `github.com/${repository}`, '--head', branch, '--state', 'all', '--limit', '10',
        '--json', 'number,state,isDraft,headRefName,headRefOid,isCrossRepository,reviewDecision,mergeable,mergeStateStatus,statusCheckRollup',
      ], {
        cwd: workDir, timeout: 8_000, maxBuffer: 1024 * 1024, windowsHide: true, encoding: 'utf8',
        env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1' },
      })
      return parsePullRequests(stdout, head)
    } catch (error) {
      return classifyFailure(error)
    }
  }
}
