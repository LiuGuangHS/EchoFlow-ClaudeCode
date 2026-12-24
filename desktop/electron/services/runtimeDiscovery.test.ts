import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { discoverRuntimes, parseWslDistributions, probeRuntimePath, type RuntimeDiscoveryDeps } from './runtimeDiscovery'

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  killed = false
  kill() { this.killed = true; return true }
}

function makeDeps(overrides: Partial<RuntimeDiscoveryDeps> = {}) {
  const children: FakeChild[] = []
  const spawn = vi.fn<RuntimeDiscoveryDeps['spawn']>(() => {
    const child = new FakeChild()
    children.push(child)
    return child
  })
  return {
    children,
    spawn,
    deps: {
      platform: 'linux',
      env: { PATH: '/tools' },
      exists: (target: string) => ['/tools/claude', '/tools/codex'].includes(target),
      realpath: (target: string) => target,
      isFile: () => true,
      isExecutable: () => true,
      spawn,
      timeoutMs: 20,
      ...overrides,
      wslTimeoutMs: overrides.wslTimeoutMs ?? 10_000,
    } satisfies RuntimeDiscoveryDeps,
  }
}

async function finish(child: FakeChild, output: string, code = 0) {
  child.stdout.write(output)
  child.stdout.end()
  child.stderr.end()
  child.emit('close', code, null)
}

afterEach(() => vi.restoreAllMocks())

