/**
 * Memory REST API
 *
 * GET  /api/memory/projects?cwd=...       — list project-scoped memory dirs
 * GET  /api/memory/files?projectId=...    — list markdown memory files
 * GET  /api/memory/file?projectId=...&path=...
 * PUT  /api/memory/file                   — update/create a markdown memory file
 */

import * as fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { getErrnoCode } from '../../utils/errors.js'
import { parseFrontmatter } from '../../utils/frontmatterParser.js'
import { findCanonicalGitRoot } from '../../utils/git.js'
import { sanitizePath } from '../../utils/path.js'
import { extractJsonStringField, getProjectsDir } from '../../utils/sessionStoragePortable.js'
import { getCwd } from '../../utils/cwd.js'
import { parseMemoryType } from '../../memdir/memoryTypes.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import {
  collectMemoryFiles,
  isMissingMemoryPath,
  isValidProjectId,
  MAX_MEMORY_FILE_BYTES,
  memoryRevision,
  readMemoryFile,
  resolveMemoryDirectory,
  resolveMemoryFilePath,
  resolveMemoryProjectsDir,
} from '../services/memoryFiles.js'

type MemoryProject = {
  id: string
  label: string
  memoryDir: string
  exists: boolean
  fileCount: number
  isCurrent: boolean
}

type MemoryFile = {
  path: string
  name: string
  bytes: number
  updatedAt: string
  type?: string
  description?: string
  title: string
  isIndex: boolean
}

const MAX_MEMORY_PATH_BYTES = 4096
const MAX_MEMORY_PATH_SEGMENT_BYTES = 255
const PROJECT_LABEL_SESSION_SCAN_LIMIT = 10
const PROJECT_LABEL_HEAD_BYTES = 64 * 1024
const PROJECT_LABEL_FS_SEARCH_DEPTH = 24
const PROJECT_LABEL_FS_SEARCH_NODE_LIMIT = 2000
const memoryFileWriteQueues = new Map<string, Promise<unknown>>()

export async function handleMemoryApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const sub = segments[2]

    switch (sub) {
      case 'projects':
        if (req.method !== 'GET') throw methodNotAllowed(req.method)
        return Response.json({
          projects: await listMemoryProjects(url.searchParams.get('cwd') || undefined),
        })

      case 'files':
        if (req.method !== 'GET') throw methodNotAllowed(req.method)
        return Response.json({
          files: await listMemoryFiles(requireProjectId(url)),
        })

      case 'file':
        return await handleMemoryFile(req, url)

      default:
        throw ApiError.notFound(`Unknown memory endpoint: ${sub}`)
    }
  } catch (error) {
    if (req.method === 'GET' && segments[2] === 'file' && isMissingMemoryPath(error)) {
      return errorResponse(ApiError.notFound('Memory file not found'))
    }
    return errorResponse(error)
  }
}

async function listMemoryProjects(cwd?: string): Promise<MemoryProject[]> {
  const currentCwd = cwd || getCwd()
  const currentProjectId = getProjectIdForCwd(currentCwd)
  const projects = new Map<string, MemoryProject>()

  addProject(projects, currentProjectId, true)

  let entries: import('node:fs').Dirent[]
  let projectsDir: string
  try {
    projectsDir = await resolveMemoryProjectsDir()
    entries = await fs.readdir(projectsDir, { withFileTypes: true })
  } catch {
    return []
  }

  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    addProject(projects, entry.name, entry.name === currentProjectId)
  }

  const resolved = await Promise.all(
    Array.from(projects.values()).map(async project => {
      let memoryDir: string
      try {
        memoryDir = await resolveMemoryDirectory(project.id, false, projectsDir)
        if (!(await directoryExists(memoryDir))) return project
      } catch {
        // An inaccessible or invalid project must not hide its siblings.
        return project
      }
      const [files, label] = await Promise.all([
        collectMemoryFiles(memoryDir),
        resolveProjectLabel(project.id, currentCwd),
      ])
      return {
        ...project,
        label,
        exists: true,
        fileCount: files.length,
      }
    }),
  )

  return resolved
    .filter((project) => project.exists)
    .sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1
      if (a.fileCount !== b.fileCount) return b.fileCount - a.fileCount
      return a.label.localeCompare(b.label)
    })
}

