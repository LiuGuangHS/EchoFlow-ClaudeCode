/** 聊天里够用的 Markdown 子集：代码块、标题、列表、引用、表格、分隔线和段落。 */
export type MarkdownBlock =
  | { type: 'code'; text: string; lang?: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'list'; ordered: boolean; items: { marker: string; text: string }[] }
  | { type: 'quote'; text: string }
  | { type: 'table'; header: string[]; rows: string[][] }
  | { type: 'rule' }
  | { type: 'paragraph'; text: string }

const listLine = /^\s*([-*+]|\d+[.)])\s+(.*)$/
// 表格分隔行：| --- | :---: | ---: |（外侧竖线可省）。
const tableRule = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

/** 把一行表格拆成单元格：去掉外侧竖线，支持 \| 转义。 */
export function splitTableRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  return body.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim())
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  let paragraph: string[] = []
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', text: paragraph.join('\n') })
    paragraph = []
  }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const fence = line.match(/^\s*```\s*([^`\s]*)/)
    if (fence) {
      flush()
      const code: string[] = []
      index++
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        code.push(lines[index])
        index++
      }
      blocks.push({ type: 'code', text: code.join('\n'), ...(fence[1] ? { lang: fence[1] } : {}) })
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    if (line.includes('|') && index + 1 < lines.length && lines[index + 1].includes('-') && tableRule.test(lines[index + 1]) && lines[index + 1].includes('|')) {
      flush()
      const header = splitTableRow(line)
      const rows: string[][] = []
      index += 2
      while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
        const cells = splitTableRow(lines[index])
        // 行比表头短就补空，长就截断，保持矩形。
        rows.push(header.map((_, column) => cells[column] ?? ''))
        index++
      }
      index--
      blocks.push({ type: 'table', header, rows })
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/)
    if (heading) {
      flush()
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() })
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush()
      blocks.push({ type: 'rule' })
      continue
    }
    const item = line.match(listLine)
    if (item) {
      flush()
      const ordered = /\d/.test(item[1])
      const previous = blocks.at(-1)
      const entry = { marker: ordered ? item[1].replace(')', '.') : '•', text: item[2] }
      if (previous?.type === 'list' && previous.ordered === ordered) previous.items.push(entry)
      else blocks.push({ type: 'list', ordered, items: [entry] })
      continue
    }
    const quote = line.match(/^\s*>\s?(.*)$/)
    if (quote) {
      flush()
      const previous = blocks.at(-1)
      if (previous?.type === 'quote') previous.text += `\n${quote[1]}`
      else blocks.push({ type: 'quote', text: quote[1] })
      continue
    }
    paragraph.push(line)
  }
  flush()
  return blocks
}

/* ───────────── 超长消息的挂载上限 ───────────── */

/**
 * 一条消息是消息列表里的一行，列表虚拟化管不到行内：每个段落、列表项、表格单元格都会
 * 挂成原生视图。安卓上原生视图占 Java 堆（上限通常 256MB），模型重复输出几万段时，
 * 打开或长按这条消息就会 OutOfMemoryError 闪退。所以按大约要挂的原生视图数给每条消息
 * 设上限：超出时只留开头和结尾，中间折叠成可展开的一处。
 */
export type MarkdownLimit = { head: number; tail: number }
export const MARKDOWN_LIMIT: MarkdownLimit = { head: 1500, tail: 500 }
/** 每展开一次开头多挂一份预算，最多挂到这么多；再长的部分只能在电脑上看，展开不能把上限又撑回去。 */
export const MARKDOWN_EXPAND_LIMIT = 6000
export type MarkdownWindow = { head: MarkdownBlock[]; hidden: number; tail: MarkdownBlock[] }

// 与 Message.tsx 的渲染结构对应：列表项 = 行 + 序号 + 容器 + 正文；表格每行 = 行 + 每格（容器 + 正文），外加表框。
const LIST_ITEM_COST = 4
const TABLE_FRAME_COST = 3
const tableRowCost = (block: { header: string[] }) => 1 + block.header.length * 2

