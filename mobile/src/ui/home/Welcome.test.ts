import { test } from 'bun:test'
import { phoneScreen } from '../test/phoneScreen'

test('only unpaired Android with a bundled runtime offers the temporary experiment', () => {
  phoneScreen(`
    stub('./src/ui/Logo', 'Logo')
    stub('./src/ui/home/LocalRuntimeTest', 'LocalRuntimeTest')
    stub('./src/ui/home/HomeSearch', 'HomeSearch')
    stub('./src/ui/home/ComputerCard', 'ComputerCard')
    stub('./src/ui/home/LightRows', 'RecentRow', 'SectionTitle', 'ProjectHeader', 'ProjectSessionRow',
      'FilterPills', 'FloatButton', 'FloatingComposer', 'MoreSessions', 'OfflineRow')
    stub('./src/ui/chat/ChatDetails', 'GitSheet')
    stub('react-native-svg', 'default', 'Path', 'Rect')
    const registry = { hosts: [] }
    mock.module('./src/state/AppContext', () => ({ useApp: () => ({ ready: true, registry }), useConnection: () => ({}) }))
    mock.module('./src/state/DashboardContext', () => ({ useDashboard: () => ({}) }))
    mock.module('./src/state/h5', () => ({ isH5: false, reconnectH5() {} }))
    mock.module('./src/ui/home/useBackgroundCounts', () => ({ useBackgroundCounts: () => ({}) }))
    mock.module('./src/ui/home/useHostCardInfo', () => ({ useHostCardInfo: () => ({}) }))
    mock.module('./src/ui/home/useHomeGit', () => ({ useHomeGit: () => ({}) }))
    mock.module('./src/ui/kit', () => ({
      useColors: () => ({}), ScreenView: 'ScreenView', EmptyState: 'EmptyState', Loading: 'Loading',
      Button: 'Button', InlineError: 'InlineError', Icon: 'Icon',
    }))
    const Platform = { OS: 'android' }
    mock.module('react-native', () => ({ Platform, View: 'View', ScrollView: 'ScrollView', Pressable: 'Pressable', RefreshControl: 'RefreshControl' }))
    mock.module('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }))
    const runtime = { available: false }
    mock.module('expo', () => ({ requireOptionalNativeModule: () => runtime }))
    const home = screen(require('./src/app/index').default)
    const { Welcome } = require('./src/ui/home/Welcome')
    const page = screen(Welcome)
    const render = () => page.render(find(home.render(), Welcome).props)
    const button = tree => find(tree, 'Button', '运行本机测试')
    assert.equal(button(render()), undefined)
    runtime.available = true
    for (const platform of ['ios', 'web']) {
      Platform.OS = platform
      assert.equal(button(render()), undefined)
    }
    Platform.OS = 'android'
    registry.hosts = [{ id: 'paired' }]
    assert.equal(button(render()), undefined)
    registry.hosts = []
    button(render()).props.onPress()
    const view = find(render(), 'LocalRuntimeTest')
    assert.equal(view.props.runtime, runtime)
    view.props.onEnd()
    assert.ok(button(render()))
    page.dispose()
    home.dispose()
  `)
})
