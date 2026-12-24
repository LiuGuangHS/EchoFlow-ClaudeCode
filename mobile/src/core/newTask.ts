import type { CreateSessionInput } from './types'

export type RecentProject = {
  realPath: string
  projectName: string
  branch?: string
}
export type RepositoryContext = {
  state: 'ok' | 'not_git_repo' | 'missing_workdir' | 'error'
  currentBranch: string | null
  defaultBranch?: string | null
  headCommit?: string | null
  dirty?: boolean
  branches: {
    name: string
    current?: boolean
    checkedOut?: boolean
    worktreePath?: string
    local?: boolean
    remote?: boolean
    remoteRef?: string
    commit?: string
  }[]
  error?: string
}

/** Omit an implicit branch so a draft never switches a checkout that changed elsewhere. */
export function newTaskRepository(
  context: RepositoryContext | null,
  explicitBranch: string | null,
  worktree: boolean
): CreateSessionInput['repository'] {
  if (!context || context.state === 'not_git_repo') {
    if (explicitBranch || worktree) throw new Error('Git 项目已变化，请重新选择目录和分支。')
    return undefined
  }
  if (context.state === 'missing_workdir')
    throw new Error('这个目录不存在，请检查电脑上的路径。')
  if (context.state !== 'ok')
    throw new Error(context.error || '暂时无法读取项目的 Git 状态，请重试。')
  if (explicitBranch) {
    const selected = context.branches.find(branch => branch.name === explicitBranch)
    if (!selected) throw new Error('选择的分支已不在电脑上，请重新选择。')
    if (selected.checkedOut && explicitBranch !== context.currentBranch && !worktree)
      throw new Error('这个分支已被另一个工作树使用，请新开工作树或选择其他分支。')
  }
  if (!worktree && !explicitBranch) return undefined
  return { ...(explicitBranch ? { branch: explicitBranch } : {}), worktree }
}

export const projectNameFromPath = (path: string) =>
  path.split(/[\\/]/).filter(Boolean).at(-1) || path

/** Only the comparison key is folded. A Windows drive root must keep its separator. */
export function projectDirectory(path: string) {
  if (/^\/+$/u.test(path)) return '/'
  return /^[a-z]:[\\/]+$/i.test(path) ? path.slice(0, 3) : path.replace(/[\\/]+$/, '')
}

export function projectKey(path: string) {
  const dir = projectDirectory(path)
  if (!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(dir)) return dir
  return dir.replace(/\\/g, '/').toLowerCase()
}

/** Recent projects, with a typed directory listed first when it is not one of them. */
export function projectChoices(
  projects: RecentProject[],
  path: string
): RecentProject[] {
  const seen = new Set<string>()
  const unique = projects.filter(project => {
    const key = projectKey(project.realPath)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (path && !seen.has(projectKey(path)))
    return [{ realPath: path, projectName: projectNameFromPath(path) }, ...unique]
  return unique.length === projects.length ? projects : unique
}

/** Display-only home abbreviation; the real path is still what the computer receives. */
export function displayPath(path: string) {
  return path
    .replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~')
}

/** What the target card says about where the task will run. */
export function targetSummary({
  path,
  projects,
  repo,
  branch,
  worktree,
}: {
  path: string
  projects: RecentProject[]
  repo: RepositoryContext | null
  branch: string | null
  worktree: boolean
}): { name: string; branch?: string; status?: string; mode?: string } {
  const name = path
    ? (projects.find((project) => projectKey(project.realPath) === projectKey(path))?.projectName ??
      projectNameFromPath(path))
    : '电脑默认目录'
  if (repo?.state === 'ok') {
    const shown = branch || repo.currentBranch
    return {
      name,
      ...(shown ? { branch: shown } : { status: '当前工作树' }),
      mode: worktree ? '新开工作树' : '当前目录',
    }
  }
  return { name, status: path && !repo ? '读取中…' : '无 Git 分支' }
}

/** Why branch and worktree choices are unavailable; null when the project is a readable Git repo. */
export function gitUnavailableReason(
  repo: RepositoryContext | null,
  path: string
): string | null {
  if (!path.trim()) return '先选择一个项目目录'
  if (!repo) return '正在读取 Git 状态…'
  switch (repo.state) {
    case 'ok':
      return null
    case 'not_git_repo':
      return '当前目录不是 Git 项目'
    case 'missing_workdir':
      return '这个目录不存在，请重新选择。'
    default:
      return repo.error || '暂时无法读取项目的 Git 状态，请重试。'
  }
}

/** Branch rows: the computer's current branch, and branches another worktree has checked out. */
export function branchChoices(repo: RepositoryContext | null) {
  if (repo?.state !== 'ok') return []
  return repo.branches.map((item) => ({
    name: item.name,
    current: Boolean(item.current) || item.name === repo.currentBranch,
    occupied: Boolean(item.checkedOut) && item.name !== repo.currentBranch,
  }))
}
