import { afterEach, expect, test } from 'bun:test'
import { fork, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AntigravityRuntimeSnapshot } from '../../../desktop/electron/services/antigravityCli.js'

const roots: string[] = []
const children: ChildProcess[] = []
const disposes: Array<() => void> = []

afterEach(async () => {
  for (const dispose of disposes.splice(0)) dispose()
  for (const child of children.splice(0)) {
    if (child.exitCode === null && !child.killed) child.kill('SIGKILL')
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

test('real Electron-to-server IPC channel applies installs, rejects stale epochs and detaches on child exit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-ipc-lifecycle-'))
  roots.push(root)
  const retiredFile = join(root, 'retired.log')
  const childScript = join(root, 'server-child.mjs')
  const lifecycleUrl = pathToFileURL(join(import.meta.dir, '../services/antigravityLifecycle.ts')).href
  writeFileSync(childScript, [
    `import { appendFileSync } from 'node:fs'`,
    `import { listenAntigravityRuntime, antigravityInstallation } from ${JSON.stringify(lifecycleUrl)}`,
    `const retired = []`,
    `const host = { disconnectDriver: async (id) => { retired.push(id); return ['session-a', 'session-b'] } }`,
    `const detach = listenAntigravityRuntime(host, id => { appendFileSync(${JSON.stringify(retiredFile)}, id + '\\n') })`,
    `process.on('message', msg => {`,
    `  if (msg && msg.type === 'test:installation') process.send({ type: 'test:installation:reply', requestId: msg.requestId, value: antigravityInstallation(host) })`,
    `})`,
  ].join('\n'))

  const channel = await import('../../../desktop/electron/services/antigravityRuntimeChannel.js')
  const child = fork(childScript, [], {
    env: { ...process.env, ECHOFLOW_AGY_IPC: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  children.push(child)
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
  let current: AntigravityRuntimeSnapshot = {
    epoch: 0, executablePath: null, acpFlag: '--stdio', accountState: 'unknown',
  }
  const disposeChannel = channel.installAntigravityRuntime(() => current)
  disposes.push(disposeChannel)
  channel.attachAntigravityServer(child)

  const queryInstallation = (timeoutMs = 5_000) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const requestId = crypto.randomUUID()
    const timer = setTimeout(() => {
      child.off('message', onMessage)
      reject(new Error('installation query timed out'))
    }, timeoutMs)
    const onMessage = (msg: unknown) => {
      if ((msg as { requestId?: string })?.requestId !== requestId) return
      clearTimeout(timer)
      child.off('message', onMessage)
      resolve((msg as { value: Record<string, unknown> }).value)
    }
    child.on('message', onMessage)
    child.send({ type: 'test:installation', requestId })
  })

  await channel.publishAntigravityRuntime(current)
  expect((await queryInstallation()).executablePath).toBeNull()

  const exe = process.platform === 'win32' ? 'C:\\Tools\\agy.exe' : '/opt/echo-agy/agy'
  current = { epoch: 1, executablePath: exe, acpFlag: '--process-per-session', accountState: 'signed-in', accountFingerprint: 'b'.repeat(64) }
  await channel.publishAntigravityRuntime(current)
  expect(await queryInstallation()).toMatchObject({ epoch: 1, executablePath: exe, acpFlag: '--process-per-session', accountState: 'signed-in' })

  // Stale epochs must not roll the installation back, and must reject the caller.
  await expect(channel.publishAntigravityRuntime({
    ...current, epoch: 0, executablePath: '/stale/agy',
  })).rejects.toThrow()
  expect((await queryInstallation()).executablePath).toBe(exe)

  // Logout disconnects sessions on the server side and notifies retired IDs.
  current = { epoch: 2, executablePath: null, acpFlag: '--stdio', accountState: 'signed-out', reason: 'logout' }
  await channel.publishAntigravityRuntime(current)
  expect(await queryInstallation()).toMatchObject({ accountState: 'unknown', executablePath: null })
  const { readFile } = await import('node:fs/promises')
  const retired = (await readFile(retiredFile, 'utf8')).trim().split('\n')
  expect(retired.filter(id => id === 'session-a').length).toBeGreaterThanOrEqual(2)
  expect(retired.filter(id => id === 'session-b').length).toBeGreaterThanOrEqual(2)

  // Child death must reject pending updates and allow reattaching a new child.
  child.kill('SIGKILL')
  await exited
  current = { epoch: 3, executablePath: '/opt/echo-agy-next/agy', acpFlag: '--stdio', accountState: 'signed-in' }
  await channel.publishAntigravityRuntime(current)

  const nextScript = join(root, 'server-child-next.mjs')
  writeFileSync(nextScript, [
    `import { listenAntigravityRuntime, antigravityInstallation } from ${JSON.stringify(lifecycleUrl)}`,
    `const host = { disconnectDriver: async () => [] }`,
    `listenAntigravityRuntime(host, () => {})`,
    `process.on('message', msg => {`,
    `  if (msg && msg.type === 'test:installation') process.send({ type: 'test:installation:reply', requestId: msg.requestId, value: antigravityInstallation(host) })`,
    `})`,
  ].join('\n'))
  const next = fork(nextScript, [], { env: { ...process.env, ECHOFLOW_AGY_IPC: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  children.push(next)
  channel.attachAntigravityServer(next)
  const synced = await (async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const requestId = crypto.randomUUID()
      const value = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('reattach query timed out')), 5_000)
        const onMessage = (msg: { requestId?: string; value?: Record<string, unknown> }) => {
          if (msg?.requestId !== requestId) return
          clearTimeout(timer)
          next.off('message', onMessage)
          resolve(msg.value!)
        }
        next.on('message', onMessage)
        next.send({ type: 'test:installation', requestId })
      })
      if (value.executablePath === '/opt/echo-agy-next/agy') return value
      await Bun.sleep(20)
    }
    throw new Error('reattach did not synchronize the pending installation')
  })()
  expect(synced).toMatchObject({ epoch: 3, executablePath: '/opt/echo-agy-next/agy' })
}, 20_000)
