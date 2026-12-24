import { spawn as spawnProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import type { Readable } from 'node:stream'
import fs from 'node:fs'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { stopAntigravityProcess } from './antigravityProcess'

import type { RuntimeDiscoveryResult, RuntimeInstallation, RuntimeProductId } from '../../src/lib/desktopHost/types'
export type { RuntimeDiscoveryResult, RuntimeInstallation, RuntimeProductId } from '../../src/lib/desktopHost/types'
export type RuntimeSource = 'bundled' | 'current-system' | 'custom-path' | 'wsl'
export type RuntimeInstallationStatus = 'available' | 'not-found' | 'error' | 'not-applicable'

type ProbeChild = EventEmitter & { stdout: Readable | null; stderr: Readable | null; kill(): boolean }
type SpawnOptions = { shell: false; windowsHide: true; detached?: boolean; stdio: ['ignore', 'pipe', 'pipe']; env: NodeJS.ProcessEnv }

export type RuntimeDiscoveryDeps = {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  exists(target: string): boolean
  realpath(target: string): string
  isFile(target: string): boolean
  isExecutable(target: string): boolean
  spawn(command: string, args: string[], options: SpawnOptions): ProbeChild
  timeoutMs: number
  wslTimeoutMs: number
}

const MAX_OUTPUT_BYTES = 16_384
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/
const PRODUCTS: Array<{ id: Exclude<RuntimeProductId, 'echoflow-agent' | 'wsl'>; command: string }> = [
  { id: 'claude-code', command: 'claude' },
  { id: 'codex', command: 'codex' },
]
const ANTIGRAVITY_PRODUCT = { id: 'antigravity', command: 'agy' } as const

function productsFor(includeAntigravity: boolean) {
  return includeAntigravity ? [...PRODUCTS, ANTIGRAVITY_PRODUCT] : PRODUCTS
}

const defaultDeps: RuntimeDiscoveryDeps = {
  platform: process.platform,
  env: process.env,
  exists: fs.existsSync,
  realpath: target => fs.realpathSync.native(target),
  isFile: target => fs.statSync(target).isFile(),
  isExecutable: target => process.platform === 'win32' || (fs.accessSync(target, fs.constants.X_OK), true),
  spawn: (command, args, options) => spawnProcess(command, args, options) as unknown as ProbeChild,
  timeoutMs: 5000,
  wslTimeoutMs: 10_000,
}

function executableName(command: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? `${command}.exe` : command
}

function pathEntries(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path')
  return (pathKey ? env[pathKey] : undefined)?.split(platform === 'win32' ? ';' : ':').filter(Boolean) ?? []
}

function windowsVariable(env: NodeJS.ProcessEnv, name: string) {
  return Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1]
}

function findExecutable(command: string, deps: RuntimeDiscoveryDeps): string | null {
  const name = executableName(command, deps.platform)
  const pathApi = deps.platform === 'win32' ? path.win32 : path
  const directories = pathEntries(deps.env, deps.platform)
  if (command === ANTIGRAVITY_PRODUCT.command) {
    const home = deps.platform === 'win32' ? windowsVariable(deps.env, 'USERPROFILE') : deps.env.HOME
    if (home) directories.push(pathApi.join(home, '.local', 'bin'))
    const local = deps.platform === 'win32' && windowsVariable(deps.env, 'LOCALAPPDATA')
    if (local) directories.push(pathApi.join(local, 'agy', 'bin'))
  }
  for (const entry of directories) {
    const directory = deps.platform === 'win32' ? entry.trim().replace(/^"(.+)"$/, '$1') : entry
    if (!pathApi.isAbsolute(directory) || CONTROL_CHARACTERS.test(directory)) continue
    const candidate = pathApi.resolve(directory, name)
    try {
      if (deps.exists(candidate) && deps.isFile(candidate) && deps.isExecutable(candidate)) return deps.realpath(candidate)
    } catch {
      // A bad PATH entry must not prevent checking later entries.
    }
  }
  return null
}

