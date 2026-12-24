import { acpLabel } from './acpProjection.js'
import type { RuntimeToolPreview } from './contract.js'
import { redactDiagnosticText } from '../services/diagnosticRedaction.js'
import { redactRetryDiagnosticText } from '../../services/api/errorUtils.js'

type Payload = Record<string, unknown>
function object(raw: unknown): Payload {
  if (typeof raw === 'string' && raw.length <= 128 * 1024) {
    try { raw = JSON.parse(raw) } catch { return {} }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Payload : {}
}

function field(input: Payload, names: string[], limit = 16_384) {
  for (const key of names) {
    const raw = input[key]
    if (typeof raw !== 'string') continue
    const text = raw.length > limit ? raw.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '') + '…' : raw
    return redactRetryDiagnosticText(redactDiagnosticText(text))
  }
}

function firstString(input: Payload, names: string[]): string | undefined {
  for (const key of names) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value
  }
}

/** AGY plan steps carry a WindSurf-style status; map it to the TodoWrite card. */
function stepStatus(status: unknown): { status: 'pending' | 'in_progress' | 'completed'; suffix: string } {
  const value = typeof status === 'string' ? status.trim().toLowerCase() : ''
  if (value === 'done' || value === 'completed') return { status: 'completed', suffix: '' }
  if (value === 'in_progress' || value === 'in-progress' || value === 'running' || value === 'active') {
    return { status: 'in_progress', suffix: '' }
  }
  if (value === 'skipped') return { status: 'completed', suffix: ' (skipped)' }
  if (value === 'failed' || value === 'error') return { status: 'pending', suffix: ' (failed)' }
  return { status: 'pending', suffix: '' }
}

function todoKey(item: Payload): string | undefined {
  const text = firstString(item, ['title', 'content', 'subject', 'text'])?.trim()
  // Step keys are the bare title; a status suffix is presentation only.
  return text?.replace(/ \((?:skipped|failed)\)$/, '')
}

function planTodos(raw: unknown, previous: Payload[]): Payload[] {
  const previousByContent = new Map<string, Payload>()
  for (const item of previous) {
    const content = todoKey(item)
    if (content && !previousByContent.has(content)) previousByContent.set(content, item)
  }
  const todos: Payload[] = []
  for (const value of Array.isArray(raw) ? raw.slice(0, 256) : []) {
    const item = object(value)
    const base = todoKey(item)
    if (!base) continue
    const prior = previousByContent.get(base)
    const hasStatus = typeof item.status === 'string' && item.status.trim().length > 0
    const mapped = hasStatus ? stepStatus(item.status) : stepStatus(prior?.status)
    // Keep the key stable so a later sparse update can find this step again.
    const content = base + mapped.suffix
    todos.push({
      content,
      status: mapped.status,
      ...(mapped.status === 'in_progress' && { activeForm: base }),
    })
  }
  return todos
}

function mergeTodoLists(current: Payload[], incoming: Payload[]): Payload[] {
  const merged = current.map(item => ({ ...item }))
  const indexByContent = new Map<string, number>()
  merged.forEach((item, index) => {
    const content = todoKey(item)
    if (content) indexByContent.set(content, index)
  })
  for (const item of incoming) {
    const content = todoKey(item)
    if (!content) continue
    const index = indexByContent.get(content)
    if (index === undefined) {
      indexByContent.set(content, merged.length)
      merged.push({ ...item })
    } else {
      // A sparse step update carries only what changed; the earlier status survives.
      merged[index] = { ...merged[index], ...item }
      if (merged[index].status !== 'in_progress') delete merged[index].activeForm
    }
  }
  return merged
}

/** ACP scopes tool call ids per session; AGY nests a subagent call as `<parent>:<child>`. */
function isChildCallId(id: unknown): id is string {
  if (typeof id !== 'string') return false
  const colon = id.indexOf(':')
  return colon > 0 && colon < id.length - 1
}

const TODO_TOOLS = new Set(['update_steps', 'todowrite', 'todo_write', 'update_plan', 'todo'])

/**
 * Product messages carry only the arguments each existing card knows how to display.
 *
 * `previous` is the preview last shown for this call. AGY streams `update_steps`
 * as a whole list first and then as sparse per-step diffs, so the card is merged
 * against that earlier list instead of flickering to a single item.
 */
