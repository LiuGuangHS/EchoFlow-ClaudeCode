// @vitest-environment node
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type { AntigravityIdentityChange, AntigravityRuntimeSnapshot } from './antigravityCli'
import {
  attachAntigravityServer,
  installAntigravityRuntime,
  publishAntigravityRuntime,
} from './antigravityRuntimeChannel'

type Frame = { type: string; requestId: string; snapshot: AntigravityRuntimeSnapshot }
const initial: AntigravityRuntimeSnapshot = {
  epoch: 0, executablePath: '/fixture/agy', acpFlag: '--stdio', accountState: 'unknown',
}
const login: AntigravityIdentityChange = {
  ...initial, epoch: 1, acpFlag: '--process-per-session', reason: 'login',
  accountState: 'signed-in', accountFingerprint: 'a'.repeat(64),
}
const logout: AntigravityIdentityChange = { ...initial, epoch: 2, reason: 'logout', accountState: 'signed-out' }

class Server extends EventEmitter {
  connected = true
  send = vi.fn((_frame: Frame, callback: (error: Error | null) => void) => {
    callback(null)
    return true
  })

  attach() { attachAntigravityServer(this as unknown as ChildProcess) }
  ready() { this.emit('message', { type: 'echoflow:antigravity:ready' }) }
  frame(index: number) { return this.send.mock.calls[index]![0] }
  reply(requestId: string, ok: unknown = true) {
    this.emit('message', { type: 'echoflow:antigravity:applied', requestId, ok })
  }
}

const cleanup: Array<() => void> = []
function install(source: () => AntigravityRuntimeSnapshot = () => initial) {
  const dispose = installAntigravityRuntime(source)
  cleanup.push(dispose)
  return dispose
}

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
  vi.useRealTimers()
})

it('reads a fresh first frame only after server readiness, projecting just the runtime fields', async () => {
  let current = initial
  const source = vi.fn(() => current)
  install(source)
  const server = new Server()
  server.attach()
  server.attach()
  expect(server.listenerCount('message')).toBe(1)
  server.emit('message', null)
  server.emit('message', { type: 'unrelated', snapshot: login })
  expect(source).not.toHaveBeenCalled()
  expect(server.send).not.toHaveBeenCalled()
  current = { ...login, ...{ account: 'private@example.test', code: 'private' } }
  server.ready()
  expect(server.send).toHaveBeenCalledTimes(1)
  const frame = server.frame(0)
  expect(frame).toEqual({ type: 'echoflow:antigravity:runtime', requestId: expect.any(String), snapshot: login })
  expect(frame.requestId).toMatch(/^[a-f0-9-]{36}$/)
  server.reply(frame.requestId)
  const pending = publishAntigravityRuntime(logout)
  const second = server.frame(1)
  expect(second.snapshot).toEqual(logout)
  expect(second.requestId).not.toBe(frame.requestId)
  server.reply(second.requestId)
  await pending
})

it('coalesces startup changes, including a synchronous installation notification during discovery', async () => {
  let nested!: Promise<void>
  const replacement: AntigravityIdentityChange = {
    ...initial, epoch: 3, executablePath: null, reason: 'installation',
  }
  install(() => {
    nested = publishAntigravityRuntime(replacement)
    return { ...initial, epoch: 3, executablePath: null }
  })
  const server = new Server()
  server.attach()
  const first = publishAntigravityRuntime(login)
  const second = publishAntigravityRuntime(logout)
  expect(server.send).not.toHaveBeenCalled()
  server.ready()
  expect(server.send).toHaveBeenCalledTimes(1)
  expect(server.frame(0).snapshot).toEqual(replacement)
  server.reply(server.frame(0).requestId)
  await Promise.all([first, second, nested])
})

it('includes discovery completed between an installation event and the first ready message', async () => {
  const inspected = { ...initial, epoch: 1, accountState: login.accountState, acpFlag: login.acpFlag, accountFingerprint: login.accountFingerprint }
  install(() => inspected)
  const server = new Server()
  server.attach()
  const installation: AntigravityIdentityChange = { ...initial, epoch: 1, reason: 'installation' }
  const pending = publishAntigravityRuntime(installation)
  server.ready()
  const frame = server.frame(0)
  server.reply(frame.requestId)
  await pending
  expect(frame.snapshot).toEqual({ ...inspected, reason: 'installation' })
  expect(server.send).toHaveBeenCalledTimes(1)
})

