import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CircleAlert, Info, Lightbulb, TriangleAlert } from 'lucide-react'
import { Marked, Renderer } from 'marked'
import DOMPurify from 'dompurify'
import { docsContent, docsIndex, imageSizes, navigationGroups } from '../generated/docs-index'

const EXTERNAL_PROTOCOL = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i
const SITE_BASE = `/${String(import.meta.env.BASE_URL || '/').replace(/^\/+|\/+$/g, '')}`
  .replace(/\/{2,}/g, '/')
  .replace(/\/$/, '') || '/'

/* ── 路由归一化 ─────────────────────────────────────────────── */

function cleanRoute(route) {
  const withoutQuery = route.split(/[?#]/, 1)[0]
  let decoded
  try {
    decoded = decodeURIComponent(withoutQuery || '/')
  } catch {
    decoded = withoutQuery || '/'
  }
  let normalized = decoded
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/(?:\.md|\.html)$/i, '')

  if (!normalized.startsWith('/')) normalized = `/${normalized}`
  if (normalized !== '/') normalized = normalized.replace(/\/+$/, '')
  return normalized
}

function splitHref(href) {
  const match = href.match(/^([^?#]*)([?#].*)?$/)
  return { path: match?.[1] || '', suffix: match?.[2] || '' }
}

export function toSiteHref(href) {
  if (!href || href.startsWith('#') || EXTERNAL_PROTOCOL.test(href)) return href

  const { path: rawPath, suffix } = splitHref(href)
  let decodedPath = rawPath
  try {
    decodedPath = decodeURIComponent(rawPath)
  } catch {
    decodedPath = rawPath
  }
  const route = /\.html$/i.test(rawPath)
    ? `/${decodedPath.replace(/^\/+/, '').replace(/\/{2,}/g, '/')}`
    : cleanRoute(rawPath)

  if (SITE_BASE === '/') return `${route}${suffix}`
  if (route === SITE_BASE || route.startsWith(`${SITE_BASE}/`)) return `${route}${suffix}`
  return `${SITE_BASE}${route}${suffix}`
}

function withoutSiteBase(pathname) {
  const route = cleanRoute(pathname)
  if (SITE_BASE === '/') return route
  if (route === SITE_BASE) return '/'
  if (route.startsWith(`${SITE_BASE}/`)) return route.slice(SITE_BASE.length)
  return route
}

/* ── 索引 ───────────────────────────────────────────────────── */

const docsByRoute = new Map(docsIndex.map((doc) => [doc.path.toLowerCase(), doc]))
const docsBySource = new Map(
  docsIndex.map((doc) => [doc.sourcePath.replace(/^docs\//, '').toLowerCase(), doc])
)

/**
 * 2026-07 的信息架构重组把大部分文档挪了位置。老链接（README、外站、App 内）
 * 不能死在 404 上，这里做一次性重定向。
 */
const LEGACY_ROUTES = new Map(Object.entries({
  '/agent': '/internals/agent',
  '/agent/01-usage-guide': '/internals/agent',
  '/agent/02-implementation': '/internals/agent-internals',
  '/agent/03-agent-framework': '/internals/agent-framework',
  '/channel': '/internals/channel',
  '/channel/01-channel-system': '/internals/channel',
  '/channel/02-im-gateway-proposal': '/internals',
  '/desktop/01-quick-start': '/start/first-session',
  '/desktop/02-architecture': '/internals/desktop',
  '/desktop/03-features': '/desktop',
  '/desktop/04-installation': '/start/install',
  '/desktop/05-faq': '/start/troubleshooting',
  '/desktop/06-h5-access': '/desktop/remote',
  '/desktop/07-electron-migration-research': '/internals/desktop',
  '/desktop/08-electron-migration-tasks': '/internals/desktop',
  '/desktop/09-electron-migration-validation-checklist': '/internals/desktop',
  '/desktop/10-release-auto-update': '/internals/contributing',
  '/features/computer-use': '/desktop/computer-use',
  '/features/computer-use-architecture': '/internals/computer-use',
  '/guide/cli-reference': '/cli/reference',
  '/guide/contributing': '/internals/contributing',
  '/guide/env-vars': '/cli/env',
  '/guide/faq': '/start/troubleshooting',
  '/guide/global-usage': '/cli',
  '/guide/quick-start': '/cli',
  '/guide/third-party-models': '/start/models',
  '/internals/computer-use-cef-injection': '/internals/computer-use-contracts',
  '/internals/computer-use-codex-impl-blueprint': '/internals/computer-use-contracts',
  '/internals/computer-use-codex-parity-review': '/internals/computer-use-contracts',
  '/internals/computer-use-codex-redesign': '/internals/computer-use-contracts',
  '/internals/computer-use-handoff': '/internals/computer-use',
  '/internals/computer-use-native-manual-qa': '/internals/computer-use-contracts',
  '/internals/computer-use-native-swift-design': '/internals/computer-use-contracts',
  '/memory': '/internals/memory',
  '/memory/01-usage-guide': '/internals/memory',
  '/memory/02-implementation': '/internals/memory-internals',
  '/memory/03-autodream': '/internals/autodream',
  '/reference/fixes': '/internals',
  '/reference/local-server': '/internals/server',
  '/reference/project-structure': '/internals/structure',
  '/skills': '/internals/skills',
  '/skills/01-usage-guide': '/internals/skills',
  '/skills/02-implementation': '/internals/skills-internals'
}))

export function resolveLegacyRoute(pathname) {
  const route = withoutSiteBase(pathname)
  const isEnglish = route === '/en' || route.startsWith('/en/')
  const bare = isEnglish ? route.slice(3) || '/' : route
  if (bare.toLowerCase() === '/docs') return '/en/start'
  const target = LEGACY_ROUTES.get(bare.toLowerCase())

  if (!target) return null
  const next = isEnglish ? `/en${target}` : target
  return docsByRoute.has(next.toLowerCase()) ? next : null
}

export function findDoc(pathname) {
  if (!pathname) return null
  return docsByRoute.get(withoutSiteBase(pathname).toLowerCase()) || null
}

export function getAllDocs(locale) {
  return docsIndex.filter((doc) => !locale || doc.locale === locale)
}

export function getDocSection(route, locale = 'zh') {
  const doc = typeof route === 'string' ? findDoc(route) : route
  if (!doc) return null
  const group = navigationGroups.find(candidate => candidate.id === doc.navigationGroup)
  const section = group?.sections.find(candidate => candidate.id === doc.navigationSection)
  return group && section ? {
    group: group[locale] || group.id,
    groupId: group.id,
    section: section[locale] || section.id,
    sectionId: section.id
  } : null
}

/** 侧边栏、上下篇和面包屑共用一份双语目录，公开 URL 保持原路径。 */
export function getDocNavigation(locale = 'zh') {
  return navigationGroups.map(group => {
    const sections = group.sections.map(section => ({
      id: section.id,
      label: section[locale] || section.id,
      items: section.pages.flatMap(page => {
        const route = locale === 'en' ? `/en${page.route}` : page.route
        const item = navigationItem(findDoc(route), locale)
        return item ? [item] : []
      })
    }))
    return {
      id: group.id,
      label: group[locale] || group.id,
      separate: Boolean(group.separate),
      sections,
      items: sections.flatMap(section => section.items)
    }
  })
}

function navigationItem(doc, locale) {
  if (!doc) return null
  return {
    label: doc.navTitle || doc.title,
    route: doc.path,
    section: getDocSection(doc, locale)?.group,
    title: doc.title
  }
}

export function alternateLocaleRoute(doc) {
  if (!doc) return '/'

  const source = doc.sourcePath.replace(/^docs\//, '')
  const target = doc.locale === 'en' ? source.replace(/^en\//, '') : `en/${source}`
  const alternate = docsBySource.get(target.toLowerCase())

  if (alternate) return alternate.path
  return doc.locale === 'en' ? '/start' : '/en/start'
}

export function getAdjacentDocs(doc, navigation) {
  const group = navigation.find(candidate => candidate.id === doc?.navigationGroup)
  if (!group) return { next: null, previous: null }
  const index = group.items.findIndex(item => item.route === doc.path)
  const nextRoute = docsByRoute.get(doc.path.toLowerCase())?.nextRoute
  const explicitNext = nextRoute
    ? findDoc(doc.locale === 'en' ? `/en${nextRoute}` : nextRoute)
    : null
  const next = explicitNext || findDoc(group.items[index + 1]?.route)
  const previous = findDoc(group.items[index - 1]?.route)

  return {
    next: navigationItem(next, doc.locale),
    previous: navigationItem(previous, doc.locale)
  }
}

/** 按需拉取一篇文档的正文，Vite 会把每篇切成独立 chunk。 */
export async function loadDocContent(route) {
  const load = docsContent[route]
  if (!load) return null
  const module = await load()
  return module.default
}

/* ── Markdown 渲染 ──────────────────────────────────────────── */

function normalizeRelativePath(basePath, targetPath) {
  const segments = basePath.split('/')
  segments.pop()

  for (const segment of targetPath.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }

  return segments.join('/')
}

function resolveSourceReference(doc, href) {
  const { path: rawPath, suffix } = splitHref(href)
  if (!rawPath || rawPath.startsWith('#') || EXTERNAL_PROTOCOL.test(rawPath)) return href

  const source = doc.sourcePath.replace(/^docs\//, '')
  const sourcePath = rawPath.startsWith('/')
    ? rawPath.replace(/^\/+/, '')
    : normalizeRelativePath(source, rawPath)

  return { sourcePath, suffix }
}

export function resolveDocHref(doc, href) {
  const reference = resolveSourceReference(doc, href)
  if (typeof reference === 'string') return reference

  const { sourcePath, suffix } = reference
  if (/\.html$/i.test(sourcePath)) return `/${sourcePath.replace(/^\/+/, '')}${suffix}`

  const markdownPath = sourcePath.endsWith('.md') ? sourcePath : `${sourcePath.replace(/\/+$/, '')}.md`
  const indexPath = `${sourcePath.replace(/\/+$/, '')}/index.md`
  const target = docsBySource.get(markdownPath.toLowerCase())
    || docsBySource.get(indexPath.toLowerCase())

  if (target) return `${target.path}${suffix}`
  return `${cleanRoute(`/${sourcePath}`)}${suffix}`
}

export function resolveDocAsset(doc, href) {
  if (!href || EXTERNAL_PROTOCOL.test(href) || href.startsWith('data:')) return href

  const reference = resolveSourceReference(doc, href)
  if (typeof reference === 'string') return reference
  return `${toSiteHref(`/${reference.sourcePath}`)}${reference.suffix}`
}

function plainText(value) {
  return value
    .replace(/<[^>]*>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .trim()
}

function textFromTokens(tokens = []) {
  return tokens.map((token) => {
    if (typeof token.text === 'string') return plainText(token.text)
    if (Array.isArray(token.tokens)) return textFromTokens(token.tokens)
    return ''
  }).join('')
}

export function slugifyHeading(value) {
  return plainText(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
}

function escapeAttribute(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** 提示块默认表头：随文档语言切换，避免英文页出现中文表头。 */
const CALLOUT_HEADINGS = {
  zh: { danger: '注意', info: '说明', tip: '提示', warning: '当心' },
  en: { danger: 'Important', info: 'Note', tip: 'Tip', warning: 'Warning' }
}

const CALLOUT_ICONS = {
  info: Info,
  tip: Lightbulb,
  warning: TriangleAlert,
  danger: CircleAlert
}

function preprocessDirectives(markdown, locale = 'zh') {
  const headings = CALLOUT_HEADINGS[locale] || CALLOUT_HEADINGS.zh
  const fencedBlocks = []
  const protectedBlocks = []
  let fence = null
  let blockLines = []

  for (const line of markdown.match(/[^\n]*\n|[^\n]+$/g) || []) {
    if (fence) {
      blockLines.push(line)
      const closing = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*(?:\r?\n)?$/)
      if (closing && closing[1][0] === fence[0] && closing[1].length >= fence.length) {
        protectedBlocks.push({ indent: '', lines: blockLines })
        fencedBlocks.push(blockLines.join(''))
        fence = null
        blockLines = []
      }
      continue
    }

    const opener = line.match(/^([ \t]*)(`{3,}|~{3,})([^\r\n]*)/)
    if (opener && !(opener[2][0] === '`' && opener[3].includes('`'))) {
      fence = opener[2]
      blockLines = [line]
      continue
    }
    const last = protectedBlocks[protectedBlocks.length - 1]
    if (last?.indent === null) last.lines.push(line)
    else protectedBlocks.push({ indent: null, lines: [line] })
  }
  if (fence) {
    protectedBlocks.push({ indent: '', lines: blockLines })
    fencedBlocks.push(blockLines.join(''))
  }

  let fenceRank = 0
  return protectedBlocks.map(block => {
    if (block.indent !== null) return fencedBlocks[fenceRank++]
    const steps = block.lines.join('').replace(
      /^(:{3,})[ \t]*steps[ \t]*\r?\n([\s\S]*?)^\1[ \t]*\r?$/gm,
      (_, _fence, content) => `<div class="doc-steps">\n\n${content.trim()}\n\n</div>\n\n`
    )
    const cards = steps.replace(
      /^(:{3,})[ \t]*cards[ \t]*\r?\n([\s\S]*?)^\1[ \t]*\r?$/gm,
      (_, _fence, content) => `<div class="doc-cards">\n\n${content.trim()}\n\n</div>\n\n`
    )
    return cards.replace(
      /^(:{3,})[ \t]*(info|tip|warning|danger)?[ \t]*([^\n]*)\r?\n([\s\S]*?)^\1[ \t]*\r?$/gm,
      (_, _fence, kind = 'info', label, content) => {
        const safeKind = kind || 'info'
        const heading = label.trim() || headings[safeKind]
        const icon = renderToStaticMarkup(createElement(CALLOUT_ICONS[safeKind], { size: 18, strokeWidth: 1.75, 'aria-hidden': true }))
        return `<aside class="doc-callout doc-callout--${safeKind}">\n<strong>${icon}<span>${escapeAttribute(heading)}</span></strong>\n\n${content.trim()}\n</aside>\n\n`
      }
    )
  }).join('')
}

/** 语法高亮按需加载：首屏不为它买单，加载好之后重渲染一次。 */
let highlighter = null
let highlighterPromise = null

export function getHighlighter() {
  return highlighter
}

export function ensureHighlighter() {
  if (highlighter) return Promise.resolve(highlighter)
  if (highlighterPromise) return highlighterPromise

  highlighterPromise = (async () => {
    const [{ default: hljs }, ...languages] = await Promise.all([
      import('highlight.js/lib/core'),
      import('highlight.js/lib/languages/bash'),
      import('highlight.js/lib/languages/typescript'),
      import('highlight.js/lib/languages/javascript'),
      import('highlight.js/lib/languages/json'),
      import('highlight.js/lib/languages/yaml'),
      import('highlight.js/lib/languages/xml'),
      import('highlight.js/lib/languages/markdown'),
      import('highlight.js/lib/languages/powershell'),
      import('highlight.js/lib/languages/nginx'),
      import('highlight.js/lib/languages/css'),
      import('highlight.js/lib/languages/ini'),
      import('highlight.js/lib/languages/python'),
      import('highlight.js/lib/languages/diff')
    ])

    const names = [
      'bash', 'typescript', 'javascript', 'json', 'yaml', 'xml', 'markdown',
      'powershell', 'nginx', 'css', 'ini', 'python', 'diff'
    ]
    names.forEach((name, index) => hljs.registerLanguage(name, languages[index].default))
    hljs.registerAliases(['sh', 'shell', 'zsh', 'console'], { languageName: 'bash' })
    hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' })
    hljs.registerAliases(['js', 'jsx', 'mjs'], { languageName: 'javascript' })
    hljs.registerAliases(['yml'], { languageName: 'yaml' })
    hljs.registerAliases(['html', 'svg'], { languageName: 'xml' })
    hljs.registerAliases(['md'], { languageName: 'markdown' })
    hljs.registerAliases(['toml', 'conf', 'env', 'dotenv'], { languageName: 'ini' })
    hljs.registerAliases(['py'], { languageName: 'python' })

    hljs.configure({ classPrefix: 'hljs-' })
    highlighter = hljs
    return hljs
  })()

  return highlighterPromise
}

export function renderMarkdown(doc, markdown) {
  const renderer = new Renderer()
  const headingCounts = new Map()
  const tableOfContents = []
  const hljs = highlighter

  renderer.heading = function heading({ tokens, depth }) {
    const content = this.parser.parseInline(tokens)
    const text = textFromTokens(tokens) || plainText(content)
    const baseSlug = slugifyHeading(text) || 'section'
    const count = headingCounts.get(baseSlug) || 0
    const id = count === 0 ? baseSlug : `${baseSlug}-${count}`
    headingCounts.set(baseSlug, count + 1)

    if (depth >= 2 && depth <= 3) tableOfContents.push({ depth, id, text })

    const anchor = depth >= 2 && depth <= 3
      ? `<a class="doc-anchor" href="#${escapeAttribute(id)}" aria-label="${escapeAttribute(text)}">#</a>`
      : ''

    return `<h${depth} id="${escapeAttribute(id)}">${content}${anchor}</h${depth}>`
  }

  renderer.link = function link({ href, title, tokens }) {
    const resolvedHref = resolveDocHref(doc, href)
    const isExternal = EXTERNAL_PROTOCOL.test(resolvedHref)
    const isStaticHtml = /\.html(?:[?#]|$)/i.test(resolvedHref)
    const isInternalRoute = !isExternal && !isStaticHtml && resolvedHref.startsWith('/')
    const titleAttribute = title ? ` title="${escapeAttribute(title)}"` : ''
    const extra = isExternal
      ? ' target="_blank" rel="noreferrer noopener"'
      : isInternalRoute
        ? ` data-doc-link data-doc-route="${escapeAttribute(resolvedHref)}"`
        : ''
    const publicHref = isExternal ? resolvedHref : toSiteHref(resolvedHref)
    return `<a href="${escapeAttribute(publicHref)}"${titleAttribute}${extra}>${this.parser.parseInline(tokens)}</a>`
  }

  renderer.image = function image({ href, title, text }) {
    const resolvedHref = resolveDocAsset(doc, href)
    const titleAttribute = title ? ` title="${escapeAttribute(title)}"` : ''
    // 带上真实像素尺寸，浏览器才能在图片下载完之前按比例留位，正文不会跳。
    const size = imageSizes[resolvedHref.split(/[?#]/, 1)[0]]
    const sizeAttributes = size ? ` width="${size[0]}" height="${size[1]}"` : ''
    // 竖图（手机截图、聊天软件的扫码页）在正文列宽下能铺满两屏，得单独限高。
    // 构建期就知道比例，所以这里标出来，CSS 不用去猜文件名。
    const tall = size ? ` data-tall="${size[1] / size[0] > 1.1}"` : ''
    return `<img src="${escapeAttribute(resolvedHref)}" alt="${escapeAttribute(text || '')}"${titleAttribute}${sizeAttributes}${tall} loading="lazy" decoding="async">`
  }

  // 宽表格在窄屏上必须自己横向滚动，不能把页面撑出横向滚动条。
  renderer.table = function table(token) {
    const header = `<tr>${token.header.map((cell, index) =>
      `<th${token.align[index] ? ` style="text-align:${token.align[index]}"` : ''}>${this.parser.parseInline(cell.tokens)}</th>`
    ).join('')}</tr>`

    const body = token.rows.map((row) =>
      `<tr>${row.map((cell, index) =>
        `<td${token.align[index] ? ` style="text-align:${token.align[index]}"` : ''}>${this.parser.parseInline(cell.tokens)}</td>`
      ).join('')}</tr>`
    ).join('')

    return `<div class="doc-table-wrap"><table><thead>${header}</thead><tbody>${body}</tbody></table></div>`
  }

  renderer.code = function code({ text, lang }) {
    const language = (lang || '').trim().split(/\s+/)[0]
    if (language === 'mermaid') {
      return `<div class="doc-mermaid" data-mermaid-pending="true"><pre>${escapeAttribute(text)}</pre></div>`
    }

    let markup = escapeAttribute(text)
    if (hljs && language && hljs.getLanguage(language)) {
      try {
        markup = hljs.highlight(text, { ignoreIllegals: true, language }).value
      } catch {
        markup = escapeAttribute(text)
      }
    }

    const className = language ? ` class="language-${escapeAttribute(language)}"` : ''
    return `<pre data-language="${escapeAttribute(language || 'text')}"><code${className}>${markup}</code></pre>`
  }

  const parser = new Marked({ gfm: true, renderer })
  const html = DOMPurify.sanitize(parser.parse(preprocessDirectives(markdown, doc?.locale)), {
    ADD_ATTR: [
      'aria-label',
      'data-doc-link',
      'data-doc-route',
      'data-language',
      'data-mermaid-pending',
      'data-tall',
      'decoding',
      'height',
      'loading',
      'target',
      'width',
      'viewbox',
      'd',
      'cx',
      'cy',
      'r',
      'aria-hidden'
    ],
    ADD_TAGS: ['svg', 'circle', 'path', 'line', 'polyline', 'polygon', 'rect'],
    FORBID_TAGS: ['embed', 'form', 'iframe', 'input', 'object', 'script', 'style', 'textarea']
  })

  return { html, tableOfContents }
}

export function isDocRoute(pathname) {
  return Boolean(findDoc(pathname)) || Boolean(resolveLegacyRoute(pathname))
}

export { docsIndex }
