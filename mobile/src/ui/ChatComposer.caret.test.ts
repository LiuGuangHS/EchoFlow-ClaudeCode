import { execFileSync } from 'node:child_process'
import { test } from 'bun:test'

// A browser drops an input method's composition (pinyin, kana…) when the page
// moves the caret mid-composition, and react-native-web moves it whenever the
// `selection` prop changes. iOS Safari turned "nihao" into "nnini hni hani hao".
test('on the web the composer leaves the caret to the browser while typing and moves it only on purpose', () => {
  const script = `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const React = require(${JSON.stringify(import.meta.resolve('react'))})
    // Hooks of the composer itself keep their state between renders; nested
    // components rendered by flatten() get throwaway state.
    let slots = [], slot = 0, inComposer = false
    let effects = [], mounted = [], refs = [], ref = 0
    const useState = initial => {
      const value = typeof initial === 'function' ? initial() : initial
      if (!inComposer) return [value, () => {}]
      const index = slot++
      if (!(index in slots)) slots[index] = value
      return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next }]
    }
    mock.module(${JSON.stringify(import.meta.resolve('react'))}, () => ({
      ...React, default: React, useState,
      useEffect: (run, deps) => { if (inComposer) effects.push({ run, deps }) },
      useRef: current => refs[ref++] ??= { current: current ?? { blur() {}, focus() {} } },
    }))
    const Platform = { OS: 'web' }
    mock.module('react-native', () => ({
      Image: 'Image', Keyboard: { dismiss() {}, addListener: () => ({ remove() {} }) }, Linking: { openSettings: async () => {} },
      Platform, Pressable: 'Pressable', ScrollView: 'ScrollView', TextInput: 'TextInput', View: 'View',
    }))
    mock.module('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34 }) }))
    mock.module('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }))
    mock.module(${JSON.stringify(import.meta.resolve('./Text'))}, () => ({ Text: 'Text' }))
    mock.module(${JSON.stringify(import.meta.resolve('./kit'))}, () => ({
      Icon: 'Icon', Input: 'TextInput', Mono: 'Mono', Spinner: 'Spinner', useColors: () => ({}),
      TextButton: 'TextButton', Sheet: 'Sheet', Button: 'Button', Callout: 'Callout', Card: 'Card',
    }))
    mock.module(${JSON.stringify(import.meta.resolve('./theme'))}, () => ({ errorText: String }))
    const pickers = []
    mock.module(${JSON.stringify(import.meta.resolve('./chatMaterials'))}, () => ({
      pickChatMaterial: kind => new Promise((resolve, reject) => pickers.push({ kind, resolve, reject })),
    }))
    mock.module(${JSON.stringify(import.meta.resolve('./compose/BringSheet'))}, () => ({ BringSheet: 'BringSheet' }))
    mock.module(${JSON.stringify(import.meta.resolve('./compose/glyphs'))}, () => ({ Glyph: 'Glyph' }))
    mock.module(${JSON.stringify(import.meta.resolve('./chat/ImagePreview'))}, () => ({ ImagePreview: 'ImagePreview' }))
    let voice
    mock.module(${JSON.stringify(import.meta.resolve('../core/useVoiceDictation'))}, () => ({
      useVoiceDictation: input => {
        voice = input
        return {
          phase: 'idle', live: false, startedAt: 0, limitSeconds: 120, sendRequested: false, issue: null, pendingText: null,
          getLevel: () => 0, start() {}, stop() {}, stopAndSend() {}, cancel() {}, edited() {}, insertPending() {}, dismissPending() {}, dismissIssue() {},
        }
      },
    }))
    const { ChatComposer } = require(${JSON.stringify(import.meta.resolve('./ChatComposer'))})
    const props = {
      client: { host: { id: 'phone-fixture' } }, sessionId: 'fixture-chat',
      draft: '', onDraft: value => { props.draft = value }, references: [], onReferences: () => {}, attachments: [], onAttachments: () => {},
      team: false, onTeam: () => {}, computer: { enabled: false }, lean: false, empty: false, busy: false, disabled: false,
      run: { label: '测试模型', risk: 'normal' }, onOpenRun: () => {}, onSend: () => {}, onError: () => {},
    }
    globalThis.requestAnimationFrame = () => 0
    const flatten = node => {
      if (Array.isArray(node)) return node.flatMap(flatten)
      if (!node || typeof node !== 'object') return []
      if (typeof node.type === 'function') return [node, ...flatten(node.type(node.props))]
      return [node, ...flatten(node.props?.children)]
    }
    const render = () => {
      slot = ref = 0
      effects = []
      inComposer = true
      let tree
      try { tree = ChatComposer(props) } finally { inComposer = false }
      return flatten(tree)
    }
    const input = () => render().find(node => node.type === 'TextInput')
    const type = value => input().props.onChangeText(value)

    // Typing, including every composition update of an input method, never
    // hands the caret to the input.
    assert.equal(input().props.selection, undefined)
    for (const value of ['n', 'ni', 'ni h', 'ni ha', 'ni hao', '你好']) {
      type(value)
      assert.equal(input().props.selection, undefined, 'typing "' + value + '" must not move the caret')
    }

    // The composer moving the caret itself (dictated text) does hand it over,
    // as the same object across renders so the input applies it once.
    voice.onDraft('你好，世界', 3)
    const moved = input().props.selection
    assert.deepEqual(moved, { start: 3, end: 3 })
    assert.equal(input().props.selection, moved)
    assert.equal(props.draft, '你好，世界')

    // The browser reporting the caret, or the next keystroke, takes it back.
    input().props.onSelectionChange({ nativeEvent: { selection: { start: 3, end: 3 } } })
    assert.equal(input().props.selection, undefined)
    voice.onDraft('你好，世界！', 6)
    assert.deepEqual(input().props.selection, { start: 6, end: 6 })
    type('你好，世界！h')
    assert.equal(input().props.selection, undefined)

    // Picking a / candidate moves the caret behind the inserted command.
    type('请执行 /')
    const card = render().find(node => node.type?.name === 'CandidateCard')
    assert.ok(card, 'typing / opens the candidate card')
    card.props.onChoose({ name: 'review', description: '审查改动' })
    assert.equal(props.draft, '请执行 /review ')
    const picked = input().props.selection
    assert.deepEqual(picked, { start: 12, end: 12 })
    assert.equal(input().props.selection, picked)
    type('请执行 /review n')
    assert.equal(input().props.selection, undefined)

    // Applying the + sheet puts the caret at the end of its draft.
    render().find(node => node.type === 'BringSheet').props.onApply({ draft: '整理一下', references: [] })
    assert.equal(props.draft, '整理一下')
    assert.deepEqual(input().props.selection, { start: 4, end: 4 })

    // The native app keeps its controlled caret, tracked through typing.
    Platform.OS = 'ios'
    type('你好，世界！ha')
    assert.deepEqual(input().props.selection, { start: 8, end: 8 })

    function commit() {
      const tree = render()
      mounted = effects.map(({ run, deps }, index) => {
        const before = mounted[index]
        if (deps && before && deps.every((v, i) => Object.is(v, before.deps?.[i]))) return before
        before?.cleanup?.()
        return { deps, cleanup: run() }
      })
      return tree
    }
    const waiting = []
    props.client.get = (path, {signal}) => new Promise(resolve => waiting.push({path, signal, resolve}))
    type('/')
    const catalog = () => commit().find(node => node.type?.name === 'CandidateCard').props
    catalog()
    await Bun.sleep(0)
    assert.equal(waiting.length, 2)
    props.runtimeCommands = [{ name: 'review', description: 'Native', argumentHint: 'file' }]
    const native = catalog()
    assert.deepEqual(native.candidates, props.runtimeCommands)
    assert.equal(native.loading, false)
    assert.ok(waiting.every(request => request.signal.aborted))
    props.runtimeCommands = []
    assert.deepEqual(catalog().candidates, [])
    for (const request of waiting) request.resolve(request.path.includes('mentions')
      ? { skills: [], plugins: [] } : { commands: [{ name: 'late', description: '' }] })
    await Bun.sleep(0)
    assert.deepEqual(catalog().candidates, [])
    const bring = render().find(node => node.type === 'BringSheet').props
    assert.deepEqual(bring.candidates, [])
    assert.equal(bring.lean, true)
    native.onChoose(native.candidates[0])
    assert.equal(props.draft, '/', 'a vanished command must not be inserted by an old tap')
    props.runtimeCommands = [{ name: 'check', description: 'Check' }]
    const current = catalog()
    current.onChoose(current.candidates[0])
    assert.equal(props.draft, '/check ')
    assert.equal(waiting.length, 2)
    type('')
    assert.equal(input().props.style.height, 44)
    type('draft')
    assert.equal(input().props.style.height, undefined)
    Platform.OS = 'web'
    props.runtimeCommands = undefined
    const action = title => flatten(commit().find(node => node.type === 'BringSheet').props.actions)
      .find(node => node.props.title === title).props.onPress
    const draftTool = () => commit().find(node => node.type?.name === 'DraftTools')?.props
    action('优化草稿')()
    const old = draftTool()
    old.onClose()
    commit()
    old.onApply('late')
    assert.equal(props.draft, 'draft')
    action('优化草稿')()
    const changing = draftTool()
    type('edited')
    commit()
    changing.onApply('changed')
    assert.equal(props.draft, 'edited')
    action('优化草稿')()
    const currentDraft = draftTool()
    currentDraft.onApply('new')
    assert.equal(props.draft, 'new')
    const restore = action('还原原稿')
    restore()
    assert.equal(props.draft, 'edited')
    type('later')
    commit()
    restore()
    assert.equal(props.draft, 'later')
    props.onReferences = refs => { props.references = refs }
    action('引用会话')()
    const previous = draftTool()
    props.client = { host: { id: 'second' } }
    commit()
    previous.onSelect({ kind: 'session', hostId: 'phone-fixture', id: 'other' })
    assert.deepEqual(props.references, [])
    action('引用会话')()
    const other = { kind: 'session', hostId: 'second', id: 'other', displayName: 'Other' }
    draftTool().onSelect(other)
    assert.deepEqual(props.references, [other])
    props.sessionId = undefined
    props.runtime = { providerId: 'selected', modelId: 'small' }
    action('优化草稿')()
    const selectedDraft = draftTool()
    assert.equal(selectedDraft.tool.target.modelId, 'small')
    props.runtime = { providerId: 'selected', modelId: 'large' }
    commit()
    selectedDraft.onApply('old model result')
    assert.equal(props.draft, 'later')
    const searches = []
    async function tickOnce() { await Bun.sleep(0) }
    props.client.get = async (path, {signal}) => {
      if (path === '/api/sessions?limit=100')
        return new Promise((resolve, reject) => searches.push({ signal, resolve, reject }))
      if (path.includes('mentions')) return { skills: [{
        id: 'skill', kind: 'skill', name: 'review', displayName: '检查', description: 'review code', modelText: 'skill',
      }], plugins: [] }
      return { commands: [] }
    }
    props.sessionId = 'current'
    props.references = []
    type('参考 @')
    catalog()
    await tickOnce()
    assert.equal(searches.length, 1, 'an @ trigger reads recent sessions on this computer')
    assert.deepEqual(catalog().candidates.map(c => c.name), ['review'])
    assert.equal(catalog().loading, false)
    type('参考 @项目')
    catalog()
    searches[0].resolve({ sessions: [
      { id: 'current', title: '同项目' }, { id: 'open', title: '项目记录', workDir: '/a' }, { id: 'open' },
    ] })
    await tickOnce()
    const pickedSession = catalog()
    assert.equal(searches.length, 1)
    assert.deepEqual(pickedSession.candidates.map(c => c.reference.id), ['open'])
    assert.equal(pickedSession.candidates[0].reference.hostId, 'second')
    assert.equal(pickedSession.candidates[0].description, '/a')
    type('参考 @新内容')
    pickedSession.onChoose(pickedSession.candidates[0])
    assert.equal(props.draft, '参考 @新内容')
    commit()
    pickedSession.onChoose(pickedSession.candidates[0])
    assert.deepEqual(props.references, [])
    type('参考 @项目')
    const nextChoice = catalog()
    nextChoice.onChoose(nextChoice.candidates[0])
    assert.equal(props.draft, '参考 ')
    assert.deepEqual(props.references.map(ref => ref.id), ['open'])
    commit()
    type('/')
    assert.ok(!catalog().candidates.some(item => item.reference?.kind === 'session'))
    type('@')
    catalog()
    await tickOnce()
    searches[1].reject(new Error('legacy host'))
    await tickOnce()
    assert.deepEqual(catalog().candidates.map(c => c.name), ['review'])
    type('/')
    catalog()
    type('@')
    catalog()
    await tickOnce()
    props.runtimeCommands = []
    assert.deepEqual(catalog().candidates, [])
    assert.ok(searches[2].signal.aborted)
    searches[2].resolve({ sessions: [{ id: 'late' }] })
    await tickOnce()
    assert.deepEqual(catalog().candidates, [])
    props.runtimeCommands = undefined
    type('later')
    commit()
    const errors = []
    props.onError = error => errors.push(error)
    props.onAttachments = files => { props.attachments = files }
    const materials = () => commit().find(node => node.type === 'BringSheet').props
    const opening = materials()
    opening.onPick('file')
    opening.onPick('photos')
    assert.equal(pickers.length, 1, 'a second tap must not launch another native picker')
    props.attachments = [{ id: 'recent', name: 'first', type: 'file', bytes: 1 }]
    commit()
    pickers[0].resolve([{ id: 'added', name: 'second', type: 'file', bytes: 1 }])
    await Bun.sleep(0)
    assert.deepEqual(props.attachments.map(item => item.id), ['recent', 'added'])
    materials().onPick('file')
    props.client = { host: { id: 'third' } }
    commit()
    materials().onPick('file')
    assert.equal(pickers.length, 3)
    pickers[1].reject(new Error('old picker error'))
    await Bun.sleep(0)
    assert.equal(materials().picking, 'file')
    assert.deepEqual(errors, [])
    for (const effect of mounted) effect.cleanup?.()
    pickers[2].resolve([{ id: 'leaked' }])
    await Bun.sleep(0)
    assert.deepEqual(props.attachments.map(item => item.id), ['recent', 'added'])
  `
  try {
    execFileSync(process.execPath, ['--no-env-file', '-e', script], {
      cwd: new URL('../../', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    throw new Error(String((error as { stderr?: Buffer }).stderr || error))
  }
})