function addProject(projects: Map<string, MemoryProject>, id: string, isCurrent: boolean) {
  if (!isValidProjectId(id)) return
  const existing = projects.get(id)
  if (existing) {
    existing.isCurrent = existing.isCurrent || isCurrent
    return
  }
  projects.set(id, {
    id,
    label: unsanitizeProjectLabel(id),
    memoryDir: path.join(getProjectsDir(), id, 'memory'),
    exists: false,
    fileCount: 0,
    isCurrent,
  })
}

async function listMemoryFiles(projectId: string): Promise<MemoryFile[]> {
  let memoryDir: string
  try {
    memoryDir = await resolveMemoryDirectory(projectId)
  } catch (error) {
    if (isMissingMemoryPath(error)) return []
    throw error
  }

  const files: MemoryFile[] = []
  for (const { relativePath, fullPath } of await collectMemoryFiles(memoryDir)) {
    const name = path.basename(relativePath)
    let stat: import('node:fs').Stats
    try {
      stat = await fs.lstat(fullPath)
    } catch {
      continue
    }
    if (!stat.isFile()) continue
    let type: string | undefined
    let description: string | undefined
    if (stat.size <= MAX_MEMORY_FILE_BYTES) {
      try {
        const { content } = await readMemoryFile(fullPath, relativePath)
        const { frontmatter } = parseFrontmatter(content, fullPath)
        type = parseMemoryType(frontmatter.type) ?? undefined
        description = typeof frontmatter.description === 'string' ? frontmatter.description : undefined
      } catch {
        // Metadata is best-effort. The file remains editable from the UI.
      }
    }
    files.push({
      path: relativePath,
      name,
      bytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
      type,
      description,
      title: relativePath === 'MEMORY.md' ? 'MEMORY.md' : name.replace(/\.md$/, ''),
      isIndex: relativePath === 'MEMORY.md',
    })
  }

  return files.sort((a, b) => {
    if (a.isIndex !== b.isIndex) return a.isIndex ? -1 : 1
    return a.path.localeCompare(b.path)
  })
}

async function handleMemoryFile(req: Request, url: URL): Promise<Response> {
  if (req.method === 'GET') {
    const projectId = requireProjectId(url)
    const relativePath = requireMemoryPath(url.searchParams.get('path'))
    const fullPath = await resolveMemoryFilePath(projectId, relativePath)
    return Response.json({ file: await readMemoryFile(fullPath, relativePath) })
  }

  if (req.method === 'PUT') {
    const body = await parseJsonBody(req)
    const projectId = typeof body.projectId === 'string' ? body.projectId : ''
    const relativePath = requireMemoryPath(
      typeof body.path === 'string' ? body.path : undefined,
    )
    const content = typeof body.content === 'string' ? body.content : undefined
    if (content === undefined) {
      throw ApiError.badRequest('Missing or invalid "content" in request body')
    }
    if (Buffer.byteLength(content, 'utf-8') > MAX_MEMORY_FILE_BYTES) {
      throw ApiError.badRequest('Memory file content exceeds 512 KB')
    }
    const expectedUpdatedAt =
      typeof body.expectedUpdatedAt === 'string' ? body.expectedUpdatedAt : undefined
    const expectedBytes =
      typeof body.expectedBytes === 'number' ? body.expectedBytes : undefined
    if (
      (body.expectedUpdatedAt !== undefined && expectedUpdatedAt === undefined) ||
      (body.expectedBytes !== undefined &&
        (!Number.isSafeInteger(expectedBytes) || (expectedBytes ?? -1) < 0)) ||
      (expectedUpdatedAt === undefined) !== (expectedBytes === undefined)
    ) {
      throw ApiError.badRequest(
        '"expectedUpdatedAt" and "expectedBytes" must be provided together as a valid file revision',
      )
    }

    const { expectedRevision, createOnly = false } = body
    if (
      (expectedRevision !== undefined && (
        typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision) ||
        expectedUpdatedAt === undefined
      )) ||
      typeof createOnly !== 'boolean' ||
      (createOnly && expectedUpdatedAt !== undefined)
    ) {
      throw ApiError.badRequest('Invalid memory save precondition')
    }

    const canCreate = expectedUpdatedAt === undefined
    const conflict = () => ApiError.conflict(`Memory file changed before it could be saved: ${relativePath}`)
    try {
      const fullPath = await resolveMemoryFilePath(projectId, relativePath, canCreate)
      const stat = await enqueueMemoryFileWrite(fullPath, async () => {
        if (canCreate) await fs.mkdir(path.dirname(fullPath), { recursive: true, mode: 0o700 })
        return writeFileAtomically(fullPath, content, createOnly, async () => {
          // Recheck after queueing and syncing the temporary file. A changed
          // link must not redirect an accepted write to a different target.
          if (await resolveMemoryFilePath(projectId, relativePath, canCreate) !== fullPath) {
            throw conflict()
          }
          if (canCreate) return
          const current = await fs.lstat(fullPath)
          if (!current.isFile() || current.mtime.toISOString() !== expectedUpdatedAt || current.size !== expectedBytes) {
            throw conflict()
          }
          if (expectedRevision !== undefined) {
            const latest = await readMemoryFile(fullPath, relativePath)
            if (latest.revision !== expectedRevision) throw conflict()
          }
        })
      })
      return Response.json({
        ok: true,
        file: {
          path: relativePath,
          updatedAt: stat.mtime.toISOString(),
          bytes: stat.size,
          revision: memoryRevision(stat, content),
        },
      })
    } catch (error) {
      if ((!canCreate && isMissingMemoryPath(error)) || (createOnly && getErrnoCode(error) === 'EEXIST')) {
        throw conflict()
      }
      if (getErrnoCode(error) === 'ENOTDIR' || getErrnoCode(error) === 'EISDIR') {
        throw ApiError.badRequest('Invalid memory file path')
      }
      throw error
    }
  }

  throw methodNotAllowed(req.method)
}

