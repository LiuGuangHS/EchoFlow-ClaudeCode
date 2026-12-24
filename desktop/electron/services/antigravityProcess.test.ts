// @vitest-environment node
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  recordAntigravityOwner,
  recoverAntigravityProcesses,
  removeAntigravityDirectory,
  stopAntigravityProcess,
} from './antigravityProcess'

it('limits taskkill to a live managed Windows tree and falls back on nonzero exit', () => {
  const taskkill = vi.fn(() => ({ status: 0 }))
  const child = { pid: 234, kill: vi.fn(() => true) }
  const env = { SystemRoot: 'D:\\Windows' }
  stopAntigravityProcess(child, 'win32', env, taskkill)
  expect(taskkill).toHaveBeenCalledWith('D:\\Windows\\System32\\taskkill.exe', ['/PID', '234', '/T', '/F'],
    expect.objectContaining({ shell: false, windowsHide: true, timeout: 1500 }))
  expect(child.kill).not.toHaveBeenCalled()
  taskkill.mockReturnValueOnce({ status: 1 })
  stopAntigravityProcess(child, 'win32', env, taskkill)
  expect(child.kill.mock.calls).toEqual([['SIGKILL']])
  stopAntigravityProcess({ ...child, exitCode: 0 }, 'win32', env, taskkill)
  stopAntigravityProcess({ ...child, signalCode: 'SIGTERM' }, 'win32', env, taskkill)
  expect(taskkill).toHaveBeenCalledTimes(2)
  expect(child.kill).toHaveBeenCalledTimes(1)
})

it('bounds cleanup retries and leaves completed work successful on lasting Windows contention', async () => {
  const locked = vi.fn(async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) })
  await expect(removeAntigravityDirectory('fixture', locked)).resolves.toBeUndefined()
  expect(locked).toHaveBeenCalledTimes(4)
})

it.skipIf(process.platform === 'win32')('cancels one detached CLI without signalling a concurrent installation', async () => {
  const start = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore', detached: true, env: {},
  })
  const first = start()
  const other = start()
  try {
    await Promise.all([once(first, 'spawn'), once(other, 'spawn')])
    const stopped = once(first, 'exit')
    stopAntigravityProcess(first, process.platform, {})
    expect(await stopped).toEqual([null, 'SIGKILL'])
    expect(other.exitCode).toBeNull()
    expect(other.signalCode).toBeNull()
    expect(process.kill(other.pid!, 0)).toBe(true)
  } finally {
    await Promise.all([first, other].map(async child => {
      if (child.exitCode != null || child.signalCode != null) return
      const exit = once(child, 'exit')
      child.kill('SIGKILL')
      await exit
    }))
  }
})

it.skipIf(process.platform !== 'linux')('recovers only a dead owner’s matching ACP child, never a live, reused or other-installation PID', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-recovery-'))
  const binary = join(root, 'agy')
  const other = join(root, 'second-agy')
  const procRoot = join(root, 'proc')
  const signal = vi.fn((pid: number): true => {
    rmSync(join(procRoot, String(pid)), { recursive: true })
    return true
  })
  const fixture = (pid: number, options: { path?: string; owner?: number; reused?: boolean; parent?: number; action?: string; cwd?: string } = {}) => {
    const directory = mkdtempSync(join(root, 'echoflow-agy-'))
    const processDir = join(procRoot, String(pid))
    mkdirSync(processDir, { recursive: true })
    const stat = (start: number) => writeFileSync(join(processDir, 'stat'), [
      pid, '(agy cli)', 'S', options.parent ?? 1, pid, pid, ...Array(15).fill(0), start,
    ].join(' '))
    stat(1986)
    const path = options.path ?? binary
    symlinkSync(options.cwd ?? directory, join(processDir, 'cwd'))
    symlinkSync(path, join(processDir, 'exe'))
    writeFileSync(join(processDir, 'cmdline'), [path, 'acp', options.action ?? '--stdio', ''].join('\0'))
    recordAntigravityOwner(directory, path, pid, { procRoot, owner: options.owner ?? 500 })
    if (options.reused) stat(2300)
    return directory
  }
  try {
    writeFileSync(binary, '')
    writeFileSync(other, '')
    mkdirSync(join(procRoot, '512'), { recursive: true })
    const stale = fixture(601)
    const keep = [
      fixture(602, { path: other }), fixture(603, { owner: 512 }), fixture(604, { reused: true }),
      fixture(605, { parent: 20 }), fixture(606, { cwd: root }), fixture(607, { action: '--unrelated' }),
    ]
    const retired = fixture(608)
    rmSync(join(procRoot, '608'), { recursive: true })
    symlinkSync(keep[0]!, join(root, 'echoflow-agy-abcdef'))
    await recoverAntigravityProcesses(binary, { root, procRoot, signal })
    expect(signal.mock.calls).toEqual([[601, 'SIGTERM']])
    expect(existsSync(stale)).toBe(false)
    expect(existsSync(retired)).toBe(false)
    expect(keep.every(path => existsSync(path))).toBe(true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