describe('runtime discovery', () => {
  it('stamps every entry of one pass with the same probe time', async () => {
    // A user reads "found" next to a version; without a shared timestamp the
    // list cannot say how fresh any of it is.
    const { deps, children } = makeDeps()
    const pending = discoverRuntimes({ probedAt: 1_700_000_000_000 }, deps)
    await Promise.resolve()
    await Promise.resolve()
    await Promise.all(children.map((child, index) => finish(child, index ? 'codex 1.2.3\n' : 'Claude Code 2.0.1\n')))
    const { installations } = await pending
    expect(installations).toHaveLength(3)
    expect(installations.map(entry => entry.probedAt)).toEqual([
      1_700_000_000_000,
      1_700_000_000_000,
      1_700_000_000_000,
    ])
  })

  it('stamps a not-found entry so an absent runtime is still dated', async () => {
    const { deps } = makeDeps({ exists: () => false })
    const { installations } = await discoverRuntimes({ probedAt: 42 }, deps)
    expect(installations.find(entry => entry.productId === 'claude-code')).toMatchObject({
      status: 'not-found',
      probedAt: 42,
    })
  })

  it('reports EchoFlow bundled separately and discovers known native CLIs with versions', async () => {
    const { deps, children } = makeDeps()
    const pending = discoverRuntimes({}, deps)
    await Promise.resolve()
    await Promise.resolve()
    expect(deps.spawn).toHaveBeenCalledTimes(2)
    await Promise.all(children.map((child, index) => finish(child, index ? 'codex 1.2.3\n' : 'Claude Code 2.0.1\n')))
    await expect(pending).resolves.toMatchObject({ installations: [
      { productId: 'echoflow-agent', source: 'bundled', status: 'available' },
      { productId: 'claude-code', source: 'current-system', path: '/tools/claude', version: '2.0.1', status: 'available' },
      { productId: 'codex', source: 'current-system', path: '/tools/codex', version: '1.2.3', status: 'available' },
    ] })
  })

  it('discovers Antigravity only when the product probe is enabled', async () => {
    const { deps, children } = makeDeps({
      exists: target => ['/tools/claude', '/tools/codex', '/tools/agy'].includes(target),
    })
    const pending = discoverRuntimes({ includeAntigravity: true }, deps)
    await Promise.resolve()
    await Promise.resolve()
    expect(deps.spawn).toHaveBeenCalledTimes(3)
    await Promise.all([
      finish(children[0]!, 'Claude Code 2.0.1\n'),
      finish(children[1]!, 'codex 1.2.3\n'),
      finish(children[2]!, 'Antigravity CLI 0.4.0\n'),
    ])
    await expect(pending).resolves.toMatchObject({ installations: [
      { productId: 'echoflow-agent', status: 'available' },
      { productId: 'claude-code', status: 'available' },
      { productId: 'codex', status: 'available' },
      { productId: 'antigravity', source: 'current-system', path: '/tools/agy', version: '0.4.0', status: 'available' },
    ] })
  })

  it('recognizes a plain agy version in the installer directory and skips relative PATH entries', async () => {
    const { deps, children } = makeDeps({
      env: { PATH: '.:/tools', HOME: '/fixture' },
      exists: target => target.endsWith('/agy'),
    })
    const discovery = discoverRuntimes({ includeAntigravity: true }, deps)
    expect(deps.spawn).toHaveBeenCalledWith('/tools/agy', ['--version'], expect.anything())
    await finish(children[0]!, '1.5.19\n')
    expect((await discovery).installations.at(-1)).toMatchObject({ status: 'available', version: '1.5.19' })
    const fallback = makeDeps({ env: { PATH: '/bin', HOME: '/fixture' }, exists: target => target === '/fixture/.local/bin/agy' })
    const second = discoverRuntimes({ includeAntigravity: true }, fallback.deps)
    expect(fallback.children).toHaveLength(1)
    await finish(fallback.children[0]!, 'agy 1.5.20')
    expect((await second).installations.at(-1)?.path).toBe('/fixture/.local/bin/agy')
  })

  it('discovers the Windows user install and reads the CLI version independently of diagnostics', async () => {
    const binary = 'D:\\Local AppData\\agy\\bin\\agy.exe'
    const { deps, children, spawn } = makeDeps({
      platform: 'win32',
      env: { Path: 'D:\\Tools', LocalAppData: 'D:\\Local AppData', USERPROFILE: 'D:\\User', GOOGLE_API_KEY: 'private' },
      exists: target => target === binary,
    })
    const pending = discoverRuntimes({ includeAntigravity: true }, deps)
    expect(children).toHaveLength(1)
    const [, , options] = spawn.mock.calls[0]!
    expect(options.env).not.toHaveProperty('GOOGLE_API_KEY')
    children[0]!.stderr.write('other package 0.0.1 failed to update\n')
    await finish(children[0]!, '\x1b[1mAntigravity CLI v1.5.20-beta.1+win.2\x1b[0m\n')
    expect((await pending).installations.at(-1)).toMatchObject({
      status: 'available', version: '1.5.20-beta.1+win.2', path: binary,
    })
  })

  it('rejects unrelated diagnostic versions and malformed agy output', async () => {
    for (const line of ['Could not load agy plugin 2.5.19', 'agy 1.5.20.4', 'agy 01.5.3']) {
      const { deps, children } = makeDeps({ exists: target => target === '/tools/agy' })
      const pending = discoverRuntimes({ includeAntigravity: true }, deps)
      await finish(children[0]!, line)
      expect((await pending).installations.at(-1)).toMatchObject({ status: 'error', error: 'invalid-version' })
    }
  })

  it('uses Windows PATH separators and executable paths when probing Windows installs', async () => {
    const { deps, children } = makeDeps({
      platform: 'win32',
      env: { Path: 'C:\\Tools;D:\\Agents' },
      exists: target => target === 'C:\\Tools\\claude.exe' || target === 'D:\\Agents\\codex.exe',
      realpath: target => target,
    })
    const pending = discoverRuntimes({}, deps)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(deps.spawn).toHaveBeenCalledWith('C:\\Tools\\claude.exe', ['--version'], expect.any(Object))
    expect(deps.spawn).toHaveBeenCalledWith('D:\\Agents\\codex.exe', ['--version'], expect.any(Object))
    await Promise.all(children.map((child, index) => finish(child, index ? 'codex 1.2.3' : 'Claude Code 2.0.1')))
    await expect(pending).resolves.toMatchObject({ installations: [
      {},
      { productId: 'claude-code', status: 'available', path: 'C:\\Tools\\claude.exe' },
      { productId: 'codex', status: 'available', path: 'D:\\Agents\\codex.exe' },
    ] })
  })

  it('keeps one failed executable probe from rejecting other discoveries', async () => {
    const { deps, children } = makeDeps()
    const pending = discoverRuntimes({}, deps)
    await Promise.resolve()
    await Promise.resolve()
    await finish(children[0]!, '', 2)
    await finish(children[1]!, 'codex 1.2.3\n')
    await expect(pending).resolves.toMatchObject({ installations: [
      { productId: 'echoflow-agent', status: 'available' },
      { productId: 'claude-code', status: 'error' },
      { productId: 'codex', status: 'available', version: '1.2.3' },
    ] })
  })

  it('kills a version probe that exceeds its timeout', async () => {
    const { deps, children } = makeDeps({ exists: () => true })
    const pending = discoverRuntimes({}, deps)
    await Promise.resolve()
    await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(children.every(child => child.killed)).toBe(true)
    await expect(pending).resolves.toMatchObject({ installations: [
      { productId: 'echoflow-agent', status: 'available' },
      { productId: 'claude-code', status: 'error' },
      { productId: 'codex', status: 'error' },
    ] })
  })

  it('rejects a relative selected path before starting a process', async () => {
    const { deps } = makeDeps()
    await expect(probeRuntimePath('codex', deps)).rejects.toThrow(/absolute/)
    expect(deps.spawn).not.toHaveBeenCalled()
  })

  it('validates the selected executable and uses only a fixed product version argument', async () => {
    const { deps, children } = makeDeps({ exists: () => true })
    const pending = probeRuntimePath('/custom/codex-cli', deps)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(deps.spawn).toHaveBeenCalledTimes(1)
    expect(deps.spawn).toHaveBeenCalledWith('/custom/codex-cli', ['--version'], expect.objectContaining({ shell: false }))
    await finish(children[0]!, 'codex 9.8.7\n')
    await expect(pending).resolves.toMatchObject({ productId: 'codex', source: 'custom-path', version: '9.8.7', status: 'available' })
  })

  it('dates a manually selected executable like a discovered one', async () => {
    // The page appends this entry to the same list, so an undated pick would be
    // the only row unable to say when it was last checked.
    const { deps, children } = makeDeps({ exists: () => true })
    const pending = probeRuntimePath('/custom/codex-cli', deps)
    await new Promise(resolve => setTimeout(resolve, 0))
    await finish(children[0]!, 'codex 9.8.7\n')
    const result = await pending
    expect(result.probedAt).toBeGreaterThan(0)
    expect(result.source).toBe('custom-path')
  })

  it('rejects an unknown executable name without running it', async () => {
    const { deps } = makeDeps({ exists: () => true })
    await expect(probeRuntimePath('/custom/agent-tool', deps)).rejects.toThrow(/Claude Code, Codex, or Antigravity/)
    expect(deps.spawn).not.toHaveBeenCalled()
  })

  it('rejects a selected directory and never executes it', async () => {
    const { deps } = makeDeps({ isFile: () => false })
    await expect(probeRuntimePath('/custom/directory', deps)).rejects.toThrow(/file/)
    expect(deps.spawn).not.toHaveBeenCalled()
  })
})

