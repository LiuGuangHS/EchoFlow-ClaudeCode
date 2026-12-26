import { execFileSync } from 'node:child_process'

/** Isolate native mocks from the Bun test process. Each screen owns its hooks and cleanup. */
export function phoneScreen(scenario: string) {
  const script = `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const React = require('react')
    let active
    function unchanged(prev, deps) {
      return prev && deps && deps.length === prev.length && deps.every((dep, i) => Object.is(dep, prev[i]))
    }
    function screen(component) {
      const frame = { values: [], mounted: [] }
      return {
        render(props = {}) {
          active = frame
          frame.index = 0
          frame.effects = []
          const tree = component(props)
          frame.mounted = frame.effects.map(({ run, deps }, i) => {
            const old = frame.mounted[i]
            if (unchanged(old?.deps, deps)) return old
            old?.dispose?.()
            return { deps, dispose: run() }
          })
          return tree
        },
        dispose() { for (const item of frame.mounted) item.dispose?.() },
      }
    }
    function state(initial) {
      const { values } = active
      const i = active.index++
      if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
      return [values[i], next => values[i] = typeof next === 'function' ? next(values[i]) : next]
    }
    const effect = (run, deps) => active.effects.push({ run, deps })
    function memo(fn, deps) {
      const { values } = active
      const i = active.index++
      if (!unchanged(values[i]?.deps, deps)) values[i] = { deps, value: fn() }
      return values[i].value
    }
    mock.module('react', () => ({
      ...React, default: React, useState: state, useEffect: effect, useLayoutEffect: effect,
      useRef: initial => state({ current: initial })[0], useMemo: memo, useCallback: (fn, deps) => memo(() => fn, deps),
    }))
    const listeners = new Map()
    const AppState = {
      currentState: 'active',
      addEventListener(key, listener) {
        listeners.set(key, listener)
        return { remove() { listeners.delete(key) } }
      },
    }
    const alerts = []
    mock.module('react-native', () => ({
      AppState, Alert: { alert: (...args) => alerts.push(args) }, Platform: { OS: 'ios' }, Pressable: 'Pressable',
      View: 'View', Image: 'Image', ScrollView: 'ScrollView', TextInput: 'TextInput',
    }))
    const route = {}, navigation = []
    mock.module('expo-router', () => ({
      router: { replace: input => navigation.push(input) }, useLocalSearchParams: () => route,
      useFocusEffect: fn => effect(fn, [fn]),
    }))
    mock.module('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }))
    const stub = (path, ...names) => mock.module(path, () => Object.fromEntries(names.map(name => [name, name])))
    stub('./src/ui/Text', 'Text')
    stub('./src/ui/DetentSheet', 'DetentSheet')
    mock.module('./src/ui/theme', () => ({ errorText: e => e.message }))
    mock.module('./src/ui/kit', () => ({
      useColors: () => ({}), FieldRow: 'FieldRow', Group: 'Group', Sheet: 'Sheet', Button: 'Button', TextButton: 'TextButton', Spinner: 'Spinner',
      InlineError: 'InlineError', Callout: 'Callout', Footnote: 'Footnote', Card: 'Card', Icon: 'Icon',
      Segmented: 'Segmented', Mono: 'Mono', goBack() {},
      CodeBlock: 'CodeBlock', InlineCode: 'InlineCode',
    }))
    function find(node, type, title) {
      if (!node || typeof node !== 'object') return
      if (node.type === type && (!title || node.props?.title === title)) return node
      for (const child of [node.props?.children].flat(Infinity)) {
        const result = find(child, type, title)
        if (result) return result
      }
    }
    const tick = () => Bun.sleep(0)
    ${scenario}
  `
  try {
    execFileSync(process.execPath, ['--no-env-file', '-e', script], {
      cwd: new URL('../../../', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    throw new Error(String((error as { stderr?: Buffer }).stderr || error))
  }
}
