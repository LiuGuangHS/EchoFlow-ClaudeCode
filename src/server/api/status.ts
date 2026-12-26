/**
 * Status REST API
 *
 * GET /api/status              — 健康检查
 * GET /api/status/diagnostics  — 系统诊断信息
 * GET /api/status/usage        — Token 用量（当前会话累计）
 * GET /api/status/user         — 用户信息
 */

import { getEchoFlowConfigDir } from '../../utils/echoFlowConfigRoot.js'
import * as path from 'path'
import * as fs from 'fs/promises'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'

// 服务器启动时间（用于计算 uptime）
const startedAt = Date.now()

// 会话级别的 token 用量累计（进程生命周期内）
const usage = {
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCost: 0,
}

/** 供外部累加 token 用量 */
export function addUsage(input: number, output: number, cost: number) {
  usage.totalInputTokens += input
  usage.totalOutputTokens += output
  usage.totalCost += cost
}

/** 重置用量（测试用） */
export function resetUsage() {
  usage.totalInputTokens = 0
  usage.totalOutputTokens = 0
  usage.totalCost = 0
}

// ─── Router ───────────────────────────────────────────────────────────────────

export async function handleStatusApi(
  req: Request,
  _url: URL,
  segments: string[],
): Promise<Response> {
  try {
    if (req.method !== 'GET') {
      throw new ApiError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED')
    }

    const sub = segments[2] // 'diagnostics' | 'usage' | 'user' | undefined

    switch (sub) {
      case undefined:
        return handleHealthCheck()

      case 'diagnostics':
        return handleDiagnostics()

      case 'usage':
        return handleUsage()

      case 'user':
        return await handleUser()

      default:
        throw ApiError.notFound(`Unknown status endpoint: ${sub}`)
    }
  } catch (error) {
    return errorResponse(error)
  }
}

// ─── Handlers ─────────────────────────────────────────────────────────────────

export function handleHealthCheck(instanceId?: string): Response {
  return Response.json({
    status: 'ok',
    version: getVersion(),
    uptime: Date.now() - startedAt,
    ...(instanceId && { instanceId }),
  }, instanceId ? { headers: { 'Cache-Control': 'no-store' } } : undefined)
}

const expectedTasks = Buffer.from('# 待办清单\n\n- [ ] 确认本机运行\n')

export async function handleMobileTestResult(): Promise<Response> {
  const root = process.env.CLAUDE_APP_ROOT
  if (!root || !path.isAbsolute(root)) return Response.json({ error: 'Missing app root' }, { status: 500 })
  const result = (exists: boolean, matches = false) =>
    Response.json({ exists, matches }, { headers: { 'Cache-Control': 'no-store' } })
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  const directoryFlags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW
  const pinned = (handle: fs.FileHandle, directory: string) =>
    process.platform === 'linux' || process.platform === 'android' ? `/proc/self/fd/${handle.fd}` : directory
  let app: fs.FileHandle | undefined
  let project: fs.FileHandle | undefined
  let file: fs.FileHandle | undefined
  try {
    // O_NOFOLLOW checks only the last component. Pin each directory on
    // Android so replacing it after open cannot redirect the next read.
    app = await fs.open(path.resolve(root), directoryFlags)
    const directory = path.join(pinned(app, root), 'project')
    project = await fs.open(directory, directoryFlags)
    file = await fs.open(path.join(pinned(project, directory), 'tasks.md'), O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    const stat = await file.stat()
    if (!stat.isFile() || stat.size !== expectedTasks.length) return result(true)
    const bytes = Buffer.alloc(expectedTasks.length + 1)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    return result(true, bytesRead === expectedTasks.length && bytes.subarray(0, bytesRead).equals(expectedTasks))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return result(false)
    if (code === 'ELOOP') return result(!!project)
    return Response.json({ error: 'Could not inspect mobile test result' }, { status: 500 })
  } finally {
    await Promise.all([file?.close(), project?.close(), app?.close()])
  }
}

function handleDiagnostics(): Response {
  return Response.json({
    nodeVersion: process.version,
    bunVersion: typeof Bun !== 'undefined' ? Bun.version : 'N/A',
    platform: process.platform,
    arch: process.arch,
    configDir: getConfigDir(),
    memory: {
      rss: process.memoryUsage.rss(),
      heapUsed: process.memoryUsage().heapUsed,
      heapTotal: process.memoryUsage().heapTotal,
    },
  })
}

function handleUsage(): Response {
  return Response.json({
    totalInputTokens: usage.totalInputTokens,
    totalOutputTokens: usage.totalOutputTokens,
    totalCost: usage.totalCost,
  })
}

async function handleUser(): Promise<Response> {
  const configDir = getConfigDir()
  const projects = await discoverProjects(configDir)

  return Response.json({
    configDir,
    projects,
  })
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getConfigDir(): string {
  return getEchoFlowConfigDir()
}

function getVersion(): string {
  // 从 package.json 的 version 字段读取；回退到环境变量或 unknown
  return process.env.APP_VERSION || '999.0.0-local'
}

/**
 * 扫描 configDir 下的 projects 目录，返回已知的项目路径列表。
 * 如果目录不存在，返回空数组。
 */
async function discoverProjects(configDir: string): Promise<string[]> {
  const projectsDir = path.join(configDir, 'projects')
  try {
    const entries = await fs.readdir(projectsDir)
    return entries.filter((e) => !e.startsWith('.'))
  } catch {
    return []
  }
}
