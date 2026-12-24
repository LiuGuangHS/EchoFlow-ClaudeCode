import { sessionsApi, type SessionHistoryPage } from '@/api/sessions'
import { connectionSignal } from '@/api/connectionLifetime'
import { copyTextToClipboard } from '@/lib/clipboard'
import type { MessageEntry } from '@/types/session'

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function withoutBinary(key: string, value: unknown): unknown {
  if (key === 'signature' || key === 'encrypted_content') return undefined
  if (object(value)) {
    if (value.type === 'redacted_thinking') return '[Redacted thinking]'
    if (value.type === 'base64' || (typeof value.data === 'string' && value.media_type)) {
      return '[base64 ' + (value.media_type || 'binary') + ' omitted]'
    }
  }
  if (typeof value === 'string') return value.replace(/data:([\w.+/-]+);base64,[A-Za-z0-9+/=]+/gi, '[base64 $1 omitted]')
  return value
}

function structured(value: unknown) {
  const body = JSON.stringify(value, withoutBinary, 2)
  if (!body) return ''
  let length = 3
  for (const run of body.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1)
  const fence = '`'.repeat(length)
  return fence + 'json\n' + body + '\n' + fence
}

function renderBlock(block: unknown): string {
  if (block == null) return ''
  if (Array.isArray(block)) return block.map(renderBlock).filter(Boolean).join('\n\n')
  if (!object(block)) return String(withoutBinary('', block))
  switch (block.type) {
    case 'text': return renderBlock(block.text)
    case 'thinking': {
      const text = renderBlock(block.thinking)
      return text.trim() ? '<details>\n<summary>Thinking</summary>\n\n' + text + '\n\n</details>' : ''
    }
    case 'redacted_thinking': return '_[Redacted thinking]_'
    case 'tool_use': return ['**Tool use: `' + String(block.name ?? '').replaceAll('`', '') + '`**', structured(block.input)].filter(Boolean).join('\n\n')
    case 'tool_result': return [block.is_error ? '**Tool error**' : '', renderBlock(block.content)].filter(Boolean).join('\n\n')
    case 'image':
    case 'document':
    case 'audio':
    case 'video':
    case 'base64': {
      const label = block.type === 'base64' ? 'Binary' : block.type[0]!.toUpperCase() + block.type.slice(1)
      const mime = object(block.source) ? block.source.media_type : block.media_type
      return '_[' + label + ' attachment' + (typeof mime === 'string' ? ': ' + mime : '') + ']_'
    }
    default:
      if ('content' in block && (block.role || !block.type)) return renderBlock(block.content)
      return structured(block)
  }
}

export function sessionMarkdown(title: string, messages: MessageEntry[]) {
  const labels = { user: 'User', assistant: 'Assistant', system: 'System', tool_use: 'Tool use', tool_result: 'Tool result' }
  const parts = ['# ' + (title.trim().replace(/[\r\n]+/g, ' ') || 'Untitled session')]
  for (const entry of messages) {
    const content = renderBlock(entry.content)
    parts.push('## ' + labels[entry.type] + (entry.timestamp ? ' · ' + entry.timestamp : ''))
    if (content.trim()) parts.push(content)
    else if (entry.toolUseResult != null) parts.push(renderBlock(entry.toolUseResult))
  }
  return parts.join('\n\n') + '\n'
}

export function sessionFilename(title: string) {
  let name = title.trim().replace(/[<>:"/\\|?*]/g, '-')
  let size = 0
  let safe = ''
  // 244 bytes leaves room for the extension and a platform collision suffix.
  const encoder = new TextEncoder()
  for (const point of name) {
    size += encoder.encode(point).byteLength
    if (size > 244) break
    safe += point.charCodeAt(0) < 32 ? '-' : point
  }
  name = safe.replace(/[. ]+$/, '') || 'session'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = 'session-' + name
  return name + '.md'
}

function complete(page: SessionHistoryPage['page']) {
  return !page || (page.historyComplete && !page.contentTruncated && !page.omittedOversizedEntries &&
    !page.hasMore && !page.nextCursor && !page.previousCursor)
}

function download(title: string, content: string) {
  const a = document.createElement('a')
  a.download = sessionFilename(title)
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }))
  try {
    document.body.append(a)
    a.click()
  } finally {
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
}

const exporting = new Map<string, AbortSignal>()

export async function runSessionMarkdown(id: string, title: string, action: 'copy' | 'export', signal = connectionSignal()) {
  if (signal.aborted || exporting.get(id) === signal) return
  exporting.set(id, signal)
  try {
    const { page, messages } = await sessionsApi.getFullHistory(id, { signal })
    if (signal.aborted) return
    if (!complete(page)) return 'sidebar.incompleteHistory'
    const markdown = sessionMarkdown(title, messages)
    if (action === 'copy') return await copyTextToClipboard(markdown) ? 'common.copied' : 'common.copyFailed'
    download(title, markdown)
  } catch {
    if (!signal.aborted) return 'sidebar.exportFailed'
  } finally {
    if (exporting.get(id) === signal) exporting.delete(id)
  }
}
