import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

// Exercise the production heading renderer without Vite or a browser; sanitization is checked in the browser smoke.
const source = (await readFile(new URL('./docs.js', import.meta.url), 'utf8'))
  .replace('import.meta.env.BASE_URL', "'/'")
  .replace("import { docsContent, docsIndex, imageSizes, navigationGroups } from '../generated/docs-index'", 'const docsContent = {}, docsIndex = [], imageSizes = {}, navigationGroups = []')
  .replace("import DOMPurify from 'dompurify'", 'const DOMPurify = { sanitize: html => html }')
  .replace("'marked'", JSON.stringify(import.meta.resolve('marked')))
  .replace("'react'", JSON.stringify(import.meta.resolve('react')))
  .replace("'react-dom/server'", JSON.stringify(import.meta.resolve('react-dom/server')))
  .replace("'lucide-react'", JSON.stringify(import.meta.resolve('lucide-react')))
const { findDoc, isDocRoute, renderMarkdown, toSiteHref } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)

const publishedAnchors = {
  zh: [
    '环境准备', '四层门禁分工', '普通-pr-的影响面检查', '无模型的端到端-agent-门禁',
    'ai-coding-agent-修复循环', '回归测试设计', '覆盖率参考', '维护-agent-指导', '功能质量契约',
    '本机-push-前提醒', 'pr-ci-合并门禁', '门禁红了怎么办', '按改动范围补充测试',
    '真实模型-baseline', '什么时候必须跑-baseline', 'release-门禁', '发版与自动更新',
    '产物命名', '签名-secrets', '发版前检查', '发版步骤', '验证一条真实更新链路',
    'pr-提交流程', '常见问题', '没有-provider-可以跑吗', 'provider-selector-冲突怎么办', '模型-id-里带冒号怎么办',
  ],
  en: [
    'setup', 'gate-tiers', 'path-aware-pr-checks', 'deterministic-agent-gate-no-model-required',
    'ai-coding-agent-fix-loop', 'regression-test-design', 'coverage-references', 'maintaining-agent-instructions',
    'feature-quality-contract', 'local-pre-push-reminder', 'pr-ci-merge-gate', 'when-the-gate-is-red',
    'area-specific-checks', 'live-model-baseline', 'when-to-run-the-baseline', 'release-gate',
    'releases-and-auto-update', 'artifact-names', 'signing-secrets', 'pre-release-checks', 'release-steps',
    'verify-one-real-update-path', 'pr-workflow', 'faq', 'can-i-run-checks-without-a-provider',
    'what-if-provider-selectors-conflict', 'what-if-a-model-id-contains-a-colon',
  ],
}

for (const locale of ['zh', 'en']) {
  test(`${locale} consolidated contribution guidance retains published heading anchors and runbook links`, async () => {
    const prefix = locale === 'en' ? 'en/' : ''
    const markdown = await readFile(new URL(`../../../docs/${prefix}internals/contributing.md`, import.meta.url), 'utf8')
    const doc = { locale, sourcePath: `docs/${prefix}internals/contributing.md`, path: `/${prefix}internals/contributing` }
    const { html, tableOfContents } = renderMarkdown(doc, markdown.replace(/^---\n[\s\S]*?\n---\n/, ''))
    const ids = [...html.matchAll(/<h[1-6] id="([^"]+)"/g)].map((match) => match[1])
    for (const anchor of publishedAnchors[locale]) {
      assert.ok(ids.includes(anchor), `missing published anchor #${anchor}`)
    }
    assert.equal(ids.length, new Set(ids).size, 'headings must have unique IDs')
    const diagnosis = locale === 'en' ? 'evidence-and-failure-diagnosis' : '证据与失败诊断'
    assert.ok(tableOfContents.some(({ id }) => id === diagnosis), 'shared evidence diagnosis must be discoverable')
    const runbooks = [
      `../../../docs/${prefix}_internal/release-windows.md`,
      '../../../CONTRIBUTING.md',
      ...(locale === 'zh' ? ['../../../docs/_internal/quality-baseline.md', '../../../.agents/workflows/issue-router.md', '../../../.github/pull_request_template.md'] : []),
    ]
    for (const runbook of runbooks) {
      const body = await readFile(new URL(runbook, import.meta.url), 'utf8')
      for (const [, target, anchor] of body.matchAll(/\]\(([^)]*internals\/contributing\.md)#([^)]*)\)/g)) {
        const targetLocale = target.includes('docs/en/') ? 'en' : target.includes('docs/internals/') ? 'zh' : locale
        if (targetLocale === locale) assert.ok(ids.includes(decodeURIComponent(anchor)), `${runbook}: missing rendered target #${anchor}`)
      }
    }
    assert.doesNotMatch(markdown, /\]\([^)]*_internal/)
  })
}