const AGY_VERSION = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i

function parseAntigravityVersion(output: string): string | null {
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    const version = line.trim()
      .replace(/^(?:antigravity(?: cli)?|agy)(?: version)?[: ]+\s*/i, '')
      .replace(/^v/i, '')
      .replace(/\s+\([^)]*\)$/, '')
    if (version.length <= 128 && AGY_VERSION.test(version)) return version
  }
  return null
}

function parseVersion(output: string, productId: RuntimeProductId): string | null {
  if (productId === 'antigravity') return parseAntigravityVersion(output)
  const text = output.trim()
  const version = text.match(/\bv?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)\b/)
  if (!version) return null
  if (productId === 'codex' && !/\bcodex\b/i.test(text)) return null
  return version[1] ?? null
}

function safeProbeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path')
  const result: NodeJS.ProcessEnv = pathKey && env[pathKey] ? { PATH: env[pathKey] } : {}
  for (const key of ['SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'LANG']) {
    if (env[key]) result[key] = env[key]
  }
  return result
}

function runVersionProbe(
  productId: Exclude<RuntimeProductId, 'echoflow-agent' | 'wsl'>,
  executable: string,
  deps: RuntimeDiscoveryDeps,
  probedAt: number,
  signal?: AbortSignal,
): Promise<RuntimeInstallation> {
  return new Promise(resolve => {
    const interrupted = { productId, source: 'current-system', path: executable, status: 'error', error: 'probe-timeout', probedAt } as const
    if (signal?.aborted) {
      resolve(interrupted)
      return
    }
    let child: ProbeChild
    try {
      child = deps.spawn(executable, ['--version'], {
        shell: false,
        windowsHide: true,
        ...(productId === 'antigravity' && { detached: deps.platform !== 'win32' }),
        stdio: ['ignore', 'pipe', 'pipe'],
        env: safeProbeEnv(deps.env),
      })
    } catch {
      resolve({ productId, source: 'current-system', path: executable, status: 'error', error: 'probe-failed', probedAt })
      return
    }

    const stop = () => productId === 'antigravity'
      ? stopAntigravityProcess(child, deps.platform, deps.env)
      : child.kill()
    let output = ''
    let diagnostics = ''
    let outputBytes = 0
    let settled = false
    const finish = (result: RuntimeInstallation) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', interrupt)
      resolve(result)
    }
    const collect = (chunk: Buffer | string, stderr = false) => {
      if (settled) return
      const text = String(chunk)
      outputBytes += Buffer.byteLength(text)
      if (outputBytes > MAX_OUTPUT_BYTES) {
        stop()
        finish({ productId, source: 'current-system', path: executable, status: 'error', error: 'probe-failed', probedAt })
        return
      }
      if (stderr) diagnostics += text
      else output += text
    }
    const interrupt = () => {
      stop()
      finish(interrupted)
    }
    const timer = setTimeout(interrupt, deps.timeoutMs)
    signal?.addEventListener('abort', interrupt, { once: true })

    child.stdout?.on('data', collect)
    child.stderr?.on('data', chunk => collect(chunk, true))
    child.on('error', () => finish({ productId, source: 'current-system', path: executable, status: 'error', error: 'probe-failed', probedAt }))
    child.on('close', code => {
      if (code !== 0) {
        finish({ productId, source: 'current-system', path: executable, status: 'error', error: 'probe-failed', probedAt })
        return
      }
      const version = parseVersion(output, productId) ?? parseVersion(diagnostics, productId)
      finish(version
        ? { productId, source: 'current-system', path: executable, version, status: 'available', probedAt }
        : { productId, source: 'current-system', path: executable, status: 'error', error: 'invalid-version', probedAt })
    })
  })
}