/** 拆成可单独取舍的片段：列表按项、表格按行，其余块（含只有表头的表格）整块算一段。 */
type Piece = { block: number; item: number; cost: number }

function markdownPieces(blocks: MarkdownBlock[]): Piece[] {
  const pieces: Piece[] = []
  blocks.forEach((block, index) => {
    if (block.type === 'list')
      block.items.forEach((_, item) => pieces.push({ block: index, item, cost: LIST_ITEM_COST }))
    else if (block.type === 'table' && block.rows.length)
      block.rows.forEach((_, item) => pieces.push({ block: index, item, cost: tableRowCost(block) }))
    else {
      // 只有表头的表格：表头和表框在 pieceCost 里按“开表”计入，这里不重复算。
      const cost = block.type === 'table' ? 0 : block.type === 'code' || block.type === 'quote' ? 2 : 1
      pieces.push({ block: index, item: -1, cost })
    }
  })
  return pieces
}

/** 表格被切开时，每一截都带上表头和表框。 */
function pieceCost(blocks: MarkdownBlock[], piece: Piece, opensTable: boolean) {
  const block = blocks[piece.block]
  return piece.cost + (opensTable && block.type === 'table' ? TABLE_FRAME_COST + tableRowCost(block) : 0)
}

function rebuild(blocks: MarkdownBlock[], pieces: Piece[]): MarkdownBlock[] {
  const out: MarkdownBlock[] = []
  for (let start = 0; start < pieces.length; ) {
    let end = start
    while (end + 1 < pieces.length && pieces[end + 1].block === pieces[start].block) end++
    const block = blocks[pieces[start].block]
    const from = pieces[start].item
    const to = pieces[end].item + 1
    if (from < 0) out.push(block)
    else if (block.type === 'list') out.push({ ...block, items: block.items.slice(from, to) })
    else if (block.type === 'table') out.push({ ...block, rows: block.rows.slice(from, to) })
    else out.push(block)
    start = end + 1
  }
  return out
}

/** 按原生视图预算截出开头和结尾；放得下就原样返回，hidden 是中间折叠的段数。 */
export function windowMarkdown(blocks: MarkdownBlock[], limit: MarkdownLimit): MarkdownWindow {
  const pieces = markdownPieces(blocks)
  let head = 0
  let spent = 0
  while (head < pieces.length) {
    const opens = head === 0 || pieces[head - 1].block !== pieces[head].block
    const cost = pieceCost(blocks, pieces[head], opens)
    if (spent + cost > limit.head) break
    spent += cost
    head++
  }
  if (head === pieces.length) return { head: blocks, hidden: 0, tail: [] }
  let tail = pieces.length
  spent = 0
  while (tail > head) {
    const piece = pieces[tail - 1]
    const opens = tail === pieces.length || pieces[tail].block !== piece.block
    const cost = pieceCost(blocks, piece, opens)
    if (spent + cost > limit.tail) break
    spent += cost
    tail--
  }
  if (tail === head) return { head: blocks, hidden: 0, tail: [] }
  return {
    head: rebuild(blocks, pieces.slice(0, head)),
    hidden: tail - head,
    tail: rebuild(blocks, pieces.slice(tail)),
  }
}

/* ───────────── 表格列宽 ───────────── */

export const TABLE_MIN_COLUMN = 72
export const TABLE_MAX_COLUMN = 320

/**
 * 估算文字的“半角单位”宽度：中日韩、全角标点和 emoji 按 2 个单位，
 * 其余按 1 个。只用来给列宽定初值，不要求精确。
 */
export function textWidthUnits(text: string): number {
  let units = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1faff)
    units += wide ? 2 : 1
  }
  return units
}

