import { readWorkspaceGit, readWorkspaceGitHead } from './workspaceGit.js'
import type { RemoteWorkspaceItem } from './remoteHostProtocol.js'
import type { SessionService } from './sessionService.js'

/** Use the session's directory and persisted execution binding. Never accept a client-supplied path or launch option. */
export async function inspectRemoteWorkspace(
  sessions: Pick<SessionService, 'listSessions' | 'getSessionLaunchInfo'>,
  signal: AbortSignal,
) {
  const { sessions: recent } = await sessions.listSessions({ limit: 100, archived: false })
  const items: RemoteWorkspaceItem[] = []
  const seen = new Set<string>()
  for (const session of recent) {
    signal.throwIfAborted()
    if (!session.workDir || seen.has(session.workDir) || !session.workDirExists || session.archived) continue
    seen.add(session.workDir)
    const { id, title, workDir } = session
    const info = await sessions.getSessionLaunchInfo(id).catch(() => null)
    signal.throwIfAborted()
    const binding = info?.executionBinding
    const row: RemoteWorkspaceItem = {
      sessionId: id, title: title.slice(0, 200), directory: workDir,
      engine: binding?.engineId ?? null, model: binding?.modelId ?? info?.runtimeModelId ?? null,
      branch: null, headSha: null, changedFiles: null,
    }
    const before = await readWorkspaceGitHead(workDir)
    if (before.state === 'ok') {
      signal.throwIfAborted()
      const status = await readWorkspaceGit(workDir, ['status', '--porcelain=v1', '-z', '--no-renames', '--ignore-submodules=all'], 1024 * 1024)
      const after = await readWorkspaceGitHead(workDir)
      if (after.state === 'ok' && after.revision === before.revision) {
        row.branch = after.branch
        row.headSha = after.headSha
        if (!status.truncated && status.code === 0) row.changedFiles = status.stdout.split('\0').filter(Boolean).length
      }
    }
    items.push(row)
    if (items.length >= 12) break
  }
  signal.throwIfAborted()
  return { items }
}
