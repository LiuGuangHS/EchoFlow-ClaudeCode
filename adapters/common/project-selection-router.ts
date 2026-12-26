import { isPathLikeQuery, type AdapterHttpClient, type ProjectMatch, type ProjectScope, type RecentProject } from './http-client.js'

type ProjectClient = Pick<AdapterHttpClient, 'listRecentProjects' | 'matchProject'> &
  Partial<Pick<AdapterHttpClient, 'listRecentProjectsWithScope' | 'matchProjectWithScope'>>

export async function listProjectScope(client: ProjectClient): Promise<ProjectScope> {
  if (client.listRecentProjectsWithScope) return client.listRecentProjectsWithScope()
  return { projects: await client.listRecentProjects(), filteredCount: 0 }
}

export function matchScopedProject(client: ProjectClient, query: string): Promise<ProjectMatch> {
  return client.matchProjectWithScope?.(query) ?? client.matchProject(query)
}

const SCOPE_HELP = '请在 EchoFlow 设置 → IM 中检查允许访问的项目目录（allowedProjectRoots）。'

export function scopeNotice({ projects, filteredCount, issue }: ProjectScope): string {
  if (issue === 'no_allowed_roots') {
    return `当前未配置可访问的项目目录。${SCOPE_HELP}`
  }
  if (!filteredCount) return ''
  return projects.length
    ? `另有 ${filteredCount} 个项目在当前 IM 访问范围外，已隐藏。${SCOPE_HELP}`
    : `最近项目全部在当前 IM 访问范围外。${SCOPE_HELP}`
}

export function projectMatchNotice(match: ProjectMatch, history = false): string {
  const command = history ? '/sessions projects' : '/projects'
  if (match.issue === 'no_allowed_roots') return `当前未配置可访问的项目目录。${SCOPE_HELP}`
  if (match.issue === 'outside') return `该目录在当前 IM 访问范围外。${SCOPE_HELP}`
  if (match.issue === 'all_filtered') return scopeNotice({ projects: [], filteredCount: match.filteredCount ?? 1 })
  if (match.issue === 'invalid_index') return `编号无效，请使用当前列表中的编号，或发送 ${command} 刷新列表。`
  if (match.issue === 'path_not_found') return `找不到这个项目目录，请发送已存在的目录路径，或发送 ${command} 查看可选项目。`
  if (match.issue === 'not_directory') return `指定路径不是项目目录，请发送目录路径，或发送 ${command} 查看可选项目。`
  if (match.issue === 'invalid_path') return `项目路径格式无效，请发送绝对路径，或发送 ${command} 查看可选项目。`
  const hint = match.filteredCount ? `部分项目在当前 IM 访问范围外。${SCOPE_HELP}` : ''
  return `未找到项目。发送 ${command} 查看可选项目。${hint}`
}

export function formatProjectPicker(scope: ProjectScope, defaultWorkDir: string): string {
  const hint = scopeNotice(scope)
  if (!scope.projects.length) {
    if (hint) return hint
    const defaultHint = defaultWorkDir
      ? '发送 /new 使用已配置的默认工作目录'
      : '请先在 EchoFlow 设置 → IM 中配置默认工作目录'
    return `没有找到可访问的项目。${defaultHint}，也可以发送 /new <项目绝对路径> 指定项目。`
  }
  const lines = scope.projects.slice(0, 10).map((project, index) =>
    `${index + 1}. ${project.projectName}${project.branch ? ` (${project.branch})` : ''}\n   ${project.realPath}`,
  )
  return ['选择项目（回复编号）：', ...lines, hint, '下次可直接 /new <编号、名称或绝对路径> 快速新建会话'].filter(Boolean).join('\n\n')
}

/** A number refers to the visible page, even if the server has reordered recent projects. */
export class ProjectPicker {
  private readonly pages = new Map<string, ProjectScope>()

  constructor(private readonly client: ProjectClient) {}

  async list(chatId: string): Promise<ProjectScope> {
    this.delete(chatId)
    const scope = await listProjectScope(this.client)
    this.pages.set(chatId, { ...scope, projects: scope.projects.slice(0, 10) })
    return scope
  }

  has(chatId: string): boolean { return Boolean(this.pages.get(chatId)?.projects.length) }
  notice(chatId: string): string {
    const scope = this.pages.get(chatId)
    return scope ? scopeNotice(scope) : ''
  }
  delete(chatId: string): void { this.pages.delete(chatId) }

  async match(chatId: string, query: string): Promise<ProjectMatch> {
    const page = this.pages.get(chatId)
    if (page?.projects.length && /^\d+$/.test(query)) {
      const index = Number(query)
      const project = page.projects[index - 1]
      if (!project || String(index) !== query) return { issue: 'invalid_index' }
      const checked = await matchScopedProject(this.client, project.realPath)
      return checked.project?.realPath === project.realPath ? { project } : { issue: checked.issue ?? 'missing' }
    }
    return matchScopedProject(this.client, query)
  }

  async select(chatId: string, query: string, notify: (text: string) => Promise<unknown>): Promise<RecentProject | null> {
    let match: ProjectMatch
    try {
      match = await this.match(chatId, query)
    } catch {
      await notify('无法获取项目列表，请稍后重试 /projects。')
      return null
    }
    if (match.project) return match.project
    await notify(match.ambiguous ? formatAmbiguousProjectSelection(match.ambiguous) : projectMatchNotice(match))
    return null
  }
}

export type ProjectSelectionRoute = {
  kind: 'new' | 'picker_reply'
  query?: string
}

