// @vitest-environment node
import { spawn, type SpawnOptions } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { BROWSER_PROCESS_MARKER, BROWSER_PROCESS_PROTOCOL } from '../../../src/server/services/browserProcessChannel'
import { buildSidecarEnv, installWorkspaceBrowserSidecar, spawnSidecar, type SidecarChild } from './sidecarManager'
import { attachWorkspaceBrowserProcess, bindWorkspaceBrowserChannel } from './workspaceBrowserChannel'
import { installAntigravityRuntime, publishAntigravityRuntime } from './antigravityRuntimeChannel'

class Peer extends EventEmitter {
  connected = true
  send = vi.fn(() => true)
  disconnect = vi.fn(() => {
    this.connected = false
    this.emit('disconnect')
  })
}

it('accepts a single announcement on the spawned pipe and invalidates its credential at disconnect', () => {
  const peer = new Peer()
  const receive = vi.fn()
  const closed = vi.fn()
  const bind = vi.fn(channel => {
    channel.subscribe(receive)
    channel.signal.addEventListener('abort', closed)
  })
  const detach = attachWorkspaceBrowserProcess(peer, bind)
  const ready = { protocol: BROWSER_PROCESS_PROTOCOL, hostId: 'local', credential: 'a'.repeat(43), kind: 'ready' }
  peer.emit('message', { ...ready, credential: 'invalid' })
  peer.emit('message', { ...ready, protocol: 'unrelated' })
  expect(bind).not.toHaveBeenCalled()
  peer.emit('message', ready)
  peer.emit('message', { ...ready, credential: 'b'.repeat(43) })
  expect(bind).toHaveBeenCalledOnce()
  const data = { ...ready, kind: 'data', payload: { type: 'open' } }
  peer.emit('message', { ...data, credential: 'b'.repeat(43) })
  expect(receive).not.toHaveBeenCalled()
  peer.emit('message', data)
  peer.disconnect()
  peer.emit('message', ready)
  peer.emit('message', data)
  expect(receive).toHaveBeenCalledOnce()
  expect(closed).toHaveBeenCalledOnce()
  expect(peer.listenerCount('message')).toBe(0)
  expect(peer.listenerCount('disconnect')).toBe(0)
  detach()
})

it.each([false, true])('closes the inherited handle once on host teardown (announced=%s)', announced => {
  const peer = new Peer()
  const detach = attachWorkspaceBrowserProcess(peer, vi.fn())
  if (announced) peer.emit('message', {
    protocol: BROWSER_PROCESS_PROTOCOL, hostId: 'local', credential: 'a'.repeat(43), kind: 'ready',
  })
  detach()
  detach()
  expect(peer.disconnect).toHaveBeenCalledOnce()
  expect(peer.listenerCount('message')).toBe(0)
  expect(peer.listenerCount('disconnect')).toBe(0)
})

it('keeps adapter migration on ordinary pipes and removes inherited desktop markers', () => {
  const stop = installWorkspaceBrowserSidecar(vi.fn())
  try {
    const env = buildSidecarEnv({ [BROWSER_PROCESS_MARKER]: '1', ECHOFLOW_MIGRATION_CONTROL: '1' }, 'dist')
    expect(env[BROWSER_PROCESS_MARKER]).toBeUndefined()
    const spawnFn = vi.fn(() => new Peer())
    spawnSidecar({ command: 'fixture', args: ['adapters'], env }, {
      existsSyncFn: () => true, spawnFn: spawnFn as never,
    })
    expect(spawnFn).toHaveBeenCalledWith('fixture', ['adapters'], {
      env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    })
  } finally {
    stop()
  }
})

