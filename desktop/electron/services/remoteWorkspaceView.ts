import { randomUUID } from 'node:crypto'
import type { BrowserWindow, WebContentsView } from 'electron'
import { configurePreviewSessionPermissions } from './previewSession'
import { loginViewBounds } from './echoFlowLoginView'
import type { RemoteHostBounds } from '../../src/lib/desktopHost/remoteHosts'

/** No remote JavaScript runs with the main window's preload, storage or local runtime token. */
export function workspaceRequest(origin: string, address: string): 'deny' | 'asset' | 'paired' {
  let url
  try { url = new URL(address) } catch { return 'deny' }
  if (url.username || url.password || url.searchParams.has('token') || url.searchParams.has('localToken')) return 'deny'
  if (url.protocol === 'wss:') {
    return 'https://' + url.host === origin && /^\/ws\/[\w-]{1,64}$/.test(url.pathname) ? 'paired' : 'deny'
  }
  if (url.origin !== origin || url.protocol !== 'https:') return 'deny'
  const path = url.pathname
  if (path === '/api/public-access/session' && !url.search) return 'paired'
  if (/^\/api\/(?:remote-host|public-access|mobile-update)(?:\/|$)/.test(path) || path.includes('//')) return 'deny'
  return path.startsWith('/api/') ? 'paired' : 'asset'
}

export type RemoteView = { resize(bounds: RemoteHostBounds | null): void; close(): void }

export function openRemoteWorkspace(
  owner: BrowserWindow,
  create: (partition: string) => WebContentsView,
  origin: string, token: string, expired: () => void, disconnected: () => void,
): RemoteView {
  const view = create('echoflow-remote-' + randomUUID())
  const contents = view.webContents
  const session = contents.session
  const entry = origin + '/remote'
  let closed = false
  let bounds: RemoteHostBounds | null = null
  const failed = () => { if (!closed) disconnected() }
  const refresh = () => {
    if (closed || owner.isDestroyed()) return
    const rect = bounds && loginViewBounds(bounds, owner.webContents.getZoomFactor(), owner.getContentSize())
    const show = !!rect && rect.width > 0 && rect.height > 0 && !!bounds && bounds.y >= 30
    if (show) view.setBounds(rect)
    view.setVisible(show)
  }
  const prevent = (event: Electron.Event) => event.preventDefault()
  const classify = (request: Pick<Electron.OnBeforeRequestListenerDetails, 'url' | 'webContentsId' | 'webContents' | 'resourceType'>) => {
    const guestId = request.webContentsId ?? request.webContents?.id
    if (closed || guestId !== contents.id || request.resourceType === 'subFrame' ||
        (request.resourceType === 'mainFrame' && request.url !== entry)) return 'deny'
    return workspaceRequest(origin, request.url)
  }
  const close = () => {
    if (closed) return
    closed = true
    owner.off('resize', refresh)
    owner.off('closed', close)
    session.off('will-download', prevent)
    try {
      if (!owner.isDestroyed()) owner.contentView.removeChildView(view)
    } finally {
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
      session.webRequest.onBeforeRequest(null)
      session.webRequest.onBeforeSendHeaders(null)
      session.webRequest.onCompleted(null)
      void session.closeAllConnections().catch(() => {})
      void session.clearStorageData().catch(() => {})
    }
  }

  try {
    configurePreviewSessionPermissions(session)
    session.on('will-download', prevent)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', prevent)
    contents.on('will-redirect', prevent)
    contents.on('will-attach-webview', prevent)
    contents.once('render-process-gone', failed)
    contents.once('destroyed', failed)
    session.webRequest.onBeforeRequest((request, respond) => respond({ cancel: classify(request) === 'deny' }))
    session.webRequest.onBeforeSendHeaders((request, respond) => {
      const kind = classify(request)
      if (kind === 'deny') {
        respond({ cancel: true })
        return
      }
      const headers = { ...request.requestHeaders }
      for (const key of Object.keys(headers)) {
        if (/^(authorization|cookie)$/i.test(key)) delete headers[key]
      }
      if (kind === 'paired') headers.Authorization = 'Bearer ' + token
      respond({ requestHeaders: headers })
    })
    session.webRequest.onCompleted(request => {
      if (closed || request.statusCode !== 401) return
      const guestId = request.webContentsId ?? request.webContents?.id
      if (guestId !== undefined && guestId !== contents.id) return
      if (workspaceRequest(origin, request.url) === 'paired') expired()
    })
    owner.on('closed', close)
    owner.on('resize', refresh)
    view.setVisible(false)
    owner.contentView.addChildView(view)
    void contents.loadURL(entry).catch(failed)
  } catch (error) {
    close()
    throw error
  }
  return { close, resize(next) { bounds = next; refresh() } }
}