function requireProjectId(url: URL): string {
  const projectId = url.searchParams.get('projectId')
  if (!projectId) throw ApiError.badRequest('Missing projectId')
  return projectId
}

function requireMemoryPath(value: string | null | undefined): string {
  if (!value || typeof value !== 'string') {
    throw ApiError.badRequest('Missing memory file path')
  }
  const normalized = value.replace(/\\/g, '/')
  const parts = normalized.split('/')
  if (
    normalized.length === 0 ||
    Buffer.byteLength(normalized, 'utf-8') > MAX_MEMORY_PATH_BYTES ||
    path.posix.isAbsolute(normalized) ||
    path.win32.isAbsolute(value) ||
    /[\0-\x1f\x7f]/.test(normalized) ||
    parts.some(part =>
      part === '' ||
      part === '.' ||
      part === '..' ||
      Buffer.byteLength(part, 'utf-8') > MAX_MEMORY_PATH_SEGMENT_BYTES
    ) ||
    !normalized.endsWith('.md')
  ) {
    throw ApiError.badRequest('Memory path must be a relative .md file path')
  }
  return normalized
}

function getProjectIdForCwd(cwd: string): string {
  return sanitizePath(findCanonicalGitRoot(cwd) ?? cwd)
}

async function resolveProjectLabel(projectId: string, currentCwd: string): Promise<string> {
  const currentRoot = findCanonicalGitRoot(currentCwd) ?? currentCwd
  if (sanitizePath(currentRoot) === projectId) return currentRoot

  const sessionPath = await inferProjectPathFromSessionFiles(projectId)
  if (sessionPath) return sessionPath

  const filesystemPath = await inferProjectPathFromExistingDirectory(projectId)
  return filesystemPath ?? unsanitizeProjectLabel(projectId)
}

async function inferProjectPathFromSessionFiles(projectId: string): Promise<string | undefined> {
  const projectDir = path.join(getProjectsDir(), projectId)
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(projectDir, { withFileTypes: true })
  } catch {
    return undefined
  }

  const sessionFiles: Array<{ filePath: string; mtimeMs: number }> = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
    const filePath = path.join(projectDir, entry.name)
    try {
      const stat = await fs.stat(filePath)
      sessionFiles.push({ filePath, mtimeMs: stat.mtimeMs })
    } catch {
      // A racing delete should not hide the rest of the memory projects.
    }
  }

  sessionFiles.sort((a, b) => b.mtimeMs - a.mtimeMs)
  for (const { filePath } of sessionFiles.slice(0, PROJECT_LABEL_SESSION_SCAN_LIMIT)) {
    const head = await readFileHead(filePath, PROJECT_LABEL_HEAD_BYTES)
    const candidate =
      extractJsonStringField(head, 'cwd') ??
      extractJsonStringField(head, 'workDir') ??
      extractJsonStringField(head, 'projectPath')
    if (candidate && path.isAbsolute(candidate)) return candidate.normalize('NFC')
  }

  return undefined
}

