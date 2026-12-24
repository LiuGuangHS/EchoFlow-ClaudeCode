import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import {
  ReviewService, type ReviewDiffResult, type ReviewServiceOptions,
  type ReviewSource, type ReviewStatusResult,
} from './reviewService.js'
import { readWorkspaceGitHead, type WorkspaceGitHead } from './workspaceGit.js'
import { ignoredGitPreviews, type GitReviewFile, type GitReviewHistory } from './workspaceGitHistory.js'
import { boundedGitPreview, limitReviewDiff, previewGitDiff } from './workspaceGitPreview.js'

type View = {
  git?: WorkspaceGitHead
  /** Includes the live checkout and session evidence. Git writes still use snapshot. */
  viewRevision?: string
  partial?: boolean
  readOnly?: boolean
}

type Status = Omit<ReviewStatusResult, 'files'> & View & { files: GitReviewFile[] }
type Revision = Pick<ReviewStatusResult, 'state' | 'source' | 'snapshot' | 'error'> & View
type Diff = ReviewDiffResult & View
type DiffRequest = Parameters<ReviewService['getFileDiff']>[1]

async function readContext(cwd: string, git: WorkspaceGitHead, sessionId: string, source: ReviewSource, history?: GitReviewHistory) {
  const [preview, ignored] = await Promise.all([
    boundedGitPreview(cwd, source, git),
    source.kind === 'uncommitted' && history ? ignoredGitPreviews(cwd, sessionId, history) : null,
  ])
  const partial = Boolean(preview?.partial || ignored?.partial)
  const stamp = createHash('sha256').update(JSON.stringify([git.revision, partial, ...(ignored?.entries ?? [])])).digest('hex')
  return {
    cwd, git, preview, ignored,
    view(snapshot: string): View {
      return {
        git, viewRevision: `${snapshot}:${stamp}`,
        ...(preview && { readOnly: true }),
      }
    },
    partial,
  }
}

type Context = Awaited<ReturnType<typeof readContext>>

/** Session-facing reads add checkout identity and bounded, read-only previews.
 * All index/worktree writes and their concurrency checks stay in ReviewService. */
export class WorkspaceGitReviewService extends ReviewService {
  private readonly pending = new Map<string, Promise<Context>>()

  constructor(
    private readonly workDir: (sessionId: string) => Promise<string | null>,
    private readonly options: ReviewServiceOptions & { history?: GitReviewHistory } = {},
  ) {
    super(workDir, options)
  }

  private async context(sessionId: string, source: ReviewSource) {
    if (source.kind === 'commit' || source.kind === 'turn') return null
    const workDir = await this.workDir(sessionId)
    if (!workDir) return null
    const cwd = await realpath(workDir).catch(() => null)
    if (!cwd) return null
    const git = await readWorkspaceGitHead(cwd)
    if (git.state !== 'ok') return null
    const key = JSON.stringify([sessionId, cwd, git.revision, source])
    let pending = this.pending.get(key)
    if (!pending) {
      pending = readContext(cwd, git, sessionId, source, this.options.history)
        .finally(() => this.pending.delete(key))
      this.pending.set(key, pending)
    }
    return pending
  }

  private async readCurrent<T>(
    sessionId: string,
    source: ReviewSource,
    read: (context: Context | null) => Promise<T>,
  ): Promise<T> {
    // History, Git and the live session cwd can move independently. Retry
    // only reads, never an index operation that might already have landed.
    for (let attempt = 0; attempt < 2; attempt++) {
      const context = await this.context(sessionId, source)
      const value = await read(context)
      if (!context) return value
      const workDir = await this.workDir(sessionId)
      const cwd = workDir && await realpath(workDir).catch(() => null)
      if (cwd !== context.cwd) continue
      const current = await readWorkspaceGitHead(cwd)
      if (current.state === 'ok' && current.revision === context.git.revision) return value
    }
    throw new Error('Git checkout changed during review')
  }

  override getRevision(sessionId: string, source: ReviewSource): Promise<Revision> {
    return this.readCurrent(sessionId, source, async context => {
      if (!context) return super.getRevision(sessionId, source)
      const { preview } = context
      const revision = preview
        ? { state: 'ok' as const, source: preview.source, snapshot: preview.snapshot }
        : await super.getRevision(sessionId, source)
      return { ...revision, ...context.view(revision.snapshot) }
    })
  }

  override getStatus(sessionId: string, source: ReviewSource): Promise<Status> {
    return this.readCurrent(sessionId, source, context => this.readStatusView(sessionId, source, context))
  }

  private async readStatusView(sessionId: string, source: ReviewSource, context: Context | null): Promise<Status> {
    if (!context) return super.getStatus(sessionId, source)
    const { preview, ignored } = context
    const result = preview
      ? { state: 'ok' as const, source: preview.source, snapshot: preview.snapshot,
          files: [...preview.entries.values()].map(entry => entry.file) }
      : await super.getStatus(sessionId, source)
    const view = context.view(result.snapshot)
    const files = [...result.files]
    if (ignored && result.state === 'ok') {
      const existing = new Set(files.map(file => file.path))
      for (const [name, entry] of ignored.entries) {
        if (!existing.has(name)) files.push(entry.file)
      }
    }
    return {
      ...result, ...view, files,
      ...(context.partial && { partial: true }),
      untracked: files.filter(file => file.status === 'untracked').map(file => file.path),
      totals: {
        files: files.length,
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      },
    }
  }

  override async getFileDiff(sessionId: string, request: DiffRequest): Promise<Diff> {
    const result = await this.readCurrent(sessionId, request.source, context => this.readDiffView(sessionId, request, context))
    if (!result.diff || result.truncated) return result
    return { ...result, ...limitReviewDiff(result.diff) }
  }

  private async readDiffView(sessionId: string, request: DiffRequest, context: Context | null): Promise<Diff> {
    const { source, path } = request
    if (!context) return super.getFileDiff(sessionId, request)
    const { preview, ignored } = context
    const entry = ignored?.entries.get(path)
    if (entry && !preview?.entries.has(path)) {
      const revision = preview ?? await super.getRevision(sessionId, source)
      return {
        state: 'ok', source: revision.source, path, snapshot: revision.snapshot, ...context.view(revision.snapshot),
        diff: entry.diff, binary: entry.file.binary, truncated: entry.truncated, bytes: entry.bytes,
      }
    }
    if (preview) {
      const diff = await previewGitDiff(context.cwd, preview, path)
      return { ...diff, source: preview.source, path, snapshot: preview.snapshot, ...context.view(preview.snapshot) }
    }
    const result = await super.getFileDiff(sessionId, request)
    return { ...result, ...context.view(result.snapshot) }
  }
}
