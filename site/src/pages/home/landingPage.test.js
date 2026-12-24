import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { landingContent } from './landingContent.ts'

async function loadSite(t) {
  // Load the actual TSX and asset imports without binding a port or starting a file watcher.
  const vite = await createServer({
    root: fileURLToPath(new URL('../../../', import.meta.url)),
    base: '/preview/',
    // Skip the manifest generator so this test leaves a running docs site alone.
    configFile: false,
    resolve: { alias: { '@': fileURLToPath(new URL('../../', import.meta.url)) } },
    plugins: [{
      name: 'fixture-docs-index',
      resolveId(id) {
        if (id === '../generated/docs-index') return '\0fixture-docs-index'
      },
      load(id) {
        if (id === '\0fixture-docs-index') return `
          export const docsContent = {}, imageSizes = {}, navigationGroups = [], sections = []
          export const docsIndex = [
            { path: '/start', locale: 'zh', sourcePath: 'docs/start/index.md', title: '开始使用', section: 'start' },
            { path: '/en/start', locale: 'en', sourcePath: 'docs/en/start/index.md', title: 'Get started', section: 'start' }
          ]`
      }
    }],
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true }
  })
  t.after(() => vite.close())
  return vite
}

test('the landing page renders independent task and feature tabs and localized download links', async t => {
  const vite = await loadSite(t)
  const { default: HomePage } = await vite.ssrLoadModule('/src/pages/home/HomePage.tsx')
  const { PlatformLinks } = await vite.ssrLoadModule('/src/pages/home/LandingControls.tsx')

  for (const [locale, content] of Object.entries(landingContent)) {
    const html = renderToStaticMarkup(createElement(HomePage, { locale }))
    const base = locale === 'en' ? '/preview/en' : '/preview'
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1])
    assert.equal(new Set(ids).size, ids.length, locale)
    for (const [, id] of html.matchAll(/(?:aria-controls="|aria-labelledby="|href="#)([^"]+)"/g)) {
      assert.ok(ids.includes(id), `${locale}: missing target ${id}`)
    }
    assert.equal(html.match(/role="tablist"/g)?.length, 2)
    assert.equal(html.match(/aria-selected="true"/g)?.length, 2)
    assert.ok(html.includes(content.taskSuggestions[0].prompt))
    assert.ok(html.includes(content.overview.title))
    assert.ok(html.includes(content.screenshotNote))
    for (const label of [content.downloads.androidLabel, content.downloads.iphoneLabel]) {
      assert.ok(html.includes(`href="${base}/desktop/remote" aria-label="${label}"`), label)
    }
    // Closed popovers are portaled on demand. Check the trigger and the rendered menu links.
    assert.ok(html.includes(`aria-label="${locale === 'en' ? 'Choose a platform' : '选择下载平台'}"`))
    const links = renderToStaticMarkup(createElement(PlatformLinks, { locale }))
    for (const platform of ['mac', 'win', 'linux']) {
      assert.ok(links.includes(`href="${base}/download?platform=${platform}"`), `${locale}: ${platform}`)
    }
    for (const path of ['/start', '/cases', '/desktop', '/desktop/remote', '/start/privacy']) {
      assert.ok(html.includes(`href="${base}${path}"`), `${locale}: ${path}`)
    }
  }
})

test('home, docs and download navigation share localized routes under a site prefix', async t => {
  const vite = await loadSite(t)
  const { default: HomePage } = await vite.ssrLoadModule('/src/pages/home/HomePage.tsx')
  const { default: DocPage } = await vite.ssrLoadModule('/src/components/DocPage.jsx')
  const { default: DownloadPage } = await vite.ssrLoadModule('/src/pages/download/DownloadPage.tsx')

  for (const locale of ['zh', 'en']) {
    const prefix = locale === 'en' ? '/en' : ''
    const home = '/preview' + (prefix || '/')
    const docs = '/preview' + prefix + '/start'
    const alternate = locale === 'en' ? '/preview' : '/preview/en'
    for (const Page of [HomePage, DocPage, DownloadPage]) {
      const html = renderToStaticMarkup(createElement(Page, { locale, pathname: prefix + '/start' }))
      const header = html.match(/<header class="site-header".*?<\/header>/s)?.[0]
      assert.ok(header, Page.name)
      const section = Page === HomePage ? '' : home
      const faq = Page === HomePage ? section + '#faqs' : `/preview${prefix}/start/faq`
      for (const href of [section + '#discover', section + '#mobile', docs, faq]) {
        assert.ok(header.includes(`href="${href}"`), `${Page.name} ${locale} ${href}`)
      }
      assert.ok(header.includes('aria-keyshortcuts="Control+k Meta+k"'))
      assert.ok(header.includes(`href="${Page === HomePage ? '#top' : home}"`))
      if (Page === DownloadPage) {
        assert.ok(header.includes('href="#download-main"'))
        assert.ok(header.includes(`href="${alternate}/download?platform=`))
      } else {
        assert.ok(header.includes(`href="/preview${prefix}/download`))
      }
      if (Page === DocPage) {
        assert.ok(header.includes(`href="${alternate}/start"`))
        const shortcuts = html.match(/<div class="doc-nav__shortcuts">(.*?)<\/div>/s)?.[1]
        for (const route of ['/start', '/start/models', '/mobile', '/start/troubleshooting']) {
          assert.ok(shortcuts?.includes(`href="/preview${prefix}${route}"`), route)
        }
        const toolbar = html.match(/<div class="doc-mobilebar">(.*?)<\/div>/s)?.[1]
        assert.ok(toolbar?.includes('aria-controls="doc-nav"'))
        assert.ok(toolbar?.includes('aria-keyshortcuts="Control+k Meta+k"'))
      }
    }
  }
})
