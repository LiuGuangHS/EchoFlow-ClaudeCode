import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { landingContent } from './landingContent.ts'

test('the landing page renders independent task and feature tabs and localized download links', async t => {
  // Load the actual TSX and asset imports without binding a port or starting a file watcher.
  const vite = await createServer({
    root: fileURLToPath(new URL('../../../', import.meta.url)),
    base: '/preview/',
    // Skip the manifest generator so this test leaves a running docs site alone.
    configFile: false,
    resolve: { alias: { '@': fileURLToPath(new URL('../../', import.meta.url)) } },
    plugins: [{
      name: 'empty-docs-index',
      resolveId(id) {
        if (id === '../generated/docs-index') return '\0empty-docs-index'
      },
      load(id) {
        if (id === '\0empty-docs-index') return 'export const docsContent = {}, docsIndex = [], imageSizes = {}, sections = []'
      }
    }],
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true }
  })
  t.after(() => vite.close())
  const { default: HomePage } = await vite.ssrLoadModule('/src/pages/home/HomePage.tsx')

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
    for (const platform of ['mac', 'win', 'linux']) {
      assert.ok(html.includes(`href="${base}/download?platform=${platform}"`), `${locale}: ${platform}`)
    }
    for (const path of ['/start', '/cases', '/desktop', '/desktop/remote', '/start/privacy']) {
      assert.ok(html.includes(`href="${base}${path}"`), `${locale}: ${path}`)
    }
  }
})