/** 每列按内容估算的自然宽度；用于放不下时判断谁更需要空间。 */
export function naturalColumnWidths(header: string[], rows: string[][]): number[] {
  return header.map((title, column) => {
    let units = textWidthUnits(title)
    for (const row of rows) units = Math.max(units, textWidthUnits(row[column] ?? ''))
    return Math.min(TABLE_MAX_COLUMN, Math.max(TABLE_MIN_COLUMN, Math.ceil(units * 7 + 20)))
  })
}

function roundToTotal(values: number[], total: number): number[] {
  const rounded = values.map((value) => Math.floor(value))
  let left = total - rounded.reduce((sum, value) => sum + value, 0)
  for (let index = 0; left > 0; index = (index + 1) % rounded.length, left--) rounded[index] += 1
  return rounded
}

/**
 * 把自然列宽分配到可用宽度：放得下就按比例铺满整行，放不下就等比压缩、
 * 但每列不低于 `TABLE_MIN_COLUMN`。列实在太多时返回 null，调用方退回横向滚动。
 */
export function fitColumnWidths(natural: number[], available: number): number[] | null {
  const count = natural.length
  if (!count) return []
  if (!(available > 0)) return natural
  const min = TABLE_MIN_COLUMN
  if (available < min * count) return null
  let remaining = available
  let open = natural.map((_, index) => index)
  const widths = new Array<number>(count).fill(0)
  while (open.length) {
    const total = open.reduce((sum, index) => sum + natural[index], 0)
    const scale = remaining / total
    const narrow = open.filter((index) => natural[index] * scale < min)
    if (!narrow.length) {
      for (const index of open) widths[index] = natural[index] * scale
      break
    }
    for (const index of narrow) {
      widths[index] = min
      remaining -= min
    }
    open = open.filter((index) => !narrow.includes(index))
  }
  return roundToTotal(widths, available)
}

export type InlineSegment =
  | { type: 'text' | 'bold' | 'code'; text: string }
  | { type: 'link' | 'image'; text: string; href: string }

/** Find the matching close, allowing paths with spaces in angle brackets and balanced URL parentheses. */
function destination(text: string, start: number) {
  const angle = text[start] === '<'
  let depth = 0
  for (let i = start; i < Math.min(start + 4096, text.length); i++) {
    const char = text[i]
    if (char === '\n' || char === '\r') return
    if (angle) {
      if (char === '>') {
        if (text[i + 1] === ')' && i > start + 1) return { href: text.slice(start + 1, i), end: i + 2 }
        return
      }
    } else if (char === '(') depth++
    else if (char === ')' && depth-- === 0) {
      const href = text.slice(start, i).trim()
      if (href) return { href, end: i + 1 }
      return
    }
  }
}

export function parseInline(text: string): InlineSegment[] {
  const parts: InlineSegment[] = []
  const token = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(!?)\[([^\[\]\n]*)\]\(/g
  let cursor = 0
  let match
  while ((match = token.exec(text))) {
    if (text[match.index - 1] === '\\') continue
    let part: InlineSegment
    if (match[1]) part = { type: 'code', text: match[1] }
    else if (match[2]) part = { type: 'bold', text: match[2] }
    else {
      const link = destination(text, token.lastIndex)
      if (!link) continue
      part = { type: match[3] ? 'image' : 'link', text: match[4]!, href: link.href }
      token.lastIndex = link.end
    }
    if (match.index > cursor) parts.push({ type: 'text', text: text.slice(cursor, match.index) })
    parts.push(part)
    cursor = token.lastIndex
  }
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) })
  return parts
}

type Target = { kind: 'file'; path: string } | { kind: 'external'; url: string }

