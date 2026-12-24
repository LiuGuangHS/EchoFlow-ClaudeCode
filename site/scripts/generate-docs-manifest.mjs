import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { readImageSize } from './image-size.mjs'
import { docGroupForRoute, docGroups, docPageForRoute, docPages } from '../src/content/docNavigation.js'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const siteDir = path.resolve(scriptDir, '..')
const repoDir = path.resolve(siteDir, '..')
const docsDir = path.join(repoDir, 'docs')
const generatedDir = path.join(siteDir, 'src', 'generated')
const contentDir = path.join(generatedDir, 'content')

export const paths = {
  contentDir,
  docsDir,
  generatedDir,
  repoDir,
  siteDir
}

const excludedDirectoryNames = new Set(['superpowers', 'ui-clone', 'public', 'images', '_internal'])
const excludedFiles = new Set(['AGENTS.md'])

/** 公开分区的顺序与标题；未登记的目录会在生成前报错。 */
export const sections = [
  { id: 'start', zh: '开始使用', en: 'Get started' },
  { id: 'cases', zh: '实战案例', en: 'Practical guides' },
  { id: 'desktop', zh: '桌面端功能', en: 'Desktop app' },
  { id: 'mobile', zh: '移动端', en: 'Mobile app' },
  { id: 'im', zh: 'IM 接入', en: 'Messaging' },
  { id: 'cli', zh: '命令行', en: 'Command line' },
  { id: 'internals', zh: '深入原理', en: 'Internals' }
]

export const navigationGroups = docGroups

const sectionIndex = new Map(sections.map((section, index) => [section.id, index]))

function toPosix(value) {
  return value.split(path.sep).join('/')
}

function shouldInclude(relativePath) {
  const normalized = toPosix(relativePath)
  const parts = normalized.split('/')

  return normalized.endsWith('.md')
    && !excludedFiles.has(path.posix.basename(normalized))
    && !parts.some((part) => excludedDirectoryNames.has(part))
}

async function listMarkdownFiles(directory, prefix = '') {
  const entries = await fs.readdir(directory, { withFileTypes: true })
  const files = []

  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const relativePath = prefix ? path.join(prefix, entry.name) : entry.name
    const absolutePath = path.join(directory, entry.name)

    if (entry.isDirectory()) {
      if (!excludedDirectoryNames.has(entry.name)) {
        files.push(...await listMarkdownFiles(absolutePath, relativePath))
      }
      continue
    }

    if (entry.isFile() && shouldInclude(relativePath)) {
      files.push(toPosix(relativePath))
    }
  }

  return files
}