function validatePath(selectedPath: string, deps: RuntimeDiscoveryDeps): string {
  if (!selectedPath || CONTROL_CHARACTERS.test(selectedPath)) throw new Error('Runtime path is invalid')
  const pathApi = deps.platform === 'win32' ? path.win32 : path
  if (!pathApi.isAbsolute(selectedPath)) throw new Error('Runtime path must be absolute')
  let resolved: string
  try {
    resolved = deps.realpath(selectedPath)
    if (!deps.isFile(resolved)) throw new Error('Runtime path must be a file')
    if (deps.platform === 'win32' && path.win32.extname(resolved).toLowerCase() !== '.exe') throw new Error('Runtime path must be an .exe file on Windows')
    if (!deps.isExecutable(resolved)) throw new Error('Runtime path is not executable')
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Runtime path')) throw error
    throw new Error('Runtime path is unavailable')
  }
  return resolved
}

export async function probeRuntimePath(
  selectedPath: string,
  deps: RuntimeDiscoveryDeps = defaultDeps,
): Promise<RuntimeInstallation> {
  const executable = validatePath(selectedPath, deps)
  const pathApi = deps.platform === 'win32' ? path.win32 : path
  const name = pathApi.basename(executable).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase()
  const product = productsFor(true).find(({ command }) => name === command || name.startsWith(command + '-'))
  if (!product) throw new Error('Choose a Claude Code, Codex, or Antigravity executable')
  const result = await runVersionProbe(product.id, executable, deps, Date.now())
  return { ...result, source: 'custom-path' }
}

export function findAntigravityExecutable(env: NodeJS.ProcessEnv = process.env): string | null {
  return findExecutable(ANTIGRAVITY_PRODUCT.command, { ...defaultDeps, env })
}

export function probeAntigravityVersion(executable: string, env: NodeJS.ProcessEnv = process.env, signal?: AbortSignal): Promise<RuntimeInstallation> {
  return runVersionProbe('antigravity', executable, { ...defaultDeps, env }, Date.now(), signal)
}

export async function discoverRuntimes(
  options: { includeWsl?: boolean; includeAntigravity?: boolean; bundledVersion?: string; probedAt?: number } = {},
  deps: RuntimeDiscoveryDeps = defaultDeps,
): Promise<RuntimeDiscoveryResult> {
  // Stamped by the caller so one discovery pass reports a single, consistent
  // time across every entry rather than time skewing per probe.
  const probedAt = options.probedAt ?? Date.now()
  const installations: RuntimeInstallation[] = [
    { productId: 'echoflow-agent', source: 'bundled', status: 'available', probedAt, ...(options.bundledVersion ? { version: options.bundledVersion } : {}) },
  ]
  const products = productsFor(options.includeAntigravity === true)
  const discovered = await Promise.all(products.map(async product => {
    const executable = findExecutable(product.command, deps)
    return executable
      ? runVersionProbe(product.id, executable, deps, probedAt)
      : { productId: product.id, source: 'current-system' as const, status: 'not-found' as const, probedAt }
  }))
  installations.push(...discovered)
  if (options.includeWsl) installations.push(...await discoverWsl(deps, probedAt, options.includeAntigravity === true))
  return { installations }
}


function decodeWslOutput(bytes: Buffer): string {
  return bytes.includes(0) ? bytes.toString('utf16le') : bytes.toString('utf8')
}

export function parseWslDistributions(output: Buffer): string[] {
  const names = decodeWslOutput(output).replace(/^\uFEFF/, '').split(/\r?\n/).map(name => name.trim()).filter(Boolean)
  return [...new Set(names.filter(name => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)))]
}