const RASTER_IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i
const MEDIA_PATH_FORBIDDEN = /[\x00-\x1f\x7f*?{$]/

/**
 * 把 Markdown 本地图片路径（`file://`、绝对路径、`~/`、Windows 盘符）整成
 * 服务端 `media-image` 可校验的路径；远端 URL、UNC 路径、通配符与控制字符返回 null。
 */
export function normalizeLocalMediaPath(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let candidate: string
  if (/^file:\/\//i.test(trimmed)) {
    const withoutScheme = trimmed.replace(/^file:\/\/(?:localhost)?/i, '')
    if (!withoutScheme.startsWith('/')) return null
    try {
      candidate = decodeURIComponent(withoutScheme.split('#')[0]!.split('?')[0]!)
    } catch {
      return null
    }
  } else {
    // 拒绝 http(s): / data: / javascript: 等 scheme，保留 Windows 盘符 C:\...
    if (!/^[A-Za-z]:[\\/]/.test(trimmed) && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null
    if (trimmed.startsWith('//') || trimmed.startsWith('\\\\') || trimmed.startsWith('#')) return null
    candidate = trimmed.split('#')[0]!.split('?')[0]!
    try {
      candidate = decodeURIComponent(candidate)
    } catch {
      // 非 file:// 的本地路径可能含字面量 `%`（如 100%_pass.png），解码失败保留原文。
    }
  }
  if (!candidate || candidate.startsWith('//') || /^\/?\\\\/.test(candidate)) return null
  const local = candidate.replace(/^\/(?=[A-Za-z]:[\\/])/, '')
  return !local || MEDIA_PATH_FORBIDDEN.test(local) ? null : local
}

/** 会话级媒体图地址；电脑端按会话 workDir / 项目根 / 受信目录校验路径后返回图片字节。 */
export function sessionMediaImageUrl(sessionId: string | undefined, rawSrc: string): string | null {
  if (!sessionId) return null
  const local = normalizeLocalMediaPath(rawSrc)
  if (!local || !RASTER_IMAGE_EXT.test(local)) return null
  return `/api/sessions/${encodeURIComponent(sessionId)}/media-image?path=${encodeURIComponent(local)}`
}

/** File links are always opened with a session-relative path, never a phone filesystem URI. */
export function markdownTarget(href: string, workDir?: string | null): Target | null {
  if (!href || href.length > 4096 || /[\x00-\x1f\x7f]/.test(href)) return null
  let path: string
  try {
    if (/^(?:https?:\/\/|mailto:)/i.test(href)) {
      if (/%(?:0a|0d|00)/i.test(href) || href.includes('\\')) return null
      const url = new URL(href)
      if (url.username || url.password || (url.protocol === 'mailto:' && !url.pathname)) return null
      return { kind: 'external', url: href }
    }
    path = decodeURIComponent(href.split(/[?#]/, 1)[0]!).replace(/\\/g, '/')
  } catch {
    return null
  }
  if (/^file:\/\/\//i.test(path)) path = path.slice(7).replace(/^\/(?=[a-z]:\/)/i, '')
  if (/^[a-z][\w+.-]*:/i.test(path) && !/^[a-z]:\//i.test(path) && !/^[\w-]+\.\w+:\d+(?::\d+)?$/.test(path)) return null
  path = path.replace(/:\d+(?::\d+)?$/, '')
  if (/[\x00-\x1f\x7f]/.test(path) || path.startsWith('//') || path.split('/').includes('..')) return null
  const root = workDir?.replace(/\\/g, '/').replace(/\/+$/, '')
  if (path.startsWith('~/')) {
    const home = root?.match(/^(?:\/(?:home|Users)|[a-z]:\/Users)\/[^/]+/i)?.[0]
    if (!home) return null
    path = home + path.slice(1)
  }
  if (path.startsWith('/') || /^[a-z]:\//i.test(path)) {
    if (root === undefined || !workDir) return null
    const prefix = root + '/'
    const windows = /^[a-z]:\//i.test(prefix)
    if (windows ? !path.toLowerCase().startsWith(prefix.toLowerCase()) : !path.startsWith(prefix)) return null
    path = path.slice(prefix.length)
  }
  path = path.split('/').filter(part => part && part !== '.').join('/')
  if (!path || path.includes(':') || path.startsWith('~')) return null
  return { kind: 'file', path }
}
