import type { App, BrowserWindow, MenuItemConstructorOptions } from 'electron'
import { resolveSupportedLocale, type Locale } from '../../src/i18n/locale'
import { readLocalePreference } from './localePreference'
import { PRODUCT_NAME } from '../../src/lib/productIdentity.generated'
import { ELECTRON_EVENT_CHANNELS } from '../ipc/channels'
import { hideWindowSafely, toggleWindowFullScreen } from './windows'

export type NativeMenuDestination = 'about' | 'settings' | 'mobile-connection'

export function createNativeMenuNavigation(show: () => void, notify: () => void) {
  let pending: NativeMenuDestination | null = null
  return {
    navigate(destination: NativeMenuDestination) {
      pending = destination
      show()
      notify()
    },
    take() {
      const destination = pending
      pending = null
      return destination
    },
  }
}

const labels = {
  en: {
    about: 'About {app}', settings: 'Settings...', services: 'Services', hide: 'Hide {app}',
    hideOthers: 'Hide Others', unhide: 'Show All', quit: 'Quit {app}',
    file: 'File', edit: 'Edit', view: 'View', window: 'Window', fullScreen: 'Toggle Full Screen',
    minimize: 'Minimize', zoom: 'Zoom', closeTab: 'Close Tab', close: 'Close Window',
    undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select All', copyImage: 'Copy Image',
  },
  zh: {
    about: '关于 {app}', settings: '设置…', services: '服务', hide: '隐藏 {app}',
    hideOthers: '隐藏其他应用', unhide: '全部显示', quit: '退出 {app}',
    file: '文件', edit: '编辑', view: '显示', window: '窗口', fullScreen: '切换全屏',
    minimize: '最小化', zoom: '缩放', closeTab: '关闭标签页', close: '关闭窗口',
    undo: '撤销', redo: '重做', cut: '剪切', copy: '复制', paste: '粘贴', selectAll: '全选', copyImage: '复制图片',
  },
  'zh-TW': {
    about: '關於 {app}', settings: '設定…', services: '服務', hide: '隱藏 {app}',
    hideOthers: '隱藏其他應用程式', unhide: '全部顯示', quit: '結束 {app}',
    file: '檔案', edit: '編輯', view: '顯示', window: '視窗', fullScreen: '切換全螢幕',
    minimize: '最小化', zoom: '縮放', closeTab: '關閉分頁', close: '關閉視窗',
    undo: '還原', redo: '重做', cut: '剪下', copy: '複製', paste: '貼上', selectAll: '全選', copyImage: '複製圖片',
  },
  jp: {
    about: '{app} について', settings: '設定…', services: 'サービス', hide: '{app} を隠す',
    hideOthers: 'ほかを隠す', unhide: 'すべてを表示', quit: '{app} を終了',
    file: 'ファイル', edit: '編集', view: '表示', window: 'ウインドウ', fullScreen: 'フルスクリーンを切り替える',
    minimize: 'しまう', zoom: '拡大／縮小', closeTab: 'タブを閉じる', close: 'ウインドウを閉じる',
    undo: '取り消す', redo: 'やり直す', cut: 'カット', copy: 'コピー', paste: 'ペースト', selectAll: 'すべてを選択', copyImage: '画像をコピー',
  },
  kr: {
    about: '{app} 정보', settings: '설정…', services: '서비스', hide: '{app} 가리기',
    hideOthers: '기타 가리기', unhide: '모두 보기', quit: '{app} 종료',
    file: '파일', edit: '편집', view: '보기', window: '윈도우', fullScreen: '전체 화면 전환',
    minimize: '최소화', zoom: '확대/축소', closeTab: '탭 닫기', close: '윈도우 닫기',
    undo: '실행 취소', redo: '다시 실행', cut: '오려두기', copy: '복사', paste: '붙여넣기', selectAll: '모두 선택', copyImage: '이미지 복사',
  },
} satisfies Record<Locale, Record<string, string>>

function editItem(role: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll', locale?: Locale, enabled?: boolean): MenuItemConstructorOptions {
  return { role, ...(locale && { label: labels[locale][role] }), ...(enabled !== undefined && { enabled }) }
}

type RendererContextMenuParams = {
  isEditable: boolean
  mediaType?: string
  x?: number
  y?: number
  selectionText: string
  editFlags: {
    canUndo: boolean
    canRedo: boolean
    canCut: boolean
    canCopy: boolean
    canPaste: boolean
    canSelectAll: boolean
  }
}

type ApplicationMenuActions = {
  hide?: () => void
  close?: () => void
  closeTab?: () => void
  toggleFullScreen?: () => void
}

