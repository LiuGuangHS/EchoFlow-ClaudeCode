import { execFileSync } from 'node:child_process'
import { test } from 'bun:test'

function withKit(check: string) {
  // Keep the real kit, Text and palette. Isolate native modules and hooks from other tests.
  const script = `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const jsx = (type, props) => ({ type, props })
    const runtime = { jsx, jsxs: jsx, jsxDEV: jsx, Fragment: 'Fragment' }
    mock.module('react/jsx-runtime', () => runtime)
    mock.module('react/jsx-dev-runtime', () => runtime)
    mock.module('react', () => ({
      default: {}, useMemo: fn => fn(), forwardRef: render => render, useState: initial => [initial, () => {}],
      useEffect() {}, useRef: current => ({ current }), useCallback: fn => fn,
    }))
    const stub = (name, ...keys) => mock.module(name, () => Object.fromEntries(keys.map(key => [key, key])))
    stub('react-native', 'View', 'Pressable', 'Text', 'Alert', 'AccessibilityInfo', 'ActivityIndicator',
      'Animated', 'Easing', 'FlatList', 'Modal', 'Platform', 'ScrollView', 'TextInput', 'useWindowDimensions')
    stub('react-native-safe-area-context', 'SafeAreaView', 'useSafeAreaInsets')
    stub('expo-router', 'router')
    stub('react-native-svg', 'default', 'Circle', 'Path', 'Rect')
    stub('./KeyboardViewport', 'KeyboardViewport')
    stub('./icons', 'Icon')
    stub('./webChrome', 'simulatedPhoneChrome')
    stub('./compose/glyphs', 'Glyph')
    stub('./compose/EffortSlider', 'EffortSlider')
    stub('./ComputerUseControl', 'ComputerUseRow', 'ComputerUseConsent')
    mock.module('./theme', () => ({ useTheme: () => ({ colors: { card: 'surface', ink3: 'muted', hair: 'edge' } }) }))
    mock.module('./RuntimePicker', () => ({ RuntimeSheet: 'RuntimeSheet', useRuntimeChoice: () => ({}) }))
    mock.module('./DetentSheet', () => ({ DetentSheet: 'Sheet' }))
    mock.module('./compose/useTeamsSetting', () => ({ useTeamsSetting: () => 'on' }))

    const { Group, Switch } = require('./kit')
    const { Text } = require('./Text')
    function nodes(node) {
      if (Array.isArray(node)) return node.flatMap(nodes)
      if (!node?.props) return []
      if ([Group, Text].includes(node.type) || ['Section', 'ModeRow'].includes(node.type?.name)) {
        return nodes(node.type(node.props))
      }
      return [node, ...nodes(node.props.children)]
    }
    ${check}
  `
  execFileSync(process.execPath, ['--no-install', '--no-env-file', '-e', script], {
    cwd: new URL('./', import.meta.url),
  })
}

test('run and team groups preserve accessibility, scaling, and row interactions', () => {
  withKit(`
    const { RunSheet } = require('./compose/RunSheet')
    const { RunToggles } = require('./compose/RunToggles')
    const changed = []
    const sheet = nodes(RunSheet({ visible: true, lean: true, onMode: mode => changed.push(mode) }))
    const permissions = sheet.find(n => n.props.accessibilityRole === 'radiogroup')
    assert.equal(permissions.type, 'View')
    assert.equal(permissions.props.accessibilityLabel, '权限')
    assert.deepEqual(permissions.props.style[0], { backgroundColor: 'surface', borderRadius: 16, overflow: 'hidden' })
    const radios = nodes(permissions).filter(n => n.props.accessibilityRole === 'radio')
    assert.equal(radios.filter(n => n.props.accessibilityState.checked).length, 1)
    const radio = label => radios.find(n => n.props.accessibilityLabel.startsWith(label))
    assert.equal(radio('询问').props.accessibilityState.checked, true)
    assert.equal(radio('计划').props.disabled, true)
    radio('自动接受编辑').props.onPress()
    assert.deepEqual(changed, ['acceptEdits'])
    const text = (list, label) => list.find(n => n.type === 'Text' && n.props.children === label).props
    const title = text(sheet, '权限')
    assert.equal(title.accessibilityRole, 'header')
    assert.equal(title.style.fontWeight, '600')
    assert.equal(text(sheet, '询问').style.fontWeight, '500')
    const toggles = nodes(RunToggles({ visible: true, computer: {}, lean: true }))
    assert.equal(toggles.find(n => n.type === Switch).props.disabled, true)
    const hint = text(toggles, '轻量档位不支持团队')
    assert.deepEqual(hint.style, { fontSize: 13, lineHeight: 18, color: 'muted' })
    assert.equal(hint.allowFontScaling, undefined)
    assert.equal(hint.maxFontSizeMultiplier, undefined)
    const { MemberCard } = require('./activity/TeamMembers')
    const row = { name: '校对', model: 'Model', state: '等待中', tasks: [] }
    let opened = false
    const member = nodes(MemberCard({ row, onOpen: () => { opened = true } }))
    const button = member.find(n => n.props.accessibilityRole === 'button')
    assert.equal(button.props.accessibilityLabel, '校对，等待中，查看执行记录')
    button.props.onPress()
    assert.equal(opened, true)
    assert.equal(Object.assign({}, ...member[0].props.style).boxShadow, '0 0 0 1px edge')
    assert.equal(text(member, '校对').style.fontWeight, '600')
    assert.deepEqual(text(member, 'Model').style, { fontSize: 12, lineHeight: 16, color: 'muted' })
    const leader = nodes(MemberCard({ row }))
    assert.ok(leader.some(n => n.props.accessible && n.props.accessibilityLabel === '校对，等待中'))
    assert.ok(!leader.some(n => n.props.accessibilityRole === 'button'))

    const custom = Group({ style: { borderRadius: 14, marginTop: 8 }, children: 'row' })
    assert.equal(custom.props.children, 'row')
    assert.deepEqual(Object.assign({}, ...custom.props.style), {
      backgroundColor: 'surface', borderRadius: 14, overflow: 'hidden', marginTop: 8,
    })
  `)
})

