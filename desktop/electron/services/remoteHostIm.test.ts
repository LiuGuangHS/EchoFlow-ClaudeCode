// @vitest-environment node
import { type SpawnOptions, spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { RemoteImHost } from './remoteHostIm'
import { remoteImRequest } from '../../../src/server/services/remoteHostIm'
import { installRemoteImHost, installWorkspaceBrowserSidecar, spawnSidecar } from './sidecarManager'

function channel() {
  const peer = () => Object.assign(new EventEmitter(), { connected: true, send: vi.fn() })
  const child = peer()
  const parent = peer()
  child.send.mockImplementation((message, done) => { parent.emit('message', message); done(null) })
  parent.send.mockImplementation((message, done) => { child.emit('message', message); done(null) })
  return { child, parent }
}

it('tracks only running adapter children and delegates an explicit restart once to the spawning desktop', async () => {
  const { parent, child } = channel()
  const restart = vi.fn(async () => {})
  const host = new RemoteImHost(restart)
  const adapter = new EventEmitter()
  host.track(adapter as never, 'telegram')
  host.attach(parent as never)
  const signal = new AbortController().signal
  expect(await remoteImRequest('status', signal, child as never)).toEqual({ running: ['telegram'] })
  expect(restart).not.toHaveBeenCalled()
  expect(await remoteImRequest('restart', signal, child as never)).toEqual({ running: ['telegram'] })
  expect(restart).toHaveBeenCalledOnce()
  adapter.emit('exit', 1)
  expect(await remoteImRequest('status', signal, child as never)).toEqual({ running: [] })
  expect(child.listenerCount('message')).toBe(0)
  expect(child.listenerCount('disconnect')).toBe(0)
  host.dispose()
  expect(parent.listenerCount('message')).toBe(0)
})

it('drops an old restart receipt on replacement and never submits it to the new child', async () => {
  const first = channel()
  const second = channel()
  let resolve!: () => void
  const restart = vi.fn(() => new Promise<void>(done => { resolve = done }))
  const host = new RemoteImHost(restart)
  host.attach(first.parent as never)
  const controller = new AbortController()
  const result = remoteImRequest('restart', controller.signal, first.child as never)
  host.attach(second.parent as never)
  controller.abort()
  resolve()
  await expect(result).rejects.toThrow('unconfirmed')
  expect(restart).toHaveBeenCalledOnce()
  expect(first.parent.send).not.toHaveBeenCalled()
  expect(second.parent.send).not.toHaveBeenCalled()
  expect(first.child.listenerCount('message')).toBe(0)
  host.dispose()
})

it.each([false, true])('uses the server IPC handle with a live Bun child (browser channel %s)', async browser => {
  const root = mkdtempSync(join(tmpdir(), 'remote-im-'))
  const restart = vi.fn(async () => {})
  const dispose = installRemoteImHost(restart)
  const detach = browser ? installWorkspaceBrowserSidecar(vi.fn()) : undefined
  const adapter = new EventEmitter()
  const fixture = `
    import { remoteImRequest } from ${JSON.stringify(new URL('../../../src/server/services/remoteHostIm.ts', import.meta.url).href)}
    const deadline = AbortSignal.timeout(3500)
    const status = await remoteImRequest('status', deadline)
    const restarted = await remoteImRequest('restart', deadline)
    console.log(JSON.stringify([status, restarted]))
    process.disconnect()
  `
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: root }
  try {
    spawnSidecar({ command: 'fixture', args: ['adapters', '--telegram'], env }, {
      existsSyncFn: () => true,
      spawnFn: ((_command: string, _args: string[], options: SpawnOptions) => {
        expect(options.stdio).not.toContain('ipc')
        return adapter
      }) as never,
    })
    const child = spawnSidecar({ command: 'bun', args: ['server'], env }, {
      existsSyncFn: () => true,
      spawnFn: ((command: string, _args: string[], options: SpawnOptions) =>
        spawn(command, ['--no-install', '--no-env-file', '-e', fixture], { ...options, cwd: root, timeout: 5000 })) as typeof spawn,
    })
    let output = ''
    let errors = ''
    const finished = Promise.all([once(child, 'exit'), once(child.stdout, 'end'), once(child.stderr, 'end')])
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { errors += chunk })
    const [[code]] = await finished
    expect(code, errors).toBe(0)
    expect(JSON.parse(output)).toEqual([{ running: ['telegram'] }, { running: ['telegram'] }])
    expect(restart).toHaveBeenCalledOnce()
  } finally {
    adapter.emit('exit', 0)
    dispose()
    detach?.()
    rmSync(root, { recursive: true, force: true })
  }
}, 8000)
