import { GitPrStatusService } from '../services/gitPrStatusService.js'

const gitStatus = new GitPrStatusService()

/** GET /api/sessions/:id/workspace/git. The session resolver supplies the only permitted cwd. */
export async function handleSessionWorkspaceGitRoute(
  req: Request,
  workDir: string,
  service = gitStatus,
): Promise<Response> {
  if (req.method !== 'GET') {
    return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { Allow: 'GET' } })
  }
  const query = new URL(req.url).searchParams
  const revision = query.get('pr')
  if (query.size > 1 || (query.size === 1 && (!revision || !/^[a-f0-9]{64}$/.test(revision)))) {
    return Response.json({ error: 'INVALID_GIT_REVISION' }, { status: 400 })
  }
  const status = await service.getStatus(workDir, revision ?? undefined)
  return Response.json(status, { headers: { 'Cache-Control': 'no-store' } })
}
