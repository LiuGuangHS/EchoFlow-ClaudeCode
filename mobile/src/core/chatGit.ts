import { ApiError, type ApiClient } from './client'
import { sessionPath } from './operations'

const reviews = {
  approved: '已批准', pending: '等待评审', changes_requested: '需要修改',
  draft: '草稿', merged: '已合并', closed: '已关闭',
}
const mergeStates = { ready: '可合并', conflicts: '有冲突', blocked: '暂时无法合并', unknown: '合并状态未知' }
const prIssues = {
  none: '当前分支没有关联 PR', different_head: 'PR 指向其他提交',
  unauthenticated: '电脑上的 GitHub CLI 尚未登录', rate_limited: 'GitHub 请求已达限额',
  offline: '电脑暂时无法连接 GitHub', unavailable: '电脑上的 GitHub CLI 不可用',
  error: '暂时无法读取 PR', changed: '工作区已切换，请刷新以检查新提交',
}

type PullRequest = {
  state: 'ok'
  number: number
  review: keyof typeof reviews
  merge: keyof typeof mergeStates
  checks: { passed: number; pending: number; failed: number; unknown: number }
} | { state: keyof typeof prIssues }

type GitHead = {
  state: 'ok'
  repository: string | null
  branch: string | null
  headSha: string | null
  revision: string
  pr?: PullRequest
}
type Worktree = { active: boolean; path?: string; source?: string; branch?: string }
export type ChatGitStatus = GitHead | { state: 'legacy'; branch: string | null; worktree?: Worktree } |
  { state: 'not_git_repo' | 'missing_workdir' | 'error' }

function worktree(raw: unknown): Worktree | undefined {
  const tree = (raw as { worktree?: Record<string, unknown> } | null)?.worktree
  if (tree?.enabled !== true) return
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined
  const path = text(tree.path)
  return { active: !!path, path: path ?? text(tree.plannedPath), source: text(tree.sourceWorkDir), branch: text(tree.branch) }
}

export async function loadWorktree(client: Pick<ApiClient, 'get'>, sessionId: string, signal: AbortSignal) {
  return worktree(await client.get(sessionPath(sessionId) + '/git-info', { signal }))
}

export function worktreeRows(tree?: Worktree): [string, string][] {
  if (!tree) return []
  const rows: [string, string][] = [['工作树', tree.active ? '当前工作树' : '待创建']]
  if (tree.path) rows.push([tree.active ? '工作树目录' : '计划目录', tree.path])
  if (tree.source) rows.push(['来源目录', tree.source])
  if (tree.branch) rows.push(['工作树分支', tree.branch])
  return rows
}

function parseHead(raw: unknown): GitHead | { state: 'not_git_repo' | 'missing_workdir' | 'error' } {
  if (!raw || typeof raw !== 'object') return { state: 'error' }
  const { state, branch, headSha, repository, revision } = raw as GitHead | Record<string, unknown>
  if (state === 'not_git_repo' || state === 'missing_workdir') return { state }
  if (state !== 'ok' || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision) ||
      !(branch === null || (typeof branch === 'string' && branch.trim())) ||
      !(headSha === null || (typeof headSha === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(headSha))) ||
      !(repository === null || (typeof repository === 'string' && /^[\w-]+\/[\w.-]+$/.test(repository)))) {
    return { state: 'error' }
  }
  return { state, branch, repository, headSha, revision }
}

function parsePullRequest(raw: unknown): PullRequest {
  if (!raw || typeof raw !== 'object') return { state: 'error' }
  const pr = raw as PullRequest
  if (pr.state !== 'ok') return typeof pr.state === 'string' && Object.hasOwn(prIssues, pr.state)
    ? { state: pr.state } : { state: 'error' }
  const { number, review, merge, checks } = pr
  if (!Number.isSafeInteger(number) || number <= 0 ||
      typeof review !== 'string' || !Object.hasOwn(reviews, review) ||
      typeof merge !== 'string' || !Object.hasOwn(mergeStates, merge) ||
      !checks || ![checks.passed, checks.failed, checks.pending, checks.unknown].every(n => Number.isSafeInteger(n) && n >= 0)) {
    return { state: 'error' }
  }
  return { state: 'ok', number, review, merge, checks }
}

/** On entry only read local metadata. Opening the Git sheet authorizes the second, revision-bound query. */
export async function loadChatGit(
  client: Pick<ApiClient, 'get'>,
  sessionId: string,
  details: boolean,
  signal: AbortSignal,
): Promise<ChatGitStatus> {
  const path = sessionPath(sessionId)
  const url = path + '/workspace/git'
  let raw: unknown
  try {
    raw = await client.get(url, { signal })
  } catch (error) {
    if (signal.aborted || !(error instanceof ApiError) || ![404, 405].includes(error.status)) throw error
    const legacy = await client.get<{ branch?: unknown }>(path + '/git-info', { signal })
    const tree = worktree(legacy)
    return { state: 'legacy', branch: typeof legacy?.branch === 'string' ? legacy.branch : null, ...(tree && { worktree: tree }) }
  }
  const head = parseHead(raw)
  if (!details || head.state !== 'ok' || !head.headSha || !head.branch || !head.repository || signal.aborted) return head
  try {
    const response = await client.get<{ pr?: unknown }>(url + '?pr=' + head.revision, { signal, timeoutMs: 20_000 })
    const current = parseHead(response)
    if (current.state !== 'ok') return current
    if (current.revision !== head.revision || current.branch !== head.branch ||
        current.headSha !== head.headSha || current.repository !== head.repository) {
      return { ...current, pr: { state: 'changed' } }
    }
    return { ...current, pr: parsePullRequest(response.pr) }
  } catch (error) {
    if (signal.aborted || (error instanceof ApiError && [401, 403].includes(error.status))) throw error
    return { ...head, pr: { state: 'error' } }
  }
}

export function gitStatusRows(git: ChatGitStatus): [string, string][] {
  switch (git.state) {
    case 'not_git_repo': return [['工作区', '当前目录没有 Git 仓库']]
    case 'missing_workdir': return [['工作区', '当前目录已不可用']]
    case 'error': return [['工作区', '暂时无法读取 Git 状态']]
    case 'legacy': return [['分支', git.branch || '未知'], ['PR 与 CI', '请更新电脑端以查看详情']]
  }
  const rows: [string, string][] = [
    ['仓库', git.repository ?? '未关联 GitHub 仓库'],
    ['分支', git.branch ?? '分离的 HEAD'],
    ['提交', git.headSha ?? '尚无提交'],
  ]
  const pr = git.pr
  if (!pr) return rows
  if (pr.state !== 'ok') return [...rows, ['PR', prIssues[pr.state]]]
  rows.push(['PR #' + pr.number, reviews[pr.review]])
  if (pr.review !== 'merged' && pr.review !== 'closed') rows.push(['合并', mergeStates[pr.merge]])
  const { passed, failed, pending, unknown } = pr.checks
  const checks = [
    failed && failed + ' 失败', pending && pending + ' 进行中', passed && passed + ' 通过', unknown && unknown + ' 未知',
  ].filter(Boolean)
  rows.push(['CI', checks.join(' · ') || '暂无检查'])
  return rows
}