export function acpToolPreview(
  raw: unknown,
  previous?: RuntimeToolPreview,
  mergeRawInput?: Record<string, unknown>,
): RuntimeToolPreview | undefined {
  const call = object(raw)
  const sourceInput = call.rawInput ?? call.args ?? call.input
  const rawInput = object(sourceInput)
  // A diff carries only the keys it changes. The earlier input fills in the rest,
  // and a list is folded in by title below.
  const earlier = object(mergeRawInput)
  const input = { ...earlier, ...rawInput }
  const name = acpLabel(call.name, 128).toLowerCase() || acpLabel(call.title, 128).toLowerCase()
  const isChild = isChildCallId(call.toolCallId)
  // A `tool_call_update` record carries no name; the card it continues does.
  const kind = name || (previous?.name === 'TodoWrite' ? 'update_steps' : '')
  // A subagent's own plan is not the main agent's plan; it has no card here.
  if (!isChild && TODO_TOOLS.has(kind)) {
    const priorTodos = Array.isArray(previous?.input.todos) ? previous!.input.todos as Payload[] : []
    const source = Array.isArray(input.steps) ? input.steps : Array.isArray(input.todos) ? input.todos : undefined
    if (source !== undefined) {
      const todos = planTodos(source, priorTodos)
      // A sparse diff names only the changed steps. Fold it into the earlier list.
      const merged = priorTodos.length > 0 && todos.length < priorTodos.length
        ? mergeTodoLists(priorTodos, todos)
        : todos
      if (merged.length > 0) return { name: 'TodoWrite', input: { todos: merged } }
    } else if (previous?.name === 'TodoWrite') {
      return { name: 'TodoWrite', input: { ...previous.input, todos: priorTodos.map(item => ({ ...item })) } }
    }
  }
  if (name === 'list_dir') {
    const dir = field(input, ['DirectoryPath', 'SearchDirectory', 'Directory', 'path', 'Path'], 4096)
    const pattern = field(input, ['Pattern', 'pattern', 'Glob'], 512) ?? '*'
    return { name: 'Glob', input: { pattern, ...(dir && { path: dir }) } }
  }
  if (name === 'grep_search') {
    const pattern = field(input, ['Query', 'query', 'pattern', 'Regex'])
    const dir = field(input, ['SearchPath', 'SearchDirectory', 'DirectoryPath', 'path', 'Path'], 4096)
    if (pattern !== undefined) return { name: 'Grep', input: { pattern, ...(dir && { path: dir }) } }
  }
  const path = field(input, ['Path', 'TargetFile', 'AbsolutePath', 'file_path', 'path'], 4096)
  const command = field(input, ['CommandLine', 'command'])
  if (command !== undefined && (call.kind === 'execute' || 'CommandLine' in input || /^(bash|run_command)$/.test(name))) {
    const description = field(input, ['toolSummary', 'description'], 512)
    return { name: 'Bash', input: { command, ...(description && { description }) } }
  }
  if (path) {
    const oldText = field(input, ['Target', 'TargetContent', 'old_string'])
    const newText = field(input, ['Replacement', 'ReplacementContent', 'new_string'])
    if (oldText !== undefined && newText !== undefined) {
      return { name: 'Edit', input: { file_path: path, old_string: oldText, new_string: newText } }
    }
    const content = field(input, ['Content', 'CodeContent', 'content'])
    if (content !== undefined && (call.kind === 'edit' || /write/.test(name))) {
      return { name: 'Write', input: { file_path: path, content } }
    }
    if (call.kind === 'read' || /^(read|read_file|view_file)$/.test(name)) {
      return { name: 'Read', input: { file_path: path } }
    }
  }
  const diff = Array.isArray(call.content) && call.content.find(item => item?.type === 'diff')
  if (diff) {
    const file = field(diff, ['path'], 4096)
    const previous = field(diff, ['oldText'])
    const next = field(diff, ['newText'])
    if (file && next !== undefined) {
      return previous === undefined
        ? { name: 'Write', input: { file_path: file, content: next } }
        : { name: 'Edit', input: { file_path: file, old_string: previous, new_string: next } }
    }
  }
  const prompt = field(input, ['Prompt', 'prompt'])
  if (prompt && (name.includes('invoke_subagent') || ('Role' in input && 'TypeName' in input))) {
    const role = field(input, ['Role', 'description'], 256)
    const type = field(input, ['TypeName', 'subagent_type'], 128)
    return { name: 'Agent', input: { prompt, ...(role && { description: role }), ...(type && { subagent_type: type }) } }
  }
}

export function acpChildSession(raw: unknown, tool?: RuntimeToolPreview): string | undefined {
  if (tool?.name !== 'Agent') return
  const call = object(raw)
  const sources = [call.rawOutput]
  if (Array.isArray(call.content)) {
    for (const item of call.content.slice(0, 8)) {
      if (item?.type === 'content' && item.content?.type === 'text') sources.push(item.content.text)
    }
  }
  for (const value of sources) {
    const { conversationId, role, isSwarmWorker } = object(value)
    if (isSwarmWorker || (role && tool.input.description && role !== tool.input.description)) continue
    if (typeof conversationId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(conversationId)) return conversationId
  }
}

export function acpParentId(id: string, parents: ReadonlyMap<string, string>): string | undefined {
  const colon = id.indexOf(':')
  if (colon <= 0 || colon === id.length - 1) return
  return parents.get(id.slice(0, colon))
}