it('requires matching boolean receipts even with backpressure, out-of-order replies and concurrent changes', async () => {
  install()
  const server = new Server()
  server.attach()
  server.ready()
  server.reply(server.frame(0).requestId)
  server.send.mockReturnValueOnce(false)
  const settled = vi.fn()
  const first = publishAntigravityRuntime(login).then(settled)
  const second = publishAntigravityRuntime(logout)
  const a = server.frame(1).requestId
  const b = server.frame(2).requestId
  server.reply('other')
  server.emit('message', { type: 'unrelated', requestId: a, ok: true })
  server.reply(a, 'true')
  server.reply(b)
  await second
  expect(settled).not.toHaveBeenCalled()
  server.reply(a, false)
  await expect(first).rejects.toThrow()
  server.reply(a)
  await expect(publishAntigravityRuntime(login)).rejects.toThrow()
  expect(server.send).toHaveBeenCalledTimes(3)
})

it('registers the receipt before sending and accepts an enriched snapshot in the same epoch', async () => {
  install()
  const server = new Server()
  server.send.mockImplementation((message, done) => {
    server.reply(message.requestId)
    done(null)
    return true
  })
  server.attach()
  server.ready()
  const inspected = { ...initial, acpFlag: login.acpFlag, accountState: login.accountState, accountFingerprint: login.accountFingerprint }
  await publishAntigravityRuntime(inspected)
  expect(server.frame(1).snapshot).toEqual(inspected)
})

it.each(['exit', 'error', 'close', 'disconnect'])('releases only the channel listeners and pending publications on %s', async event => {
  install()
  const server = new Server()
  const other = vi.fn()
  server.on('message', other)
  server.attach()
  server.ready()
  const pending = publishAntigravityRuntime(login)
  server.emit(event)
  await expect(pending).rejects.toThrow()
  server.ready()
  expect(server.send).toHaveBeenCalledTimes(2)
  expect(server.listeners('message')).toEqual([other])
  for (const name of ['error', 'exit', 'disconnect', 'close']) expect(server.listenerCount(name)).toBe(0)
})

it('isolates server replacement, duplicate cleanup and stale installation disposers', async () => {
  const oldDispose = install()
  const first = new Server()
  first.attach()
  const pending = publishAntigravityRuntime(login)
  const second = new Server()
  second.attach()
  await expect(pending).rejects.toThrow()
  first.ready()
  expect(first.send).not.toHaveBeenCalled()
  second.ready()
  const outdated = publishAntigravityRuntime(login)
  const dispose = install(() => logout)
  await expect(outdated).rejects.toThrow()
  oldDispose()
  const current = new Server()
  current.attach()
  current.ready()
  expect(current.frame(0).snapshot).toEqual(logout)
  const fresh = publishAntigravityRuntime({ ...initial, epoch: 3 })
  second.reply(current.frame(1).requestId)
  dispose()
  dispose()
  await expect(fresh).rejects.toThrow()
  expect(current.listenerCount('message')).toBe(0)
  expect(second.listenerCount('message')).toBe(0)
})

it('handles send exceptions and failed writes without leaking payloads, then permits a new publication', async () => {
  install()
  const server = new Server()
  server.attach()
  server.ready()
  server.send.mockImplementationOnce(() => { throw new Error('private information') })
  await expect(publishAntigravityRuntime(login)).rejects.toThrow(/IPC/)
  server.send.mockImplementationOnce((_message, done) => {
    done(new Error('private information'))
    return false
  })
  await expect(publishAntigravityRuntime(login)).rejects.toThrow(/IPC/)
  const retry = publishAntigravityRuntime(logout)
  server.reply(server.frame(3).requestId)
  await retry
})

it('bounds both readiness and receipt waits, ignoring a late response after timeout', async () => {
  vi.useFakeTimers()
  install(() => login)
  const server = new Server()
  server.attach()
  const early = publishAntigravityRuntime(login)
  vi.advanceTimersByTime(30_000)
  await expect(early).rejects.toThrow(/timed out/)
  server.ready()
  expect(server.frame(0).snapshot).toEqual(login)
  const missing = publishAntigravityRuntime(logout)
  vi.advanceTimersByTime(30_000)
  await expect(missing).rejects.toThrow(/timed out/)
  const fresh = publishAntigravityRuntime({ ...initial, epoch: 3 })
  server.reply(server.frame(1).requestId)
  server.reply(server.frame(2).requestId, false)
  await expect(fresh).rejects.toThrow()
})

it('leaves disconnected or uninstalled peers alone and uses the current source when a server starts', async () => {
  const server = new Server()
  server.attach()
  expect(server.listenerCount('message')).toBe(0)
  install(() => login)
  server.connected = false
  server.attach()
  await publishAntigravityRuntime(login)
  expect(server.listenerCount('message')).toBe(0)
  expect(server.send).not.toHaveBeenCalled()
  const replacement = new Server()
  replacement.attach()
  replacement.ready()
  expect(replacement.frame(0).snapshot).toEqual(login)
})