it('runs the builtin service in a real Bun child and revokes only its own leases on replacement or exit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-channel-'))
  const moduleUrl = new URL('../../../src/server/services/', import.meta.url)
  const fixture = `
    import * as host from ${JSON.stringify(new URL('browserHostChannel.ts', moduleUrl).href)}
    import { listenAntigravityRuntime, antigravityInstallation } from ${JSON.stringify(new URL('antigravityLifecycle.ts', moduleUrl).href)}
    import { BrowserUseService } from ${JSON.stringify(new URL('browserUseService.ts', moduleUrl).href)}
    const deadline = setTimeout(() => process.exit(2), 6000)
    const runtime = { async disconnectDriver(id) {
      if (id !== 'antigravity-acp') throw new Error('wrong runtime')
      return []
    } }
    if (process.env.ECHOFLOW_AGY_IPC !== '1') throw new Error('no runtime channel')
    const stopRuntime = listenAntigravityRuntime(runtime, () => {})
    if (process.env.ECHOFLOW_AGY_IPC !== undefined) throw new Error('inherited runtime channel')
    const owner = { hostId: 'fixture-host', sessionId: 'fixture-session', turnId: 'turn', messageId: 'msg' }
    const driver = host.getBuiltinBrowserDriver()
    const signal = new AbortController().signal
    async function refused(hostId) {
      const result = await driver({ ...owner, hostId, runId: 'run' }, signal, () => {}).catch(() => null)
      if (result) throw new Error('unexpected host')
    }
    await refused(owner.hostId)
    const channel = host.startBrowserHostChannel(owner.hostId)
    while (!host.isBuiltinBrowserAvailable()) await Bun.sleep(5)
    while (antigravityInstallation(runtime).epoch !== Number(process.env.FIXTURE_EPOCH)) await Bun.sleep(5)
    await refused('other')
    const service = new BrowserUseService(owner, { signal, allowed: () => true }, {
      drivers: { builtin: driver },
      onActivity: host.notifyBrowserControl,
    })
    const url = 'http://127.0.0.1/'
    const first = await service.execute({ action: 'open', url })
    const second = await service.execute({ action: 'open', url })
    const take = service.replay(first.tabId).at(-1)
    host.notifyBrowserControl({ ...take, sessionId: 'foreign', action: 'takeover', sequence: take.sequence + 100 })
    await service.execute({ action: 'type', text: 'still automatic', tabId: first.tabId, documentId: 1 })
    await service.control({ ...take, action: 'takeover' })
    await service.control({ ...service.replay(first.tabId).at(-1), action: 'resume' })
    await service.control({ ...service.replay(first.tabId).at(-1), action: 'takeover' })
    const seen = await service.execute({ action: 'observe', tabId: second.tabId })
    if (seen.text !== 'fixture' || take.origin !== 'http://127.0.0.1') throw new Error('incorrect reply')
    console.log('observed')
    if (process.env.FIXTURE_END === 'exit') process.exit(0)
    while (service.replay(second.tabId).at(-1).state !== 'closed') await Bun.sleep(5)
    if (host.isBuiltinBrowserAvailable()) throw new Error('stale availability')
    await refused(owner.hostId)
    service.dispose()
    stopRuntime()
    channel.dispose()
    clearTimeout(deadline)
    console.log('released')
  `
  const children: SidecarChild[] = []
  const credentials = new Set<string>()
  const controls: string[] = []
  const released: [string, boolean][] = []
  let count = 0
  const initial = { epoch: 1, accountState: 'unknown', executablePath: null, acpFlag: '--stdio' } as const
  let epoch = 1
  const stopRuntime = installAntigravityRuntime(() => ({ ...initial, epoch }))
  const stop = installWorkspaceBrowserSidecar((channel, hostId) => {
    bindWorkspaceBrowserChannel(channel, async (_owner, _signal, changed) => {
      const tabId = 'tab-' + ++count
      return {
        tabId,
        closed: new AbortController().signal,
        control(action) { controls.push(tabId + ':' + action) },
        dispose(closeTab = false) { released.push([tabId, closeTab]) },
        async run(action) {
          if (action.action === 'navigate') changed()
          return { url: 'http://127.0.0.1/', documentId: 1, text: 'fixture' }
        },
      }
    }, owner => owner.hostId === hostId && owner.sessionId === 'fixture-session')
  })
  function launch(end: string) {
    const env = {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: dir, USERPROFILE: dir,
      CLAUDE_CONFIG_DIR: dir, TMPDIR: dir, FIXTURE_END: end, FIXTURE_EPOCH: String(epoch),
    }
    const spawnFn = (command: string, _args: string[], options: SpawnOptions) =>
      spawn(command, ['--no-install', '--no-env-file', '-e', fixture], { ...options, cwd: dir })
    const child = spawnSidecar({ command: 'bun', args: ['server'], env }, {
      existsSyncFn: () => true, spawnFn: spawnFn as typeof spawn,
    })
    children.push(child)
    child.on('message', message => {
      if (typeof message === 'object' && message && 'credential' in message) credentials.add(String(message.credential))
    })
    let output = ''
    let errors = ''
    // Node can omit ChildProcess.close after an explicit IPC disconnect.
    const closed = Promise.all([once(child, 'exit'), once(child.stdout, 'end'), once(child.stderr, 'end')])
    const observed = new Promise<void>(resolve => {
      child.stdout.on('data', chunk => {
        output += String(chunk)
        if (output.includes('observed')) resolve()
      })
    })
    child.stderr.on('data', chunk => { errors += String(chunk) })
    return {
      async observed() {
        await Promise.race([observed, closed])
        expect(output, errors).toContain('observed')
      },
      async done() {
        const [[code]] = await closed
        expect(code, errors).toBe(0)
        if (end !== 'exit') expect(output).toContain('released')
      },
    }
  }
  try {
    const first = launch('replace')
    await first.observed()
    epoch++
    await publishAntigravityRuntime({ ...initial, epoch })
    const next = launch('exit')
    await first.done()
    await next.observed()
    await next.done()
    expect(credentials.size).toBe(2)
    expect(released).toEqual([['tab-1', false], ['tab-2', true], ['tab-3', false], ['tab-4', true]])
    expect(controls).toEqual([
      'tab-1:takeover', 'tab-1:resume', 'tab-1:takeover', 'tab-1:close', 'tab-2:close',
      'tab-3:takeover', 'tab-3:resume', 'tab-3:takeover', 'tab-3:close', 'tab-4:close',
    ])
  } finally {
    stopRuntime()
    stop()
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)
