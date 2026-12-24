import { expect, it, vi } from 'vitest'
import { ELECTRON_IPC_CHANNELS } from '../../../electron/ipc/channels'
import { isElectronIpcChannelAllowedForPetWindow } from '../../../electron/ipc/capabilities'
import { browserHost } from './browserHost'
import { createElectronHost } from './electronHost'
import { isRemoteHostRequest, readRemotePairLink } from './remoteHosts'

it('rejects legacy tokens, credentials, external redirects and invalid pairing addresses', () => {
  const secret = 'x'.repeat(43)
  const link = 'https://fixture.test/remote#pair=' + secret
  expect(readRemotePairLink(link)).toEqual({ baseUrl: 'https://fixture.test', secret })
  for (const invalid of [link.replace('https', 'http'), link.replace('/remote', '/other'), link.replace('fixture', 'user@fixture'),
    link.replace('#', '?'), link + '&token=local', 'http://localhost:3456?token=x', 'https://a.test/?url=' + link]) {
    expect(readRemotePairLink(invalid)).toBeUndefined()
  }
})

it('exports only validated desktop actions and denies arbitrary URLs, flags or tokens', async () => {
  const invoke = vi.fn()
  const { remoteHosts } = createElectronHost({ invoke, subscribe: vi.fn() })
  const target = { generation: 1, id: 'host' }
  expect(browserHost.remoteHosts).toBeUndefined()
  expect(isElectronIpcChannelAllowedForPetWindow(ELECTRON_IPC_CHANNELS.remoteHost)).toBe(false)
  await remoteHosts!.request({ action: 'switch', ...target })
  expect(invoke).toHaveBeenCalledWith(ELECTRON_IPC_CHANNELS.remoteHost, { action: 'switch', ...target })
  for (const bad of [
    { action: 'switch', id: 'a' }, { action: 'login', ...target, provider: 'other' },
    { action: 'status', localRuntimeControl: true }, { action: 'restartIm', ...target, args: ['other'] },
    { action: 'bounds', ...target, bounds: { x: 0, y: 0, width: Infinity, height: 200 } },
    { action: 'apply', ...target, selection: ['a', 'a'] }, { action: 'switch', ...target, token: 'local' },
  ]) {
    expect(isRemoteHostRequest(bad)).toBe(false)
    await expect(remoteHosts!.request(bad as never)).rejects.toThrow('Invalid Electron IPC payload')
  }
  expect(invoke).toHaveBeenCalledOnce()
})
