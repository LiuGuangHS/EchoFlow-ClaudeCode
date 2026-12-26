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

test('localized screenshot buttons preserve image dimensions, accessible names and zoom affordances', async t => {
  const vite = await loadSite(t)
  const { default: HomePage } = await vite.ssrLoadModule('/src/pages/home/HomePage.tsx')
  for (const [locale, { hero, mobile }] of Object.entries(landingContent)) {
    const html = renderToStaticMarkup(createElement(HomePage, { locale }))
    const en = locale === 'en'
    const expected = [
      [hero.desktopAlt, en ? 'Enlarge the desktop view' : '放大查看桌面端'],
      [hero.phoneAlt, en ? 'Enlarge the phone view' : '放大查看手机端'],
      ...mobile.screens.map(({ alt, caption }) => [alt, en ? `Enlarge ${caption}` : `放大查看${caption}`])
    ]
    const shots = html.match(/<button [^>]*class="wander-shot[^"]*"[^>]*>.*?<\/button>/gs)
    assert.equal(shots?.length, expected.length)
    expected.forEach(([alt, label], index) => {
      const shot = shots[index]
      const phone = index > 0
      assert.ok(shot.includes('type="button"'))
      assert.ok(shot.includes(`aria-label="${label}"`))
      assert.ok(shot.includes(`alt="${alt}"`))
      assert.ok(shot.includes('loading="lazy"'))
      assert.ok(shot.includes('width="2000"'))
      assert.ok(shot.includes(`height="${phone ? 4350 : 1250}"`))
      assert.equal(shot.includes('wander-phone'), phone)
      assert.equal(shot.includes('<svg'), !phone)
    })
  }
})

function assertDownloadGroup(html, label, options, selected) {
  const group = html.match(/<div [^>]*role="group"[^>]*>.*?<\/div>/gs)
    ?.find(element => element.includes(`aria-label="${label}"`))
  assert.ok(group, label)
  const buttons = group.match(/<button [^>]*>.*?<\/button>/gs)
  assert.equal(buttons?.length, options.length)
  options.forEach((option, index) => {
    const button = buttons[index]
    assert.ok(button.includes('type="button"'))
    assert.ok(button.includes(`aria-pressed="${option === selected}"`))
    assert.ok(button.includes(`>${option}</button>`))
    assert.ok(!button.includes('tabindex="-1"'))
  })
}

test('download platform and architecture groups expose one selected button for each requested OS', async t => {
  const vite = await loadSite(t)
  const { default: DownloadPage } = await vite.ssrLoadModule('/src/pages/download/DownloadPage.tsx')
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location')
  t.after(() => {
    if (location) Object.defineProperty(globalThis, 'location', location)
    else delete globalThis.location
  })
  for (const [id, name, arches] of [
    ['win', 'Windows', ['x64', 'ARM64']],
    ['mac', 'macOS', ['ARM64', 'x64']],
    ['linux', 'Linux', ['x86_64', 'ARM64']]
  ]) {
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: `?platform=${id}` } })
    for (const locale of ['zh', 'en']) {
      const html = renderToStaticMarkup(createElement(DownloadPage, { locale }))
      assertDownloadGroup(html, locale === 'en' ? 'Operating system' : '操作系统', ['macOS', 'Windows', 'Linux'], name)
      assertDownloadGroup(html, locale === 'en' ? 'Architecture' : '处理器架构', arches, arches[0])
    }
  }
})

test('choice tabs follow controlled selection and point to their shared panel', async t => {
  const vite = await loadSite(t)
  const { ChoiceTabs } = await vite.ssrLoadModule('/src/pages/home/LandingControls.tsx')
  const options = landingContent.en.taskSuggestions.map(({ label }) => ({ label, icon: () => null }))

  for (const selected of [0, options.length - 1]) {
    const html = renderToStaticMarkup(createElement(ChoiceTabs, {
      id: 'task', label: 'Example tasks', options, selected, onSelect: () => {}
    }))
    assert.match(html, /^<div [^>]*role="tablist"[^>]*>/)
    assert.ok(html.includes('aria-label="Example tasks"'))
    const tabs = html.match(/<button [^>]*>/g)
    assert.equal(tabs?.length, options.length)
    tabs.forEach((tab, index) => {
      assert.ok(tab.includes('role="tab"'))
      assert.ok(tab.includes(`id="task-${index}"`))
      assert.ok(tab.includes('aria-controls="task-panel"'))
      assert.ok(tab.includes(`aria-selected="${index === selected}"`))
    })
  }
})

// SSR omits event handlers. Exercise the events passed to Base UI before rendering.
async function choiceTabs(t) {
  const vite = await loadSite(t)
  const { ChoiceTabs } = await vite.ssrLoadModule('/src/pages/home/LandingControls.tsx')
  const options = landingContent.en.taskSuggestions.map(({ label }) => ({ label, icon: () => null }))
  const group = ChoiceTabs({ id: 'task', label: 'Example tasks', options, selected: 0, onSelect: assert.fail })
  return group.props.children
}

test('choice tabs prevent page scrolling at Home and End boundaries and leave shortcuts alone', async t => {
  const tabs = await choiceTabs(t)
  for (const [key, tab] of [['Home', tabs[0]], ['End', tabs.at(-1)]]) {
    for (const modifier of [null, 'altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      const event = Object.assign(new Event('keydown', { cancelable: true }), { key, repeat: true })
      if (modifier) event[modifier] = true
      tab.props.onKeyDown?.(event)
      assert.equal(event.defaultPrevented, modifier === null, `${modifier ?? ''} ${key}`)
    }
  }
})

test('choice tabs defer mouse focus until click and allow touch scrolling', async t => {
  const [, tab] = await choiceTabs(t)
  const touch = Object.assign(new Event('pointerdown', { cancelable: true }), { pointerType: 'touch', button: 0 })
  tab.props.onPointerDown?.(touch)
  assert.equal(touch.defaultPrevented, false)

  const down = Object.assign(new Event('mousedown', { cancelable: true }), { button: 0 })
  tab.props.onMouseDown?.(down)
  assert.equal(down.defaultPrevented, true, 'pressing alone must not focus and activate the tab')

  const ownerDocument = { activeElement: null }
  const button = {
    ownerDocument,
    focus(options) {
      assert.equal(options.preventScroll, true)
      ownerDocument.activeElement = this
    }
  }
  const click = { currentTarget: button, preventBaseUIHandler() { this.baseUIHandlerPrevented = true } }
  tab.props.onClick?.(click)
  assert.equal(ownerDocument.activeElement, button)
  assert.equal(click.baseUIHandlerPrevented, true, 'focus activation must not be followed by a second click activation')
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
