import { useCallback, useMemo, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { loadChatGit, loadWorktree, type ChatGitStatus } from '../../core/chatGit'
import type { ApiClient } from '../../core/client'
import type { DashboardRow } from '../../core/dashboard'
import { projectKey } from '../../core/newTask'
import { useChatGit } from '../chat/ChatDetails'

type Checkout = { dir: string; sessionId: string; project: string }
type Branch = Checkout & { label: string; tree: boolean; signal: AbortSignal }

function visibleCheckouts(rows: DashboardRow[]) {
  const targets = new Map<string, Checkout>()
  for (const { session } of rows) {
    if (!session.workDir || session.workDirExists === false ||
        (session.workspaceState && session.workspaceState !== 'available')) continue
    const dir = projectKey(session.workDir)
    if (!dir || targets.has(dir)) continue
    targets.set(dir, { dir, sessionId: session.id, project: projectKey(session.projectRoot || session.workDir) })
  }
  return JSON.stringify([...targets.values()])
}

async function readBranch(client: ApiClient, target: Checkout, signal: AbortSignal): Promise<Branch | undefined> {
  const git = await loadChatGit(client, target.sessionId, false, signal)
  if (signal.aborted || (git.state !== 'ok' && git.state !== 'legacy')) return
  const label = git.branch || (git.state === 'ok' ? git.headSha?.slice(0, 8) : undefined)
  if (!label) return
  // A nested directory can belong to an ordinary checkout. Only mark an active, matching worktree.
  const tree = git.state === 'legacy' ? git.worktree : target.project !== target.dir
    ? await loadWorktree(client, target.sessionId, signal).catch(() => undefined) : undefined
  return { ...target, label, tree: !!tree?.active && !!tree.path && projectKey(tree.path) === target.dir, signal }
}

function detailLabel(git?: ChatGitStatus) {
  if (git?.state !== 'ok' || git.pr?.state !== 'ok') return
  const { number, checks } = git.pr
  const ci = checks.failed ? 'CI 失败' : checks.pending ? 'CI 进行中' :
    checks.unknown ? 'CI 未知' : checks.passed ? 'CI 通过' : ''
  return [git.branch || git.headSha?.slice(0, 8), 'PR #' + number, ci].filter(Boolean).join(' · ')
}

/** Coalesce dashboard polls. Only opening a specific checkout requests PR and CI details. */
export function useHomeGit(client: ApiClient | null, rows: DashboardRow[]) {
  const key = client ? visibleCheckouts(rows) : '[]'
  const [revision, refresh] = useState(0)
  const scope = useMemo(() => ({ client, targets: JSON.parse(key) as Checkout[] }), [client, key, revision])
  const [loaded, setLoaded] = useState<{ scope: typeof scope; branches: Map<string, Branch> }>()
  const [selected, select] = useState<Branch>()
  useFocusEffect(useCallback(() => {
    if (!scope.client || !scope.targets.length) return
    const connection = scope.client
    const controller = new AbortController()
    const { signal } = controller
    let index = 0
    async function read() {
      while (!signal.aborted && index < scope.targets.length) {
        const target = scope.targets[index++]!
        const branch = await readBranch(connection, target, signal).catch(() => undefined)
        if (signal.aborted || !branch) continue
        setLoaded(previous => {
          const branches = new Map(previous?.scope === scope ? previous.branches : undefined)
          branches.set(target.dir, branch)
          return { scope, branches }
        })
      }
    }
    void read()
    void read()
    return () => {
      controller.abort()
      select(undefined)
      setLoaded(undefined)
    }
  }, [scope]))

  const branches = loaded?.scope === scope ? loaded.branches : undefined
  const current = selected && branches?.get(selected.dir) === selected ? selected : undefined
  const details = useChatGit({
    client: current ? client : null,
    sessionId: current?.sessionId ?? '',
    syncEpoch: 0,
    details: !!current,
  })
  const groups = new Map<string, Branch[]>()
  if (branches) for (const target of scope.targets) {
    const branch = branches.get(target.dir)
    if (!branch) continue
    const group = groups.get(target.project) ?? []
    group.push(branch)
    groups.set(target.project, group)
  }
  return {
    groups,
    refresh: () => refresh(value => value + 1),
    open: (branch: Branch) => { if (!branch.signal.aborted) select(branch) },
    sheet: current && {
      client, sessionId: current.sessionId, git: details.git, reload: details.reload,
      onClose() {
        if (current.signal.aborted) return
        const label = detailLabel(details.git) || details.branch
        if (label) setLoaded(previous => {
          if (!previous || previous.branches.get(current.dir) !== current) return previous
          const updated = new Map(previous.branches)
          updated.set(current.dir, { ...current, label })
          return { scope, branches: updated }
        })
        select(undefined)
      },
    },
  }
}