test('search variants retain focus, accessible names, clearing and touch targets', () => {
  withKit(`
    const { SearchField } = require('./kit')
    const ref = { current: null }
    const calls = []
    for (const [variant, height, target] of [
      ['default', 40, 18], ['outlined', 44, 44], ['floating', 52, 36],
    ]) {
      const render = value => SearchField({
        variant, value, inputRef: ref, focused: true, placeholder: '查找', accessibilityLabel: '搜索材料',
        onFocus: () => calls.push('focus'), onBlur: () => calls.push('blur'),
        onChangeText: next => calls.push(next),
      })
      const root = render('文件')
      assert.equal(Object.assign({}, ...root.props.style).height, height)
      const input = nodes(root).find(n => n.type === 'TextInput').props
      assert.equal(input.ref, ref)
      assert.equal(input.accessibilityLabel, '搜索材料')
      assert.equal(input.returnKeyType, 'search')
      input.onFocus()
      input.onChangeText('任务')
      const clear = nodes(root).find(n => n.props.accessibilityLabel === '清除搜索')
      assert.equal(clear.props.style.width, target)
      clear.props.onPress()
      input.onBlur()
      assert.deepEqual(calls.splice(0), ['focus', '任务', '', 'blur'])
      assert.ok(!nodes(render('')).some(n => n.props.accessibilityLabel === '清除搜索'))
    }
  `)
})

test('kit controls keep editable state, layout, and button callbacks', () => {
  withKit(`
    const { Button, FieldRow, Input, TextButton, IconButton } = require('./kit')
    let value = ''
    const field = Input({ editable: false, keyboardType: 'number-pad', style: { width: 72 },
      onChangeText: text => { value = text } })
    assert.equal(field.props.editable, false)
    assert.equal(field.props.keyboardType, 'number-pad')
    assert.equal(Object.assign({}, ...field.props.style).width, 72)
    field.props.onChangeText('15')
    assert.equal(value, '15')
    const editor = Input({ variant: 'card', multiline: true })
    assert.equal(Object.assign({}, ...editor.props.style).lineHeight, 23)
    for (const compact of [true, false]) {
      const row = FieldRow({ compact, label: '名称', accessibilityLabel: '名称（可选）' })
      const input = nodes(row).find(n => n.type === 'TextInput')
      assert.equal(input.props.accessibilityLabel, '名称（可选）')
      assert.equal(Object.assign({}, ...input.props.style).fontSize, compact ? 15 : 16)
    }
    for (const [size, height] of [['sm', 34], ['md', 44], ['lg', 50], ['xl', 52]]) {
      const primary = Button({ title: '提交', size, disabled: true })
      assert.equal(primary.props.accessibilityLabel, '提交')
      assert.equal(primary.props.accessibilityState.disabled, true)
      assert.equal(Object.assign({}, ...primary.props.style({ pressed: false })).height, height)
    }
    const cancel = TextButton({ title: '取消', accessibilityLabel: '取消搜索', onPress: () => { value = '' } })
    assert.equal(cancel.props.accessibilityLabel, '取消搜索')
    cancel.props.onPress()
    assert.equal(value, '')
    const close = IconButton({ label: '关闭', icon: 'x', size: 32, hitSlop: 8 })
    assert.equal(close.props.hitSlop, 8)
    assert.equal(Object.assign({}, ...close.props.style({ pressed: false })).width, 32)
  `)
})