test('document directives render shared steps, cards and callouts', () => {
  const doc = { locale: 'zh', sourcePath: 'docs/start/index.md', path: '/start' }
  const { html } = renderMarkdown(doc, [
    ':::steps',
    '1. **安装**',
    '',
    '   下载安装包。',
    '',
    '2. **连接模型**',
    '',
    '   选择一种接入方式。',
    ':::',
    '',
    ':::cards',
    '- **[SiHub](./account.md)**',
    '',
    '  使用已有账号连接模型。',
    ':::',
    '',
    ':::warning',
    '保管好凭据。',
    ':::'
  ].join('\n'))
  assert.match(html, /<div class="doc-steps">\s*<ol>/)
  assert.match(html, /<div class="doc-cards">/)
  assert.match(html, /doc-callout--warning/)
  assert.match(html, /<strong><svg[^>]*aria-hidden="true"[^>]*>.*<\/svg><span>当心<\/span><\/strong>/s)
})

test('fenced code examples keep directive syntax literal while real directives still render', () => {
  const doc = { locale: 'zh', sourcePath: 'docs/start/index.md', path: '/start' }
  for (const [open, close] of [['```md', '```'], ['~~~markdown', '~~~']]) {
    for (const newline of ['\n', '\r\n']) {
      const markdown = [
        open,
        ':::steps',
        '1. 示例步骤',
        ':::',
        ':::cards',
        '- **[示例](./account.md)**',
        ':::',
        close,
        '',
        ':::tip',
        '真实提示。',
        ':::'
      ].join(newline)
      const { html } = renderMarkdown(doc, markdown)
      assert.match(html, /<pre[^>]*><code[^>]*>:::steps/)
      assert.match(html, /:::cards/)
      assert.doesNotMatch(html, /<div class="doc-steps">/)
      assert.doesNotMatch(html, /<div class="doc-cards">/)
      assert.match(html, /doc-callout--tip/)
    }
  }
})

test('an unclosed fence and a literal placeholder token do not leak preprocessing markers', () => {
  const doc = { locale: 'zh', sourcePath: 'docs/start/index.md', path: '/start' }
  const { html } = renderMarkdown(doc, [
    '`__echoflow_fenced_code__0__`',
    '',
    '```md',
    ':::steps',
    '1. 未闭合示例',
  ].join('\n'))
  assert.match(html, /<pre[^>]*><code[^>]*>:::steps/)
  assert.doesNotMatch(html, /<div class="doc-steps">/)
  assert.match(html, /__echoflow_fenced_code__0__/)
  assert.doesNotMatch(html, /__echoflow_fenced_code___/)
})

test('malformed percent escapes fall back to the normal missing-route path', () => {
  for (const route of ['/start/%', '/start/%E0%A4%A', '/en/start/%']) {
    assert.equal(findDoc(route), null)
    assert.equal(isDocRoute(route), false)
    assert.equal(typeof toSiteHref(route), 'string')
  }
  assert.equal(typeof toSiteHref('/diagram/%.html'), 'string')
})

test('only internal document routes receive SPA navigation metadata', () => {
  const doc = { locale: 'zh', sourcePath: 'docs/start/index.md', path: '/start' }
  const { html } = renderMarkdown(doc, [
    '[内部](./account.md)',
    '[静态](./diagram.html)',
    '[锚点](#section)',
    '[外部](https://example.test)',
  ].join('\n\n'))
  assert.match(html, /href="\/start\/account" data-doc-link data-doc-route="\/start\/account"/)
  assert.match(html, /href="\/start\/diagram\.html"/)
  assert.doesNotMatch(html, /href="\/start\/diagram\.html"[^>]*data-doc-link/)
  assert.match(html, /href="#section"/)
  assert.doesNotMatch(html, /href="#section"[^>]*data-doc-link/)
  assert.match(html, /href="https:\/\/example\.test" target="_blank"/)
  assert.doesNotMatch(html, /href="https:\/\/example\.test"[^>]*data-doc-link/)
})
