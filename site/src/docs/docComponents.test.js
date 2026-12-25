import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('document cards use SPA navigation only for internal routes', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { DocCardGroup } = await vite.ssrLoadModule('/src/docs/DocCardGroup.tsx')
  const navigated = []
  const cards = [
    { href: '/start/models', route: '/start/models', title: 'Models' },
    { href: '/start/diagram.html', title: 'Static diagram' },
    { href: '#section', title: 'Section' },
    { href: 'https://example.test', title: 'External', external: true },
  ]
  const group = DocCardGroup({ label: 'Related documentation', cards, onNavigate: route => navigated.push(route) })
  const anchors = group.props.children
  const event = () => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true } })

  const internal = event()
  anchors[0].props.onClick(internal)
  assert.equal(internal.defaultPrevented, true)
  assert.deepEqual(navigated, ['/start/models'])
  for (const anchor of anchors.slice(1)) {
    const click = event()
    anchor.props.onClick(click)
    assert.equal(click.defaultPrevented, false)
  }
  const modified = { ...event(), ctrlKey: true }
  anchors[0].props.onClick(modified)
  assert.equal(modified.defaultPrevented, false)
  assert.deepEqual(navigated, ['/start/models'])
  assert.equal(anchors[3].props.target, '_blank')
})