it('reports malformed version output without exposing command output', async () => {
  const { deps, children } = makeDeps()
  const pending = discoverRuntimes({}, deps)
  await new Promise(resolve => setTimeout(resolve, 0))
  for (const child of children) await finish(child, 'provider-token=secret-value')
  const result = await pending
  expect(result.installations[1]).toMatchObject({ status: 'error', error: 'invalid-version' })
  expect(JSON.stringify(result)).not.toContain('secret-value')
})

it('kills a probe that emits more than the bounded output limit', async () => {
  const { deps, children } = makeDeps({ exists: () => true })
  const pending = discoverRuntimes({}, deps)
  await new Promise(resolve => setTimeout(resolve, 0))
  children[0]!.stdout.write('x'.repeat(20_000))
  expect(children[0]!.killed).toBe(true)
  children[0]!.emit('close', null, 'SIGTERM')
  children[1]!.kill()
  children[1]!.emit('close', null, 'SIGTERM')
  await expect(pending).resolves.toMatchObject({ installations: [
    { productId: 'echoflow-agent', status: 'available' },
    { productId: 'claude-code', status: 'error', error: 'probe-failed' },
    { productId: 'codex', status: 'error', error: 'probe-failed' },
  ] })
})

it('rejects control characters and non-executable selected paths before spawning', async () => {
  const { deps } = makeDeps()
  await expect(probeRuntimePath(`/tmp/codex\n`, deps)).rejects.toThrow(/invalid/)
  const nonExecutable = makeDeps({ isExecutable: () => false })
  await expect(probeRuntimePath('/tmp/codex', nonExecutable.deps)).rejects.toThrow(/executable/)
  expect(nonExecutable.deps.spawn).not.toHaveBeenCalled()
})

