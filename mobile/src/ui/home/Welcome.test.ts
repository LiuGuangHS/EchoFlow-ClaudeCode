import { test } from 'bun:test'
import { phoneScreen } from '../test/phoneScreen'

test('a bundled phone offers real local use alongside computer pairing', () => {
  phoneScreen(`
    stub('./src/ui/Logo', 'Logo')
    stub('./src/ui/home/HomeSearch', 'HomeSearch')
    stub('./src/ui/home/ComputerCard', 'ComputerCard')
    stub('./src/ui/home/LightRows', 'RecentRow', 'SectionTitle', 'ProjectHeader', 'ProjectSessionRow',
      'FilterPills', 'FloatButton', 'FloatingComposer', 'MoreSessions', 'OfflineRow')
    stub('./src/ui/chat/ChatDetails', 'GitSheet')
    stub('react-native-svg', 'default', 'Path', 'Rect')
    const registry = { hosts: [] }
    const app = { ready: true, registry }
    mock.module('./src/state/AppContext', () => ({ useApp: () => app, useConnection: () => ({}) }))
    mock.module('./src/state/DashboardContext', () => ({ useDashboard: () => ({}) }))
    mock.module('./src/state/h5', () => ({ isH5: false, reconnectH5() {} }))
    mock.module('./src/ui/home/useBackgroundCounts', () => ({ useBackgroundCounts: () => ({}) }))
    mock.module('./src/ui/home/useHostCardInfo', () => ({ useHostCardInfo: () => ({}) }))
    mock.module('./src/ui/home/useHomeGit', () => ({ useHomeGit: () => ({}) }))
    mock.module('./src/ui/kit', () => ({
      useColors: () => ({}), ScreenView: 'ScreenView', EmptyState: 'EmptyState', Loading: 'Loading',
      Button: 'Button', Group: 'Group', ListRow: 'ListRow', InlineError: 'InlineError', Icon: 'Icon',
    }))
    const Platform = { OS: 'android' }
    mock.module('react-native', () => ({ Platform, View: 'View', ScrollView: 'ScrollView', Pressable: 'Pressable', RefreshControl: 'RefreshControl' }))
    mock.module('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }))
    const home = screen(require('./src/app/index').default)
    const { Welcome } = require('./src/ui/home/Welcome')
    const page = screen(Welcome)
    const render = () => page.render(find(home.render(), Welcome).props)
    const button = tree => find(tree, 'Button', '在本机使用')
    assert.equal(button(render()), undefined)
    let starts = 0
    app.startPhone = () => starts++
    const view = render()
    assert.ok(find(view, 'Button', '扫码连接'))
    assert.ok(find(view, 'Button', '手动输入地址'))
    assert.equal(find(view, 'Button', '运行本机测试'), undefined)
    button(view).props.onPress()
    assert.equal(starts, 1)
    app.phoneBusy = true
    assert.equal(button(render()).props.busy, true)
    app.error = 'unknown future storage'
    assert.equal(button(render()), undefined)
    page.dispose()
    home.dispose()
  `)
})
