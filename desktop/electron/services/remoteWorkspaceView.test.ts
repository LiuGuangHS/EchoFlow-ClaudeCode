// @vitest-environment node
import { EventEmitter } from 'node:events'
import { it, expect, vi } from 'vitest'
import { openRemoteWorkspace, workspaceRequest } from './remoteWorkspaceView'

function workspace(origin: string, key: string) {
  const owner = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, getContentSize: () => [800, 640], webContents: { getZoomFactor: (): number => 1 },
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    loadURL: vi.fn(),
  })
  const request = { onBeforeRequest: vi.fn(), onBeforeSendHeaders: vi.fn(), onCompleted: vi.fn() }
  const session = Object.assign(new EventEmitter(), {
    webRequest: request, setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(),
    closeAllConnections: vi.fn(async () => {}), clearStorageData: vi.fn(async () => {}),
  })
  const contents = Object.assign(new EventEmitter(), {
    session, id: 15, setWindowOpenHandler: vi.fn(), isDestroyed: () => false, close: vi.fn(),
    loadURL: vi.fn(async () => {}),
  })
  const view = { webContents: contents, setVisible: vi.fn(), setBounds: vi.fn() }
  const create = vi.fn((_partition: string) => view as never)
  const expired = vi.fn()
  const offline = vi.fn()
  const controller = openRemoteWorkspace(owner as never, create, origin, key, expired, offline)
  const before = request.onBeforeSendHeaders.mock.calls[0]![0]
  function headers(url: string, resourceType = 'xhr', id = 15) {
    const callback = vi.fn()
    before({ url, resourceType, webContentsId: id, requestHeaders: { Cookie: 'ambient', authorization: 'local' } }, callback)
    return callback.mock.calls[0]![0]
  }
  return { controller, contents, view, request, session, expired, offline, headers, owner, partition: create.mock.calls[0]![0] }
}

it('filters before connecting, scales the trusted toolbar and unregisters the guest on owner close', () => {
  const origin = 'https://a.test'
  const f = workspace(origin, 'guest-key')
  const before = f.request.onBeforeRequest.mock.calls[0]![0]
  for (const [url, cancel] of [[origin + '/api/sessions', false], ['http://127.0.0.1:3456/', true], ['https://b.test', true]]) {
    const done = vi.fn()
    before({ url, resourceType: 'xhr', webContentsId: 15 }, done)
    expect(done).toHaveBeenCalledWith({ cancel })
  }
  f.owner.webContents.getZoomFactor = () => 0.5
  f.controller.resize({ x: 0, y: 48, width: 800, height: 600 })
  expect(f.view.setVisible).toHaveBeenLastCalledWith(true)
  f.owner.emit('closed')
  expect(f.request.onBeforeRequest).toHaveBeenLastCalledWith(null)
  expect(f.contents.close).toHaveBeenCalledOnce()
  f.controller.close()
  expect(f.contents.close).toHaveBeenCalledOnce()
})

it('scopes API, live browser control, project, Git and socket requests to the approved origin and guest', () => {
  const origin = 'https://a.test'
  const f = workspace(origin, 'fake-grant')
  expect(f.contents.loadURL).toHaveBeenCalledWith(origin + '/remote')
  expect(f.partition).not.toContain('persist:')
  for (const path of ['/api/public-access/session', '/api/sessions/same/git-info', '/api/filesystem/browse?path=/tmp',
    '/api/sessions/same/workspace/browser?runId=r&tabId=t', '/api/sessions/same/workspace/status']) {
    expect(f.headers(origin + path).requestHeaders).toEqual({ Authorization: 'Bearer fake-grant' })
  }
  expect(f.headers('wss://a.test/ws/same?suggestions=1', 'webSocket').requestHeaders).toEqual({ Authorization: 'Bearer fake-grant' })
  expect(f.headers(origin + '/assets/index.js').requestHeaders).toEqual({})
  for (const address of ['https://b.test/api/sessions/same', 'http://127.0.0.1:3456/api/sessions', 'wss://b.test/ws/same',
    'wss://a.test/ws/same?token=x', origin + '/api/remote-host/login/start', origin + '/api/public-access/approve']) {
    expect(f.headers(address)).toEqual({ cancel: true })
  }
  expect(f.headers(origin + '/api/sessions', 'xhr', 16)).toEqual({ cancel: true })
  expect(f.headers(origin + '/remote', 'subFrame')).toEqual({ cancel: true })
  expect(f.headers(origin + '/api/sessions', 'mainFrame')).toEqual({ cancel: true })
  expect(workspaceRequest(origin, 'wss://a.test/ws/same/other')).toBe('deny')
  f.controller.close()
})