describe('WSL runtime discovery', () => {
  it.skipIf(process.platform === 'win32')('runs the actual non-login discovery script against a WSL user install outside PATH', async () => {
    const fixture = mkdtempSync(join(tmpdir(), 'agy wsl-'))
    const bin = join(fixture, '.local/bin')
    mkdirSync(bin, { recursive: true })
    const installed = join(bin, 'agy')
    writeFileSync(installed, '#!/bin/sh\nprintf "agy 1.5.21\\n"\n', { mode: 0o700 })
    const spawn: RuntimeDiscoveryDeps['spawn'] = (_command, args) => {
      const child = new FakeChild()
      const output = args[0] === '--list'
        ? 'Ubuntu-24.04\r\n'
        : execFileSync('/bin/sh', ['-c', args.at(-1)!], {
            env: { HOME: fixture, PATH: '/usr/bin:/bin' }, cwd: fixture, encoding: 'utf8',
          })
      queueMicrotask(() => {
        child.stderr.write('Diagnostic\n')
        void finish(child, output)
      })
      return child
    }
    try {
      const { deps } = makeDeps({ platform: 'win32', exists: () => false, spawn })
      const result = await discoverRuntimes({ includeWsl: true, includeAntigravity: true }, deps)
      expect(result.installations.filter(entry => entry.productId === 'antigravity' && entry.source === 'wsl')).toEqual([
        expect.objectContaining({ distribution: 'Ubuntu-24.04', status: 'available', version: '1.5.21', path: installed }),
      ])
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  })

  it('rejects invalid WSL agy paths independently from other detected tools', async () => {
    const spawn: RuntimeDiscoveryDeps['spawn'] = (_command, args) => {
      const child = new FakeChild()
      const output = args[0] === '--list' ? 'Debian\n' : 'agy\t./agy\t1.5.20\ncodex\t/bin/codex\tcodex 1.0.0\n'
      queueMicrotask(() => { void finish(child, output) })
      return child
    }
    const { deps } = makeDeps({ platform: 'win32', exists: () => false, spawn })
    const result = await discoverRuntimes({ includeWsl: true, includeAntigravity: true }, deps)
    const wsl = result.installations.filter(entry => entry.source === 'wsl')
    expect(wsl.find(entry => entry.productId === 'antigravity')?.status).toBe('error')
    expect(wsl.find(entry => entry.productId === 'codex')?.status).toBe('available')
  })

  it('does not run WSL commands outside Windows', async () => {
    const { deps } = makeDeps({ platform: 'linux', exists: () => false })
    const { installations } = await discoverRuntimes({ includeWsl: true }, deps)
    expect(installations).toEqual(expect.arrayContaining([
      expect.objectContaining({ productId: 'wsl', source: 'wsl', status: 'not-applicable' }),
    ]))
    expect(deps.spawn).not.toHaveBeenCalled()
  })

  it('decodes WSL UTF-16 output and probes each distro with fixed argv', async () => {
    const children: FakeChild[] = []
    const spawn = vi.fn((_command: string, _args: string[]) => {
      const child = new FakeChild()
      children.push(child)
      return child
    })
    const deps = makeDeps({ platform: 'win32', env: { PATH: 'C:\\Windows\\System32' }, exists: () => false, spawn }).deps
    const pending = discoverRuntimes({ includeWsl: true }, deps)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(spawn.mock.calls[0]?.[0]).toBe('wsl.exe')
    children[0]!.stdout.write(Buffer.from('Ubuntu\r\nDebian\r\n', 'utf16le'))
    children[0]!.stdout.end()
    children[0]!.stderr.end()
    children[0]!.emit('close', 0, null)
    await new Promise(resolve => setTimeout(resolve, 0))
    const distroCalls = spawn.mock.calls.slice(1)
    expect(distroCalls.length).toBe(2)
    expect(distroCalls).toEqual(expect.arrayContaining([
      ['wsl.exe', ['-d', 'Ubuntu', '--exec', 'sh', '-c', expect.any(String)], expect.any(Object)],
      ['wsl.exe', ['-d', 'Debian', '--exec', 'sh', '-c', expect.any(String)], expect.any(Object)],
    ]))
    expect(JSON.stringify(distroCalls)).not.toContain('Ubuntu;')
    expect(distroCalls.every(call => call[1]?.includes('--exec'))).toBe(true)
    for (const child of children.slice(1)) {
      child.stdout.write('')
      child.stdout.end()
      child.stderr.end()
      child.emit('close', 0, null)
    }
    // `objectContaining` per entry: entries now carry a probe timestamp, and
    // `toMatchObject` would treat that extra key as a mismatch.
    const { installations } = await pending
    expect(installations).toEqual(expect.arrayContaining([
      expect.objectContaining({ productId: 'claude-code', source: 'wsl', distribution: 'Ubuntu', status: 'not-found' }),
      expect.objectContaining({ productId: 'codex', source: 'wsl', distribution: 'Ubuntu', status: 'not-found' }),
      expect.objectContaining({ productId: 'claude-code', source: 'wsl', distribution: 'Debian', status: 'not-found' }),
      expect.objectContaining({ productId: 'codex', source: 'wsl', distribution: 'Debian', status: 'not-found' }),
    ]))
  })

  it('decodes UTF-16 WSL distro lists, including BOMs and empty output', () => {
    expect(parseWslDistributions(Buffer.from('\uFEFFUbuntu\r\nDebian\r\n', 'utf16le'))).toEqual(['Ubuntu', 'Debian'])
    expect(parseWslDistributions(Buffer.alloc(0))).toEqual([])
  })

  it('rejects distro names that could be interpreted as command options or shell syntax', () => {
    expect(parseWslDistributions(Buffer.from('-e\nUbuntu; touch /tmp/pwned\nUbuntu\n', 'utf16le'))).toEqual(['Ubuntu'])
  })
})

it('reports WSL unavailable or empty without suppressing native discoveries', async () => {
  for (const mode of ['missing', 'empty'] as const) {
    const children: FakeChild[] = []
    const spawn = vi.fn(() => {
      const child = new FakeChild()
      children.push(child)
      if (mode === 'missing') queueMicrotask(() => child.emit('error', new Error('not found')))
      else if (children.length === 1) queueMicrotask(() => {
        child.stdout.end()
        child.stderr.end()
        child.emit('close', 0, null)
      })
      return child
    })
    const { deps } = makeDeps({ platform: 'win32', env: { PATH: 'C:\\Windows\\System32' }, exists: () => false, spawn })
    await expect(discoverRuntimes({ includeWsl: true }, deps)).resolves.toMatchObject({
      installations: [
        { productId: 'echoflow-agent', status: 'available' },
        { productId: 'claude-code', status: 'not-found' },
        { productId: 'codex', status: 'not-found' },
        { productId: 'wsl', status: mode === 'missing' ? 'error' : 'not-found' },
      ],
    })
  }
})
