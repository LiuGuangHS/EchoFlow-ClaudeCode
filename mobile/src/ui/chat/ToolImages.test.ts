import { test } from 'bun:test'
import { phoneScreen } from '../test/phoneScreen'

test('child transcripts bind absolute images to a verified workspace once per focus and never resolve a different member cwd against the leader', () => {
  phoneScreen(`
    const { useRunImages } = require('./src/ui/chat/useSessionImages')
    const requests = []
    const client = id => ({ host: { id }, get: (path, { signal }) =>
      new Promise(resolve => requests.push({ id, path, signal, resolve })) })
    const screenA = screen(props => useRunImages(props.client, 'lead', props.member))
    const props = { client: client('A') }
    assert.equal(screenA.render(props), null)
    assert.equal(requests[0].path, '/api/sessions/lead/summary')
    requests[0].resolve({ id: 'lead', workDir: '/repo' })
    await tick()
    const images = screenA.render(props)
    assert.equal(images.workDir, '/repo')
    for (let i = 0; i < 5; i++) screenA.render(props)
    assert.equal(requests.length, 1, 'transcript refresh does not poll the workspace')
    const load = images.load({ mimeType: 'image/png', workspacePath: 'a.png' }, 'thumb')
    assert.equal(requests[1].path, '/api/sessions/lead/workspace/file?path=a.png')
    requests[1].resolve({ state: 'ok', previewType: 'image', dataUrl: 'data:image/png;base64,YQ==' })
    await load
    props.member = { sessionId: 'child', cwd: '/other' }
    assert.equal(screenA.render(props), null)
    assert.equal(requests[2].path, '/api/sessions/child/summary')
    requests[2].resolve({ id: 'child', workDir: '/repo' })
    await tick()
    assert.equal(screenA.render(props), null)
    props.member = { sessionId: 'another', cwd: '/other' }
    screenA.render(props)
    props.client = client('B')
    assert.equal(screenA.render(props), null)
    assert.ok(requests[3].signal.aborted)
    requests[3].resolve({ id: 'another', workDir: '/other' })
    await tick()
    assert.equal(screenA.render(props), null)
    requests[4].resolve({ id: 'lead', workDir: '/other' })
    await tick()
    assert.equal(screenA.render(props).workDir, '/other')
    screenA.dispose()
  `)
})

test('tool gallery requests only the selected original and drops the selection when the host changes', () => {
  phoneScreen(`
    let loader
    const original = require('react')
    mock.module('react', () => ({ ...original, useContext: () => loader }))
    mock.module('react-native', () => ({
      Image: 'Image', Keyboard: { dismiss() {} }, Pressable: 'Pressable', View: 'View',
    }))
    stub('./src/ui/chat/ImagePreview', 'ImagePreview')
    const { ToolImageStrip } = require('./src/ui/chat/ToolImages')
    const seen = []
    loader = {
      peek: (image, size) => size === 'thumb' ? 'thumb:' + image.url : undefined,
      async load(image, size) { seen.push([image.url, size]); return 'original:' + image.url },
    }
    const props = { images: Array.from({ length: 30 }, (_, i) => ({ name: 'img' + i, image: { url: String(i) } })) }
    const strip = screen(ToolImageStrip)
    const first = strip.render(props)
    first.props.children[0][2].props.onOpen()
    const modal = strip.render(props).props.children.at(-1)
    const preview = screen(modal.type)
    preview.render(modal.props)
    await tick()
    assert.deepEqual(seen, [['2', 'full']])
    const shown = () => preview.render(modal.props).props
    assert.equal(shown().images[2].uri, 'original:2')
    shown().onIndexChange(28)
    shown()
    await tick()
    assert.deepEqual(seen, [['2', 'full'], ['28', 'full']])
    assert.equal(shown().images[28].uri, 'original:28')
    loader = { ...loader }
    assert.ok(!strip.render(props).props.children.at(-1))
    preview.dispose()
    strip.dispose()
  `)
})

test('rendered assistant links route through the paired host and only workspace raster images reach the gallery', () => {
  phoneScreen(`
    const selected = [], external = []
    const files = { workDir: '/home/me/repo', openFile: path => selected.push(path) }
    const original = require('react')
    mock.module('react', () => ({ ...original, useContext: () => files }))
    mock.module('react-native', () => ({
      Platform: { OS: 'ios' }, Image: 'Image', ScrollView: 'ScrollView', Pressable: 'Pressable', View: 'View',
      Keyboard: {}, Linking: { async openURL(url) { external.push(url) } },
    }))
    stub('./src/ui/chat/ImagePreview', 'ImagePreview')
    stub('./src/ui/chat/ToolImages', 'ToolImageStrip')
    stub('./src/ui/compose/glyphs', 'Glyph')
    const { Markdown } = require('./src/ui/Message')
    function nodes(node) {
      if (!node?.props) return []
      if (typeof node.type === 'function') return nodes(screen(node.type).render(node.props))
      return [node, ...[node.props.children].flat(Infinity).flatMap(nodes)]
    }
    const text = '[源码](src/a.ts#L5) ![示意图](~/repo/test.png) ![重复](test.png) ![外链](https://example.org/img.jpg) [无效](../outside)'
    const all = nodes(screen(Markdown).render({ text }))
    const links = all.filter(row => row.props.accessibilityRole === 'link')
    const gallery = all.find(row => row.type === 'ToolImageStrip')
    assert.deepEqual(gallery.props.images, [{ name: '示意图', image: { mimeType: 'image/png', workspacePath: 'test.png' } }])
    assert.deepEqual(external, [])
    assert.equal(links.length, 4)
    await links[0].props.onPress()
    await links[3].props.onPress()
    assert.deepEqual(selected, ['src/a.ts'])
    assert.deepEqual(external, ['https://example.org/img.jpg'])
  `)
})