export type ProjectSelectionOutcome =
  | { kind: 'created'; project?: RecentProject }
  | { kind: 'creation_failed' }
  | { kind: 'ambiguous'; projects: RecentProject[] }
  | { kind: 'not_found'; query: string }
  | { kind: 'notice'; message: string }
  | { kind: 'error'; message: string }

type ProjectSelectionControllerDeps = {
  httpClient: ProjectClient
  picker?: ProjectPicker
  defaultWorkDir: string
  prepareNewSession: (chatId: string) => void | Promise<void>
  createSession: (chatId: string, workDir: string) => Promise<boolean>
}

const NON_PROJECT_COMMANDS = new Set([
  '/help',
  '帮助',
  '/status',
  '状态',
  '/clear',
  '清空',
  '/stop',
  '停止',
  '/projects',
  '项目列表',
])

const NON_PROJECT_COMMAND_NAMES = new Set([
  'allow',
  'allow-always',
  'always',
  'cancel',
  'channel',
  'clear',
  'compact',
  'delivery',
  'deny',
  'help',
  'model',
  'projects',
  'provider',
  'retry',
  'send',
  'sessions',
  'skills',
  'start',
  'status',
  'stop',
  'voice',
])

export class ProjectSelectionRouter {
  private readonly pendingChats = new Set<string>()

  markPickerShown(chatId: string): void {
    this.pendingChats.add(chatId)
  }

  clear(chatId: string): void {
    this.pendingChats.delete(chatId)
  }

  route(chatId: string, text: string): ProjectSelectionRoute | null {
    const trimmed = text.trim()

    // Explicit commands must win while a picker is pending; otherwise
    // `/new express` is forwarded verbatim as the project query.
    if (trimmed === '/new' || trimmed === '新会话' || trimmed.startsWith('/new ')) {
      const query = trimmed.startsWith('/new ') ? trimmed.slice(5).trim() : ''
      return { kind: 'new', query: query || undefined }
    }

    if (this.pendingChats.has(chatId) && trimmed && !isNonProjectInput(trimmed)) {
      return { kind: 'picker_reply', query: trimmed }
    }

    return null
  }
}

export class ProjectSelectionController {
  private readonly router = new ProjectSelectionRouter()

  constructor(private readonly deps: ProjectSelectionControllerDeps) {}

  async listProjects(chatId: string): Promise<RecentProject[]> {
    this.clear(chatId)
    const projects = this.deps.picker
      ? (await this.deps.picker.list(chatId)).projects
      : await this.deps.httpClient.listRecentProjects()
    if (projects.length > 0) this.router.markPickerShown(chatId)
    return projects
  }

  clear(chatId: string): void {
    this.router.clear(chatId)
    this.deps.picker?.delete(chatId)
  }

  async handleInput(chatId: string, text: string): Promise<ProjectSelectionOutcome | null> {
    const route = this.router.route(chatId, text)
    if (!route) return null

    if (!route.query) {
      await this.deps.prepareNewSession(chatId)
      this.clear(chatId)
      const created = await this.deps.createSession(chatId, this.deps.defaultWorkDir)
      return created ? { kind: 'created' } : { kind: 'creation_failed' }
    }

    try {
      const picker = this.deps.picker
      if (!picker) await this.deps.prepareNewSession(chatId)
      const match = picker
        ? await picker.match(chatId, route.query)
        : await matchScopedProject(this.deps.httpClient, route.query)
      const { project, ambiguous } = match
      if (project) {
        if (picker) await this.deps.prepareNewSession(chatId)
        this.clear(chatId)
        const created = await this.deps.createSession(chatId, project.realPath)
        return created ? { kind: 'created', project } : { kind: 'creation_failed' }
      }
      if (ambiguous) return { kind: 'ambiguous', projects: ambiguous }
      if (picker || (match.issue && match.issue !== 'missing')) {
        return { kind: 'notice', message: projectMatchNotice(match) }
      }
      return { kind: 'not_found', query: route.query }
    } catch (err) {
      return { kind: 'error', message: err instanceof Error ? err.message : String(err) }
    }
  }
}

export function formatAmbiguousProjectSelection(projects: RecentProject[]): string {
  const choices = projects
    .map((project, index) => `${index + 1}. **${project.projectName}** — ${project.realPath}`)
    .join('\n')
  return `匹配到多个项目，请发送 /new <更完整名称或路径> 选择：\n\n${choices}`
}

export function formatProjectSelectionOutcome(outcome: ProjectSelectionOutcome): string | null {
  switch (outcome.kind) {
    case 'created':
      return outcome.project
        ? `✅ 已新建会话：**${outcome.project.projectName}**${outcome.project.branch ? ` (${outcome.project.branch})` : ''}`
        : '✅ 已新建会话，可以开始对话了。'
    case 'creation_failed':
      return null
    case 'notice':
      return outcome.message
    case 'ambiguous':
      return formatAmbiguousProjectSelection(outcome.projects)
    case 'not_found':
      return `未找到匹配 ${isPathLikeQuery(outcome.query) ? '该路径' : `"${outcome.query}"`} 的项目。发送 /projects 查看完整列表。`
    case 'error':
      return `❌ ${outcome.message}`
  }
}

function isNonProjectInput(value: string): boolean {
  if (NON_PROJECT_COMMANDS.has(value)) return true
  const command = /^\/([a-z][a-z0-9_-]*)(?:\s|$)/i.exec(value)
  return Boolean(command && NON_PROJECT_COMMAND_NAMES.has(command[1]!.toLowerCase()))
}