export function buildApplicationMenuTemplate(
  appName: string,
  onNavigate: (destination: NativeMenuDestination) => void,
  platform = process.platform,
  actions: ApplicationMenuActions = {},
  locale: Locale = 'en',
): MenuItemConstructorOptions[] {
  const text = labels[locale]
  const quit: MenuItemConstructorOptions = { role: 'quit', label: text.quit.replace('{app}', appName) }
  const appMenu: MenuItemConstructorOptions[] = platform === 'darwin'
    ? [{
        label: appName,
        submenu: [
          { label: text.about.replace('{app}', appName), click: () => onNavigate('about') },
          { type: 'separator' },
          { label: text.settings, accelerator: 'CmdOrCtrl+,', click: () => onNavigate('settings') },
          { type: 'separator' },
          { role: 'services', label: text.services },
          { type: 'separator' },
          { label: text.hide.replace('{app}', appName), accelerator: 'Command+H', click: () => actions.hide?.() },
          { role: 'hideOthers', label: text.hideOthers },
          { role: 'unhide', label: text.unhide },
          { type: 'separator' },
          quit,
        ],
      }]
    : [{
        label: text.file,
        submenu: [
          { label: text.settings, accelerator: 'Ctrl+,', click: () => onNavigate('settings') },
          { type: 'separator' },
          quit,
        ],
      }]

  return [
    ...appMenu,
    {
      label: text.edit,
      submenu: [
        editItem('undo', locale),
        editItem('redo', locale),
        { type: 'separator' },
        editItem('cut', locale),
        editItem('copy', locale),
        editItem('paste', locale),
        editItem('selectAll', locale),
      ],
    },
    {
      label: text.view,
      submenu: [
        {
          label: text.fullScreen,
          accelerator: platform === 'darwin' ? 'Ctrl+Command+F' : 'F11',
          click: () => actions.toggleFullScreen?.(),
        },
      ],
    },
    {
      label: text.window,
      submenu: [
        { role: 'minimize', label: text.minimize },
        { role: 'zoom', label: text.zoom },
        { label: text.closeTab, accelerator: 'CmdOrCtrl+W', click: () => actions.closeTab?.() },
        { label: text.close, click: () => actions.close?.() },
      ],
    },
  ]
}

export function buildRendererContextMenuTemplate(
  params: RendererContextMenuParams,
  options: { locale?: Locale; copyImageAt?: (x: number, y: number) => void } = {},
): MenuItemConstructorOptions[] {
  if (params.isEditable) {
    return [
      editItem('undo', options.locale, params.editFlags.canUndo),
      editItem('redo', options.locale, params.editFlags.canRedo),
      { type: 'separator' },
      editItem('cut', options.locale, params.editFlags.canCut),
      editItem('copy', options.locale, params.editFlags.canCopy),
      editItem('paste', options.locale, params.editFlags.canPaste),
      { type: 'separator' },
      editItem('selectAll', options.locale, params.editFlags.canSelectAll),
    ]
  }

  if (params.selectionText.length > 0) {
    return [editItem('copy', options.locale, params.editFlags.canCopy)]
  }

  // Chromium offers no image copy of its own in Electron; `copyImageAt` hit-tests
  // the point, so it also covers blob:/data: images the lightbox shows.
  if (params.mediaType === 'image' && options.copyImageAt) {
    const { x = 0, y = 0 } = params
    const copyImageAt = options.copyImageAt
    return [{
      label: labels[options.locale ?? 'en'].copyImage,
      click: () => copyImageAt(x, y),
    }]
  }

  return []
}

export async function installRendererContextMenu(
  window: BrowserWindow,
  getLocale?: () => Locale,
) {
  const { Menu } = await import('electron')
  window.webContents.on('context-menu', (_event, params) => {
    const template = buildRendererContextMenuTemplate(params, {
      locale: getLocale?.(),
      copyImageAt: (x, y) => {
        if (!window.isDestroyed()) window.webContents.copyImageAt(x, y)
      },
    })
    if (template.length === 0 || window.isDestroyed()) return
    Menu.buildFromTemplate(template).popup({ window })
  })
  window.webContents.on('before-input-event', (_event, input) => {
    // Let the renderer decide whether W belongs to its active tab or terminal.
    // Preventing the key here would also suppress readline's Ctrl+W.
    window.webContents.setIgnoreMenuShortcuts(
      input.key.toLowerCase() === 'w' && (input.meta || input.control),
    )
  })
}

export async function installApplicationMenu(
  app: App,
  getMainWindow: () => BrowserWindow | null,
  platform: NodeJS.Platform = process.platform,
  onNavigate: (destination: NativeMenuDestination) => void,
  locale = readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages?.() ?? []),
) {
  const { Menu } = await import('electron')
  if (platform === 'win32') {
    Menu.setApplicationMenu(null)
    return
  }

  const template = buildApplicationMenuTemplate(PRODUCT_NAME, onNavigate, platform, {
    hide: () => {
      const window = getMainWindow()
      if (!window) {
        app.hide?.()
        return
      }
      hideWindowSafely(window, () => app.hide?.())
    },
    close: () => {
      getMainWindow()?.close()
    },
    closeTab: () => {
      getMainWindow()?.webContents.send(ELECTRON_EVENT_CHANNELS.workspaceBrowserEvent, {
        type: 'shortcut', tabId: '', action: 'close-tab',
      })
    },
    toggleFullScreen: () => {
      const window = getMainWindow()
      if (window) toggleWindowFullScreen(window)
    },
  }, locale)
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