function runWslCommand(args: string[], deps: RuntimeDiscoveryDeps): Promise<{ code: number | null; output: Buffer; error: boolean }> {
  return new Promise(resolve => {
    let child: ProbeChild
    try {
      const root = windowsVariable(deps.env, 'SYSTEMROOT')
      const wsl = root && path.win32.isAbsolute(root) ? path.win32.join(root, 'System32', 'wsl.exe') : 'wsl.exe'
      child = deps.spawn(wsl, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: safeProbeEnv(deps.env),
      })
    } catch {
      resolve({ code: null, output: Buffer.alloc(0), error: true })
      return
    }
    const chunks: Buffer[] = []
    let bytes = 0
    let settled = false
    const finish = (code: number | null, error: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, output: Buffer.concat(chunks), error })
    }
    const collect = (chunk: Buffer | string, stderr = false) => {
      if (settled) return
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytes += data.length
      if (bytes > MAX_OUTPUT_BYTES) {
        child.kill()
        finish(null, true)
        return
      }
      if (!stderr) chunks.push(data)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(null, true)
    }, deps.wslTimeoutMs)
    child.stdout?.on('data', collect)
    child.stderr?.on('data', chunk => collect(chunk, true))
    child.on('error', () => finish(null, true))
    child.on('close', code => finish(code, false))
  })
}

async function discoverWsl(deps: RuntimeDiscoveryDeps, probedAt: number, includeAntigravity: boolean): Promise<RuntimeInstallation[]> {
  if (deps.platform !== 'win32') return [{ productId: 'wsl', source: 'wsl', status: 'not-applicable', probedAt }]
  const list = await runWslCommand(['--list', '--quiet'], deps)
  if (list.error || list.code !== 0) return [{ productId: 'wsl', source: 'wsl', status: 'error', error: 'probe-failed', probedAt }]
  const distributions = parseWslDistributions(list.output)
  if (!distributions.length) return [{ productId: 'wsl', source: 'wsl', status: 'not-found', probedAt }]
  const products = productsFor(includeAntigravity)
  // WSL --exec does not load login shell rc files. The official user install
  // may exist even when command -v cannot see it. Only fixed tool names enter sh.
  const script = [
    'for tool in ' + products.map(product => product.command).join(' ') + '; do',
    '  p=$(command -v "$tool" 2>/dev/null)',
    '  if [ "$tool" = agy ] && [ ! -x "$p" ] && [ -n "$HOME" ]; then p="$HOME/.local/bin/agy"; fi',
    '  case "$p" in /*) [ -f "$p" ] && [ -x "$p" ] || continue ;; *) continue ;; esac',
    // Bound command substitution in the distro too. The sentinel preserves a
    // nonzero exit status even though POSIX sh returns the status of head.
    '  v=$({ "$p" --version 2>/dev/null && printf "#ok"; } | head -c 16384)',
    '  case "$v" in *"#ok") v=${v%#ok} ;; *) v= ;; esac',
    '  printf "%s\\t%s\\t%s\\n" "$tool" "$p" "$(printf "%s" "$v" | head -n 1)"',
    'done',
  ].join('\n')
  const results = await Promise.all(distributions.map(async distribution => {
    const response = await runWslCommand(['-d', distribution, '--exec', 'sh', '-c', script], deps)
    if (response.error || response.code !== 0) {
      return products.map(product => ({ productId: product.id, source: 'wsl' as const, distribution, status: 'error' as const, error: 'probe-failed' as const, probedAt }))
    }
    const lines = decodeWslOutput(response.output).split(/\r?\n/)
    return products.map(product => {
      const line = lines.find(entry => entry.startsWith(`${product.command}\t`))
      if (!line) return { productId: product.id, source: 'wsl' as const, distribution, status: 'not-found' as const, probedAt }
      const [, runtimePath, versionText] = line.split('\t')
      const version = versionText ? parseVersion(versionText, product.id) : null
      return version && runtimePath && path.posix.isAbsolute(runtimePath) && !CONTROL_CHARACTERS.test(runtimePath)
        ? { productId: product.id, source: 'wsl' as const, distribution, path: runtimePath, version, status: 'available' as const, probedAt }
        : { productId: product.id, source: 'wsl' as const, distribution, status: 'error' as const, error: 'invalid-version' as const, probedAt }
    })
  }))
  return results.flat()
}