function parseFrontmatter(markdown) {
  const source = markdown.replace(/\r\n/g, '\n')
  if (!source.startsWith('---\n')) {
    return { body: source, attributes: {} }
  }

  const closingIndex = source.indexOf('\n---\n', 4)
  if (closingIndex === -1) {
    return { body: markdown, attributes: {} }
  }

  const rawFrontmatter = source.slice(4, closingIndex)
  const attributes = {}

  for (const line of rawFrontmatter.split('\n')) {
    const match = line.match(/^([A-Za-z][\w-]*):\s*(.+)$/)
    if (match) {
      attributes[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2').trim()
    }
  }

  return {
    body: source.slice(closingIndex + 5),
    attributes
  }
}

function plainText(value) {
  return value
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[`*_~>#|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractTitle(body, frontmatter, fallback) {
  if (frontmatter.title) return plainText(frontmatter.title)
  const heading = body.match(/^#\s+(.+)$/m)
  return heading ? plainText(heading[1]) : fallback
}

function extractDescription(body, frontmatter) {
  if (frontmatter.description) return plainText(frontmatter.description).slice(0, 180)

  const withoutFences = body.replace(/```[\s\S]*?```/g, '')
  const paragraph = withoutFences.split(/\n\s*\n/).find((candidate) => {
    const value = candidate.trim()
    return value
      && !value.startsWith('#')
      && !value.startsWith('!')
      && !value.startsWith('<')
      && !value.startsWith('|')
      && !value.startsWith(':::')
  })

  return plainText(paragraph || '').slice(0, 180)
}

/** 搜索用的正文摘要：去掉代码块和标记，保留可读文字。 */
function searchBody(body) {
  return plainText(body.replace(/```[\s\S]*?```/g, ' ')).slice(0, 1400)
}

function routeFromRelativePath(relativePath) {
  const withoutExtension = relativePath.replace(/\.md$/i, '')
  const withoutIndex = withoutExtension.replace(/(^|\/)index$/i, '$1')
  return `/${withoutIndex}`.replace(/\/+/g, '/').replace(/\/$/, '') || '/'
}

function moduleIdFor(relativePath) {
  return relativePath.replace(/\.md$/i, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function buildRecord(relativePath, markdown) {
  const { body, attributes } = parseFrontmatter(markdown)
  for (const field of ['title', 'nav_title', 'description', 'order']) {
    const value = attributes[field]
    if (!value || (field === 'order' && !/^-?\d+$/.test(value))) {
      throw new Error(`docs/${relativePath}: invalid or missing frontmatter ${field}`)
    }
  }
  const segments = relativePath.split('/')
  const locale = segments[0] === 'en' ? 'en' : 'zh'
  const localeRelativePath = locale === 'en' ? segments.slice(1).join('/') : relativePath
  const section = localeRelativePath.split('/')[0]
  if (!sectionIndex.has(section)) {
    throw new Error(`docs/${relativePath}: unregistered documentation section ${section}`)
  }
  const route = routeFromRelativePath(relativePath)
  const basename = path.posix.basename(relativePath, '.md')
  const fallbackTitle = basename === 'index'
    ? section
    : basename.replace(/^\d+-/, '').replaceAll('-', ' ')

  const title = extractTitle(body, attributes, fallbackTitle)
  const explicitOrder = Number.parseInt(attributes.order ?? '', 10)
  const navigationPage = docPageForRoute(route)
  const navigationGroup = docGroupForRoute(route)
  if (!navigationPage || !navigationGroup) {
    throw new Error(`${route}: missing entry in site/src/content/docNavigation.js`)
  }

  return {
    body,
    content: markdown,
    description: extractDescription(body, attributes),
    locale,
    moduleId: moduleIdFor(relativePath),
    navTitle: attributes.nav_title ? plainText(attributes.nav_title) : title,
    navigationGroup: navigationGroup.id,
    navigationSection: navigationPage.section,
    navigationRank: docPages.indexOf(navigationPage),
    navigationTitle: navigationPage[locale],
    nextRoute: navigationPage.next,
    order: Number.isFinite(explicitOrder) ? explicitOrder : (basename === 'index' ? 0 : 900),
    path: route,
    search: searchBody(body),
    section,
    sectionRank: sectionIndex.get(section),
    slug: route.replace(/^\//, ''),
    sourcePath: `docs/${relativePath}`,
    title
  }
}

function sortRecords(records) {
  return [...records].sort((left, right) => {
    if (left.locale !== right.locale) return left.locale.localeCompare(right.locale)
    return left.navigationRank - right.navigationRank
  })
}

async function emptyDirectory(directory) {
  await fs.rm(directory, { force: true, recursive: true })
  await fs.mkdir(directory, { recursive: true })
}

const IMAGE_EXTENSIONS = new Set(['.png', '.webp', '.jpg', '.jpeg', '.gif'])

/**
 * 站点资源路径 → 像素尺寸。渲染时写进 <img width height>，
 * 浏览器就能在图片下载完之前留出正确的位置，懒加载不再让正文跳动。
 */
async function collectImageSizes(directory, prefix = '') {
  const sizes = {}
  let entries

  try {
    entries = await fs.readdir(directory, { withFileTypes: true })
  } catch {
    return sizes
  }

  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name)
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name

    if (entry.isDirectory()) {
      Object.assign(sizes, await collectImageSizes(absolutePath, relativePath))
      continue
    }

    if (!IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue

    const size = await readImageSize(absolutePath)
    if (size?.width && size?.height) sizes[`/${relativePath}`] = [size.width, size.height]
  }

  return sizes
}

export async function generateDocsManifest() {
  const relativePaths = await listMarkdownFiles(docsDir)
  const records = []

  for (const relativePath of relativePaths) {
    const markdown = await fs.readFile(path.join(docsDir, relativePath), 'utf8')
    records.push(buildRecord(relativePath, markdown))
  }

  const publicPaths = new Set(relativePaths)
  for (const relativePath of relativePaths) {
    const counterpart = relativePath.startsWith('en/') ? relativePath.slice(3) : `en/${relativePath}`
    if (!publicPaths.has(counterpart)) {
      throw new Error(`docs/${relativePath}: missing translation docs/${counterpart}`)
    }
  }

  for (const page of docPages) {
    if (!records.some(record => record.locale === 'zh' && record.path === page.route)) {
      throw new Error(`site/src/content/docNavigation.js: missing document for ${page.route}`)
    }
    if (!records.some(record => record.locale === 'en' && record.path === `/en${page.route}`)) {
      throw new Error(`site/src/content/docNavigation.js: missing English document for ${page.route}`)
    }
  }

  const sorted = sortRecords(records)

  await fs.mkdir(generatedDir, { recursive: true })
  await emptyDirectory(contentDir)

  // 每篇正文单独成模块，路由表里用动态 import 拿 —— 打开一篇文档不再下载全部 80 篇。
  // 写的是去掉 frontmatter 之后的 body，渲染层拿到就能直接解析。
  for (const record of sorted) {
    await fs.writeFile(
      path.join(contentDir, `${record.moduleId}.js`),
      `export default ${JSON.stringify(record.body)}\n`,
      'utf8'
    )
  }

  const index = sorted.map((record) => ({
    description: record.description,
    locale: record.locale,
    navTitle: record.navigationTitle,
    navigationGroup: record.navigationGroup,
    navigationSection: record.navigationSection,
    navigationRank: record.navigationRank,
    nextRoute: record.nextRoute,
    order: record.order,
    path: record.path,
    section: record.section,
    slug: record.slug,
    sourcePath: record.sourcePath,
    title: record.title
  }))

  const loaders = sorted
    .map((record) => `  ${JSON.stringify(record.path)}: () => import('./content/${record.moduleId}.js'),`)
    .join('\n')

  const imageSizes = await collectImageSizes(path.join(docsDir, 'images'), 'images')

  await fs.writeFile(
    path.join(generatedDir, 'docs-index.js'),
    [
      '// 由 scripts/generate-docs-manifest.mjs 生成，请勿手工编辑。',
      `export const sections = ${JSON.stringify(sections, null, 2)}`,
      `export const navigationGroups = ${JSON.stringify(navigationGroups, null, 2)}`,
      '',
      `export const docsIndex = ${JSON.stringify(index, null, 2)}`,
      '',
      `export const imageSizes = ${JSON.stringify(imageSizes)}`,
      '',
      'export const docsContent = {',
      loaders,
      '}',
      ''
    ].join('\n'),
    'utf8'
  )

  await fs.writeFile(
    path.join(generatedDir, 'search-index.js'),
    [
      '// 由 scripts/generate-docs-manifest.mjs 生成，请勿手工编辑。',
      `export default ${JSON.stringify(sorted.map((record) => ({
        d: record.description,
        l: record.locale,
        p: record.path,
        s: record.section,
        t: record.title,
        x: record.search
      })))}`,
      ''
    ].join('\n'),
    'utf8'
  )

  return { records: sorted, sections }
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  const { records } = await generateDocsManifest()
  console.log(`Generated docs index for ${records.length} pages.`)
}
