import { test } from 'bun:test'
import { phoneScreen } from '../test/phoneScreen'

test('paired ACP configuration shows actual names, only negotiates offered options, and expires old confirmations', () => {
  phoneScreen(`
    stub('./src/ui/compose/glyphs', 'Glyph')
    stub('./src/ui/compose/EffortSlider', 'EffortSlider')
    stub('./src/ui/RuntimePicker', 'RuntimeSheet', 'useRuntimeChoice')
    const { AntigravitySheet } = require('./src/ui/compose/RunSheet')
    const sent = []
    const page = screen(AntigravitySheet)
    const props = { visible: true, mode: 'default', view: { state: 'active', canConfigure: false,
      configuration: { revision: 'stamp', permissionMode: 'default', permissionModes: ['default', 'bypassPermissions'],
        model: { current: 'g', options: [{ value: 'g', name: 'Gemini' }, { value: 'new', name: 'Future' }] },
        effort: { current: 'a', options: [{ value: 'a', name: 'Adaptive' }] },
      },
    }, onChange: item => sent.push(item), onClose() {} }
    function rows(node) {
      if (!node || !node.props) return []
      return [node, ...[node.props.children].flat(Infinity).flatMap(rows)]
    }
    const list = () => rows(page.render(props))
    const button = title => list().find(row => row.type.name === 'ModeRow' && row.props.title === title)
    assert.deepEqual(list().filter(node => node.type === 'Footnote').map(row => row.props.children),
      ['Gemini', 'Adaptive', '请在电脑上更改'])
    assert.equal(button('Future'), undefined)
    assert.equal(button('全权限'), undefined)
    assert.ok(button('询问').props.disabled)
    props.view = { ...props.view, canConfigure: true }
    button('Future').props.onPress()
    assert.deepEqual(sent.pop(), { type: 'set_antigravity_config', revision: 'stamp', key: 'model', value: 'new' })
    assert.equal(button('计划'), undefined)
    button('全权限').props.onPress()
    const previous = alerts.pop()[2][1].onPress
    assert.equal(sent.length, 0)
    props.visible = false
    list()
    props.visible = true
    list()
    previous()
    assert.equal(sent.length, 0)
    button('全权限').props.onPress()
    const accept = alerts.pop()[2][1].onPress
    accept()
    accept()
    assert.deepEqual(sent, [{ type: 'set_permission_mode', mode: 'bypassPermissions' }])
    page.dispose()
  `)
})