it('discards a stale receipt, frame and navigation after host switch even for identical session ids', () => {
  const a = workspace('https://a.test', 'grant-a')
  const completed = a.request.onCompleted.mock.calls[0]![0]
  a.controller.resize({ x: 0, y: 50, width: 1024, height: 800 })
  expect(a.view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 50, width: 800, height: 590 })
  a.controller.resize(null)
  expect(a.view.setVisible).toHaveBeenLastCalledWith(false)
  a.controller.close()
  const b = workspace('https://b.test', 'grant-b')
  expect(a.partition).not.toBe(b.partition)
  const url = 'https://a.test/api/sessions/same/workspace/browser'
  completed({ statusCode: 401, url })
  a.contents.emit('render-process-gone')
  expect(a.offline).not.toHaveBeenCalled()
  expect(a.expired).not.toHaveBeenCalled()
  expect(a.headers(url)).toEqual({ cancel: true })
  expect(b.headers('https://b.test/api/sessions/same/workspace/browser').requestHeaders).toEqual({ Authorization: 'Bearer grant-b' })
  expect(b.headers(url)).toEqual({ cancel: true })
  expect(a.session.closeAllConnections).toHaveBeenCalledOnce()
  expect(a.session.clearStorageData).toHaveBeenCalledOnce()
  expect(a.contents.close).toHaveBeenCalledOnce()
  expect(a.request.onBeforeSendHeaders).toHaveBeenLastCalledWith(null)
  b.request.onCompleted.mock.calls[0]![0]({ statusCode: 401, url: 'https://b.test/api/sessions/same' })
  expect(b.expired).toHaveBeenCalledOnce()
  b.controller.close()
})

it('limits embedded H5 to its own session and ignores another guest’s completion', () => {
  const origin = 'https://a.test'
  const f = workspace(origin, 'grant')
  f.request.onCompleted.mock.calls[0]![0]({ statusCode: 401, url: origin + '/api/sessions/same', webContentsId: 14 })
  expect(f.expired).not.toHaveBeenCalled()
  expect(f.headers(origin + '/api/public-access/session?pair=stale')).toEqual({ cancel: true })
  expect(f.headers(origin + '/api/mobile-update')).toEqual({ cancel: true })
  expect(f.headers(origin + '/api/mobile-update/apk')).toEqual({ cancel: true })
  f.controller.close()
})

it('keeps the main window history independent of the embedded H5 session, even when re-opening the same host', () => {
  const first = workspace('https://a.test', 'first')
  const preventDefault = vi.fn()
  for (const event of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
    first.contents.emit(event, { preventDefault }, 'https://b.test/remote')
  }
  first.session.emit('will-download', { preventDefault })
  expect(preventDefault).toHaveBeenCalledTimes(4)
  expect(first.contents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: 'deny' })
  expect(first.owner.loadURL).not.toHaveBeenCalled()
  first.controller.close()
  expect(first.owner.listenerCount('resize')).toBe(0)
  expect(first.owner.listenerCount('closed')).toBe(0)
  expect(first.session.listenerCount('will-download')).toBe(0)
  const next = workspace('https://a.test', 'second')
  expect(next.partition).not.toBe(first.partition)
  expect(next.contents.loadURL).toHaveBeenCalledWith('https://a.test/remote')
  expect(first.headers('https://a.test/api/sessions/same')).toEqual({ cancel: true })
  expect(next.headers('https://a.test/api/sessions/same').requestHeaders).toEqual({ Authorization: 'Bearer second' })
  next.controller.close()
})