async function readFileHead(filePath: string, bytes: number): Promise<string> {
  const handle = await fs.open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead).toString('utf-8')
  } catch {
    return ''
  } finally {
    await handle.close()
  }
}

async function inferProjectPathFromExistingDirectory(projectId: string): Promise<string | undefined> {
  const roots = Array.from(new Set([
    homedir(),
    process.env.HOME,
    process.env.USERPROFILE,
    '/private/tmp',
    '/tmp',
  ].filter((root): root is string => Boolean(root && path.isAbsolute(root)))))

  for (const root of roots) {
    const resolvedRoot = path.resolve(root)
    if (!sanitizedPrefixCanMatch(projectId, sanitizePath(resolvedRoot))) continue
    const state = { visited: 0 }
    const match = await findDirectoryBySanitizedPath(projectId, resolvedRoot, 0, state)
    if (match) return match.normalize('NFC')
  }

  return undefined
}

async function findDirectoryBySanitizedPath(
  projectId: string,
  candidate: string,
  depth: number,
  state: { visited: number },
): Promise<string | undefined> {
  if (state.visited >= PROJECT_LABEL_FS_SEARCH_NODE_LIMIT) return undefined
  state.visited += 1

  const candidateId = sanitizePath(candidate)
  if (candidateId === projectId) return candidate
  if (depth >= PROJECT_LABEL_FS_SEARCH_DEPTH || !sanitizedPrefixCanMatch(projectId, candidateId)) {
    return undefined
  }

  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(candidate, { withFileTypes: true })
  } catch {
    return undefined
  }

  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const child = path.join(candidate, entry.name)
    if (!sanitizedPrefixCanMatch(projectId, sanitizePath(child))) continue
    if (entry.isSymbolicLink() && !(await directoryExists(child))) continue
    const match = await findDirectoryBySanitizedPath(projectId, child, depth + 1, state)
    if (match) return match
  }

  return undefined
}

function sanitizedPrefixCanMatch(projectId: string, prefix: string): boolean {
  if (projectId === prefix) return true
  return prefix.endsWith('-')
    ? projectId.startsWith(prefix)
    : projectId.startsWith(`${prefix}-`)
}

function unsanitizeProjectLabel(projectId: string): string {
  return projectId.replace(/^-/, '/').replace(/-/g, '/')
}

async function directoryExists(dir: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dir)
    return stat.isDirectory()
  } catch {
    return false
  }
}

async function parseJsonBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw ApiError.badRequest('JSON body must be an object')
    }
    const allowedFields = new Set([
      'projectId',
      'path',
      'content',
      'expectedUpdatedAt',
      'expectedBytes',
      'expectedRevision',
      'createOnly',
    ])
    if (Object.keys(body).some(key => !allowedFields.has(key))) {
      throw ApiError.badRequest('JSON body contains unsupported fields')
    }
    return body as Record<string, unknown>
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest('Invalid JSON body')
  }
}

async function enqueueMemoryFileWrite<T>(
  filePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = memoryFileWriteQueues.get(filePath) ?? Promise.resolve()
  const current = previous.catch(() => undefined).then(operation)
  memoryFileWriteQueues.set(filePath, current)
  try {
    return await current
  } finally {
    if (memoryFileWriteQueues.get(filePath) === current) {
      memoryFileWriteQueues.delete(filePath)
    }
  }
}

async function writeFileAtomically(
  filePath: string,
  content: string,
  createOnly: boolean,
  beforeCommit: () => Promise<void>,
): Promise<import('node:fs').Stats> {
  const tempPath = path.join(
    path.dirname(filePath),
    `.memory.${process.pid}.${randomUUID()}.tmp`,
  )
  const handle = await fs.open(tempPath, 'wx', 0o600)
  try {
    let stat: import('node:fs').Stats
    try {
      await handle.writeFile(content, { encoding: 'utf-8' })
      await handle.sync()
      stat = await handle.stat()
    } finally {
      await handle.close()
    }
    await beforeCommit()
    if (createOnly) await fs.link(tempPath, filePath)
    else await fs.rename(tempPath, filePath)
    return stat
  } finally {
    await fs.unlink(tempPath).catch(() => undefined)
  }
}

function methodNotAllowed(method: string): ApiError {
  return new ApiError(405, `Method ${method} not allowed`, 'METHOD_NOT_ALLOWED')
}
