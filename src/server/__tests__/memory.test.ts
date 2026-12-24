import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleMemoryApi } from '../api/memory.js'
import { sanitizePath } from '../../utils/path.js'

let tmpDir: string
let originalConfigDir: string | undefined
let originalHome: string | undefined
let originalUserProfile: string | undefined

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-memory-api-'))
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  originalHome = process.env.HOME
  originalUserProfile = process.env.USERPROFILE
  process.env.CLAUDE_CONFIG_DIR = tmpDir
  process.env.HOME = tmpDir
  process.env.USERPROFILE = tmpDir
})

afterEach(async () => {
  if (originalConfigDir !== undefined) {
    process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  } else {
    delete process.env.CLAUDE_CONFIG_DIR
  }
  if (originalHome !== undefined) {
    process.env.HOME = originalHome
  } else {
    delete process.env.HOME
  }
  if (originalUserProfile !== undefined) {
    process.env.USERPROFILE = originalUserProfile
  } else {
    delete process.env.USERPROFILE
  }
  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('memory API', () => {
  it('does not fabricate a current memory project when no memory directory exists', async () => {
    const cwd = path.join(tmpDir, 'fresh-install', 'app')

    const projectsRes = await request('GET', `/api/memory/projects?cwd=${encodeURIComponent(cwd)}`)
    expect(projectsRes.status).toBe(200)
    const projectsBody = await projectsRes.json() as {
      projects: Array<{ id: string; isCurrent: boolean; exists: boolean; fileCount: number }>
    }

    expect(projectsBody.projects).toEqual([])
  })

  it('lists current project memory files with frontmatter metadata', async () => {
    const cwd = path.join(tmpDir, 'workspace', 'app')
    // A sandbox can itself have a .git ancestor above the temporary directory.
    await fs.mkdir(path.join(cwd, '.git'), { recursive: true })
    const projectId = sanitizePath(cwd)
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    await fs.mkdir(path.join(memoryDir, 'notes'), { recursive: true })
    await fs.writeFile(
      path.join(memoryDir, 'MEMORY.md'),
      [
        '---',
        'type: project',
        'description: Stable project conventions.',
        '---',
        '',
        '# Project Memory',
      ].join('\n'),
    )
    await fs.writeFile(path.join(memoryDir, 'notes', 'manual.md'), '# Manual')

    const projectsRes = await request('GET', `/api/memory/projects?cwd=${encodeURIComponent(cwd)}`)
    expect(projectsRes.status).toBe(200)
    const projectsBody = await projectsRes.json() as {
      projects: Array<{ id: string; isCurrent: boolean; fileCount: number }>
    }
    expect(projectsBody.projects[0]).toMatchObject({
      id: projectId,
      isCurrent: true,
      fileCount: 2,
    })

    const filesRes = await request('GET', `/api/memory/files?projectId=${encodeURIComponent(projectId)}`)
    expect(filesRes.status).toBe(200)
    const filesBody = await filesRes.json() as {
      files: Array<{ path: string; type?: string; description?: string; isIndex: boolean }>
    }
    expect(filesBody.files[0]).toMatchObject({
      path: 'MEMORY.md',
      type: 'project',
      description: 'Stable project conventions.',
      isIndex: true,
    })
    expect(filesBody.files.some((file) => file.path === 'notes/manual.md')).toBe(true)
  })

  it('uses session metadata for project labels when sanitized paths contain non-ascii characters', async () => {
    const cwd = path.join(tmpDir, '中文 项目', 'GLM', '5V', 'turbo')
    const projectId = sanitizePath(cwd)
    const projectDir = path.join(tmpDir, 'projects', projectId)
    const memoryDir = path.join(projectDir, 'memory')
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.writeFile(path.join(memoryDir, 'MEMORY.md'), '# Project Memory')
    await fs.writeFile(
      path.join(projectDir, 'session.jsonl'),
      JSON.stringify({
        type: 'user',
        cwd,
        message: { role: 'user', content: 'hello' },
      }) + '\n',
    )

    const projectsRes = await request('GET', '/api/memory/projects')
    expect(projectsRes.status).toBe(200)
    const projectsBody = await projectsRes.json() as {
      projects: Array<{ id: string; label: string }>
    }

    const project = projectsBody.projects.find((item) => item.id === projectId)
    expect(project).toMatchObject({ label: cwd })
  })

  it('recovers project labels from existing directories when no session metadata exists', async () => {
    const cwd = path.join(tmpDir, '个人自媒体', '314', 'opus4', 'PicTacticAgent')
    const projectId = sanitizePath(cwd)
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    await fs.mkdir(cwd, { recursive: true })
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.writeFile(path.join(memoryDir, 'MEMORY.md'), '# Project Memory')

    const projectsRes = await request('GET', '/api/memory/projects')
    expect(projectsRes.status).toBe(200)
    const projectsBody = await projectsRes.json() as {
      projects: Array<{ id: string; label: string }>
    }

    const project = projectsBody.projects.find((item) => item.id === projectId)
    expect(project).toMatchObject({ label: cwd })
  })

  it('reads and writes only markdown files inside the project memory directory', async () => {
    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))

    const writeRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'notes/project.md',
      content: '# Edited Memory\n',
    })
    expect(writeRes.status).toBe(200)

    const filePath = path.join(tmpDir, 'projects', projectId, 'memory', 'notes', 'project.md')
    expect(await fs.readFile(filePath, 'utf-8')).toBe('# Edited Memory\n')

    const readRes = await request('GET', `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=notes%2Fproject.md`)
    expect(readRes.status).toBe(200)
    const body = await readRes.json() as { file: { path: string; content: string } }
    expect(body.file).toMatchObject({
      path: 'notes/project.md',
      content: '# Edited Memory\n',
    })
  })

  it('returns a typed 404 for missing files and directories without creating them', async () => {
    const memoryDir = path.join(tmpDir, 'projects', 'demo', 'memory')
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.writeFile(path.join(memoryDir, 'plain'), 'file')
    for (const filename of ['missing.md', 'absent/note.md', 'plain/note.md']) {
      const response = await request('GET', `/api/memory/file?projectId=demo&path=${filename}`)
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ error: 'NOT_FOUND' })
    }
    expect(await fs.readdir(memoryDir)).toEqual(['plain'])
    const missing = await request('GET', '/api/memory/files?projectId=missing')
    expect(await missing.json()).toEqual({ files: [] })
  })

  it('lists and edits internal directory and file aliases without replacing links or following cycles', async () => {
    const project = path.join(tmpDir, 'projects', 'demo')
    const memory = path.join(project, 'saved-memory')
    const notes = path.join(memory, 'notes')
    await fs.mkdir(notes, { recursive: true })
    await fs.symlink(memory, path.join(project, 'memory'), 'dir')
    await fs.writeFile(path.join(notes, 'topic.md'), 'original')
    await fs.symlink(notes, path.join(memory, 'linked'), 'dir')
    await fs.symlink(memory, path.join(notes, 'parent'), 'dir')
    await fs.symlink(path.join(notes, 'topic.md'), path.join(memory, 'alias.md'), 'file')
    await fs.symlink(path.join(tmpDir, 'missing.md'), path.join(memory, 'broken.md'), 'file')

    const projects = await request('GET', '/api/memory/projects')
    expect(await projects.json()).toMatchObject({
      projects: [{ id: 'demo', memoryDir: path.join(project, 'memory'), fileCount: 3 }],
    })
    const listed = await request('GET', '/api/memory/files?projectId=demo')
    const { files } = await listed.json() as { files: Array<{ path: string }> }
    expect(files.map(file => file.path)).toEqual(['alias.md', 'linked/topic.md', 'notes/topic.md'])
    const read = await request('GET', '/api/memory/file?projectId=demo&path=linked/topic.md')
    expect(await read.json()).toMatchObject({ file: { path: 'linked/topic.md', content: 'original' } })
    const saved = await request('PUT', '/api/memory/file', {
      projectId: 'demo', path: 'alias.md', content: 'new',
    })
    expect(saved.status).toBe(200)
    expect((await fs.lstat(path.join(memory, 'alias.md'))).isSymbolicLink()).toBe(true)
    expect(await fs.readFile(path.join(notes, 'topic.md'), 'utf8')).toBe('new')
    const created = await request('PUT', '/api/memory/file', {
      projectId: 'demo', path: 'linked/nested/new.md', content: 'created',
    })
    expect(created.status).toBe(200)
    expect(await fs.readFile(path.join(notes, 'nested', 'new.md'), 'utf8')).toBe('created')
  })

  it('skips escaped projects and rejects unsafe links before creating any directories', async () => {
    const projects = path.join(tmpDir, 'projects')
    const memory = path.join(projects, 'demo', 'memory')
    const outside = path.join(tmpDir, 'other')
    await fs.mkdir(memory, { recursive: true })
    await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'private.md'), 'unchanged')
    await fs.mkdir(path.join(projects, 'unsafe'))
    await fs.symlink(outside, path.join(projects, 'unsafe', 'memory'), 'dir')
    await fs.symlink(outside, path.join(memory, 'outside'), 'dir')
    await fs.symlink(path.join(outside, 'private.md'), path.join(memory, 'private.md'), 'file')
    await fs.symlink(path.join(outside, 'absent.md'), path.join(memory, 'dangling.md'), 'file')
    await fs.symlink(path.join(memory, 'loop'), path.join(memory, 'loop'), 'dir')

    const listed = await request('GET', '/api/memory/projects')
    const body = await listed.json() as { projects: Array<{ id: string }> }
    expect(body.projects.map(project => project.id)).toEqual(['demo'])
    expect(await (await request('GET', '/api/memory/files?projectId=demo')).json()).toEqual({ files: [] })
    expect((await request('GET', '/api/memory/files?projectId=unsafe')).status).toBe(400)
    expect((await request('GET', '/api/memory/file?projectId=demo&path=outside/private.md')).status).toBe(400)
    expect((await request('GET', '/api/memory/file?projectId=demo&path=dangling.md')).status).toBe(404)
    for (const filename of ['outside/new/note.md', 'private.md', 'dangling.md', 'loop/note.md']) {
      const response = await request('PUT', '/api/memory/file', {
        projectId: 'demo', path: filename, content: 'must not escape',
      })
      expect(response.status).toBe(400)
    }
    expect(await fs.readdir(outside)).toEqual(['private.md'])
    expect(await fs.readFile(path.join(outside, 'private.md'), 'utf8')).toBe('unchanged')
    expect((await fs.lstat(path.join(memory, 'dangling.md'))).isSymbolicLink()).toBe(true)
  })

  it('detects same-size external edits with restored timestamps and advances the saved revision', async () => {
    const memory = path.join(tmpDir, 'projects', 'demo', 'memory')
    const filename = path.join(memory, 'MEMORY.md')
    await fs.mkdir(memory, { recursive: true })
    await fs.writeFile(filename, 'before')
    const time = new Date('2026-06-01T12:00:00Z')
    await fs.utimes(filename, time, time)
    const read = async () => {
      const response = await request('GET', '/api/memory/file?projectId=demo&path=MEMORY.md')
      const { file } = await response.json() as { file: { updatedAt: string; bytes: number; revision: string } }
      return { expectedUpdatedAt: file.updatedAt, expectedBytes: file.bytes, expectedRevision: file.revision }
    }
    const original = await read()
    await fs.writeFile(filename, 'edited')
    await fs.utimes(filename, time, time)
    const input = { projectId: 'demo', path: 'MEMORY.md', content: 'mine' }
    const stale = await request('PUT', '/api/memory/file', { ...input, ...original })
    expect(stale.status).toBe(409)
    expect(await fs.readFile(filename, 'utf8')).toBe('edited')
    const current = await read()
    expect(current.expectedRevision).not.toBe(original.expectedRevision)
    const result = await request('PUT', '/api/memory/file', { ...input, ...current })
    expect(result.status).toBe(200)
    const saved = await read()
    expect(saved.expectedRevision).not.toBe(current.expectedRevision)
    expect(await result.json()).toMatchObject({ file: { revision: saved.expectedRevision } })
    await fs.rm(memory, { recursive: true })
    expect((await request('PUT', '/api/memory/file', { ...input, ...saved })).status).toBe(409)
    await expect(fs.stat(memory)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('serializes aliases by destination and does not overwrite a concurrent creation', async () => {
    const memory = path.join(tmpDir, 'projects', 'demo', 'memory')
    await fs.mkdir(memory, { recursive: true })
    await fs.symlink(path.join(memory, 'notes'), path.join(memory, 'alias'), 'dir')
    await fs.mkdir(path.join(memory, 'notes'))
    const responses = await Promise.all(['alias', 'notes'].map(dir =>
      request('PUT', '/api/memory/file', {
        projectId: 'demo', path: `${dir}/topic.md`, content: dir, createOnly: true,
      }),
    ))
    expect(responses.map(response => response.status).sort()).toEqual([200, 409])
    expect(await fs.readFile(path.join(memory, 'notes', 'topic.md'), 'utf8'))
      .toBe(responses[0]?.status === 200 ? 'alias' : 'notes')
    expect(await fs.readdir(path.join(memory, 'notes'))).toEqual(['topic.md'])
  })

  it('rejects malformed request bodies and absolute memory paths as bad requests', async () => {
    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))

    for (const body of [null, [], 'memory']) {
      const response = await request('PUT', '/api/memory/file', body)
      expect(response.status).toBe(400)
    }

    for (const memoryPath of ['/absolute.md', 'C:\\Users\\fixture\\absolute.md']) {
      const response = await request('PUT', '/api/memory/file', {
        projectId,
        path: memoryPath,
        content: '# Must not be written',
      })
      expect(response.status).toBe(400)
    }
  })

  it('rejects stale and concurrent saves instead of silently overwriting newer content', async () => {
    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    const filePath = path.join(memoryDir, 'MEMORY.md')
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.writeFile(filePath, '# Original\n')
    const original = await fs.stat(filePath)
    const expected = {
      expectedUpdatedAt: original.mtime.toISOString(),
      expectedBytes: original.size,
    }

    const [first, second] = await Promise.all([
      request('PUT', '/api/memory/file', {
        projectId,
        path: 'MEMORY.md',
        content: '# First writer\n',
        ...expected,
      }),
      request('PUT', '/api/memory/file', {
        projectId,
        path: 'MEMORY.md',
        content: '# Second writer\n',
        ...expected,
      }),
    ])

    expect([first.status, second.status].sort()).toEqual([200, 409])
    const savedContent = await fs.readFile(filePath, 'utf-8')
    expect(['# First writer\n', '# Second writer\n']).toContain(savedContent)

    const stale = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'MEMORY.md',
      content: '# Stale overwrite\n',
      ...expected,
    })
    expect(stale.status).toBe(409)
    expect(await fs.readFile(filePath, 'utf-8')).toBe(savedContent)
  })

  it('keeps the old file intact when an atomic replacement cannot be created', async () => {
    if (process.platform === 'win32') return

    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    const filePath = path.join(memoryDir, 'MEMORY.md')
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.writeFile(filePath, '# Original\n')
    await fs.chmod(filePath, 0o600)
    await fs.chmod(memoryDir, 0o500)
    const consoleError = spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      const response = await request('PUT', '/api/memory/file', {
        projectId,
        path: 'MEMORY.md',
        content: '# Replacement\n',
      })
      expect(response.status).toBe(500)
      expect(await fs.readFile(filePath, 'utf-8')).toBe('# Original\n')
    } finally {
      consoleError.mockRestore()
      await fs.chmod(memoryDir, 0o700)
    }
  })

  it('enforces the editable file size boundary for writes and reads', async () => {
    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    await fs.mkdir(memoryDir, { recursive: true })

    const exact = 'a'.repeat(512 * 1024)
    const exactResponse = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'exact.md',
      content: exact,
    })
    expect(exactResponse.status).toBe(200)

    const oversizedResponse = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'oversized.md',
      content: `${exact}a`,
    })
    expect(oversizedResponse.status).toBe(400)

    await fs.writeFile(path.join(memoryDir, 'external.md'), `${exact}a`)
    const readResponse = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=external.md`,
    )
    expect(readResponse.status).toBe(400)
  })

  it('rejects traversal and symlink escapes', async () => {
    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    const outsideDir = path.join(tmpDir, 'outside')
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.mkdir(outsideDir, { recursive: true })
    await fs.symlink(outsideDir, path.join(memoryDir, 'linked'), 'dir')

    const traversalRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: '../outside.md',
      content: 'escape',
    })
    expect(traversalRes.status).toBe(400)

    const symlinkRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'linked/outside.md',
      content: 'escape',
    })
    expect(symlinkRes.status).toBe(400)
    await expect(fs.readFile(path.join(outsideDir, 'outside.md'), 'utf-8')).rejects.toThrow()
  })
})

function request(method: string, pathname: string, body?: unknown): Promise<Response> {
  const url = new URL(pathname, 'http://localhost:3456')
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return handleMemoryApi(
    new Request(url.toString(), init),
    url,
    url.pathname.split('/').filter(Boolean),
  )
}
