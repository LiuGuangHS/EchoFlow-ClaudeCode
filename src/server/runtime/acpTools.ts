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

// Product messages carry only the arguments each existing card knows how to display.
export function acpToolPreview(raw: unknown): RuntimeToolPreview | undefined {
  const call = object(raw)
  const input = object(call.rawInput)
  const name = acpLabel(call.name ?? call.title, 128).toLowerCase()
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
