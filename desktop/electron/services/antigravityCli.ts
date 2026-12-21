import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable, Writable } from 'node:stream'
import { AGENT_METHODS, PROTOCOL_VERSION, RequestError, client, ndJsonStream } from '@agentclientprotocol/sdk'
import type { AntigravityRequest, AntigravityResult } from '../../src/lib/desktopHost/types'
import { findAntigravityExecutable, probeAntigravityVersion } from './runtimeDiscovery'
import { killSidecar } from './sidecarManager'

const CALLBACK = 'https://antigravity.google/oauth-callback'
const MANIFEST_ROOT = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
const LOGIN_TTL = 5 * 60_000
const VERSION_TTL = 20 * 60_000
const environmentKeys = new Set([
  'HOME', 'USERPROFILE', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'TMPDIR', 'TEMP', 'TMP', 'LANG',
  'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'COMSPEC', 'WINDIR', 'PATHEXT', 'PROGRAMFILES',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS', 'GEMINI_HOME', 'AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
  'ALL_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
])

type Failure = Extract<AntigravityResult, { state: 'error' }>
function failure(reason: Failure['reason']): Failure {
  return { state: 'error', reason }
}

type CliOptions = {
  openExternal(url: string): Promise<void>
  fetchManifest(url: string, signal: AbortSignal): Promise<Response>
  appVersion: string
  resolveExecutable?: () => string | null
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}

function loginUrl(value: string): URL | null {
  if (value.length > 16_384 || /\s/.test(value) || !URL.canParse(value)) return null
  const url = new URL(value)
  const params = url.searchParams
  const state = params.get('state')
  if (url.origin !== 'https://accounts.google.com' || url.username || url.password || url.hash ||
      !['/o/oauth2/auth', '/o/oauth2/v2/auth'].includes(url.pathname) ||
      !state || state.length > 512 || /\s/.test(state) || params.get('response_type') !== 'code' ||
      params.get('redirect_uri') !== CALLBACK ||
      ['redirect_uri', 'state', 'response_type'].some(key => params.getAll(key).length !== 1)) return null
  return url
}

function loginCode(input: string, state: string): string | null {
  const text = input.trim()
  const valid = /^[a-zA-Z0-9._~+/%=-]{1,2048}$/
  if (valid.test(text)) return text
  if (!URL.canParse(text) || /\s/.test(text)) return null
  const url = new URL(text)
  const params = url.searchParams
  const code = params.get('code')
  if (url.origin + url.pathname !== CALLBACK || url.username || url.password || url.hash || params.has('error') ||
      params.getAll('state').length !== 1 || params.get('state') !== state || params.getAll('code').length !== 1) return null
  return code && valid.test(code) ? code : null
}

function accountLabel(result: unknown): string | undefined {
  const record = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : undefined
  const session = record(result)
  const meta = record(record(session?._meta)?.antigravity)
  const account = record(session?.account) ?? record(meta?.account) ?? record(meta?.user)
  for (const value of [account?.email, account?.displayName, account?.name]) {
    if (typeof value === 'string' && value.trim() && value.length <= 254 && !/[\u0000-\u001f\u007f]/.test(value)) return value.trim()
  }
}

// Only management commands run here. Model turns are owned by the server runtime.
function startProcess(binary: string, args: string[], source: NodeJS.ProcessEnv, timeoutMs: number) {
  const cwd = mkdtempSync(join(tmpdir(), 'echoflow-agy-'))
  const env = Object.fromEntries(Object.entries(source).filter(([key]) => environmentKeys.has(key.toUpperCase())))
  let child: ChildProcessWithoutNullStreams
  const cleanup = () => rm(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
  try {
    child = spawn(binary, args, { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32' })
  } catch (error) {
    void cleanup()
    throw error
  }
  let timedOut = false
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    if (process.platform !== 'win32' && child.pid) {
      try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    } else if (child.exitCode === null && child.signalCode === null) {
      killSidecar(child, true)
    }
  }
  const expire = () => {
    timedOut = true
    stop()
  }
  let timer = setTimeout(expire, timeoutMs)
  const exited = new Promise<number | null>(resolve => {
    child.once('error', stop)
    child.once('close', code => {
      clearTimeout(timer)
      stopped = true
      void cleanup()
      resolve(code)
    })
  })
  child.stdin.on('error', stop)
  child.stdout.on('error', stop)
  child.stderr.on('error', stop)
  child.stderr.resume()
  let bytes = 0
  child.stdout.on('data', chunk => {
    bytes += chunk.length
    if (bytes > 4 * 1024 * 1024) stop()
  })
  return {
    child, cwd, exited, stop,
    get timedOut() { return timedOut },
    resetTimeout(ms: number) {
      clearTimeout(timer)
      if (!stopped) timer = setTimeout(expire, ms)
    },
  }
}

type CliProcess = ReturnType<typeof startProcess>
type LoginAttempt = { id: string; process: CliProcess; state?: string; expiresAt?: number }

async function inspectAccount(proc: CliProcess, appVersion: string, logout: boolean): Promise<AntigravityResult> {
  const output = Writable.toWeb(proc.child.stdin)
  const input = Readable.toWeb(proc.child.stdout) as ReadableStream<Uint8Array>
  const connection = client({ name: 'echoflow-code' }).connect(ndJsonStream(output, input))
  try {
    const hello = await connection.agent.request(AGENT_METHODS.initialize, {
      protocolVersion: PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'echoflow-code', version: appVersion },
    })
    if (hello.protocolVersion !== PROTOCOL_VERSION) return failure('unsupported')
    const canLogout = Boolean(hello.agentCapabilities?.auth?.logout)
    if (logout) {
      if (!canLogout) return failure('unsupported')
      await connection.agent.request(AGENT_METHODS.logout, {})
      return { state: 'signed-out' }
    }
    // An authenticated CLI can advertise login methods too. Only session/new confirms readiness.
    const result = await connection.agent.request(AGENT_METHODS.session_new, { cwd: proc.cwd, mcpServers: [] })
    if (typeof result.sessionId !== 'string' || !result.sessionId) return failure('authFailed')
    if (hello.agentCapabilities?.sessionCapabilities?.close) {
      await connection.agent.request(AGENT_METHODS.session_close, { sessionId: result.sessionId })
    }
    return { state: 'signed-in', account: accountLabel(result), canLogout }
  } catch (error) {
    if (error instanceof RequestError && (error.code === -32000 ||
        (error.code === -32603 && error.message.startsWith('No browser is available here')))) return { state: 'signed-out' }
    return failure(proc.timedOut ? 'timeout' : 'authFailed')
  } finally {
    connection.close()
  }
}

function manifestUrl(): string | null {
  const { platform, arch } = process
  if (!['linux', 'darwin', 'win32'].includes(platform) || !['arm64', 'x64'].includes(arch)) return null
  const os = platform === 'win32' ? 'windows' : platform
  const cpu = arch === 'x64' ? 'amd64' : 'arm64'
  const musl = platform === 'linux' && existsSync(arch === 'x64' ? '/lib/ld-musl-x86_64.so.1' : '/lib/ld-musl-aarch64.so.1')
  return `${MANIFEST_ROOT}/${os}_${cpu}${musl ? '_musl' : ''}.json`
}

export class AntigravityCli {
  private login?: LoginAttempt
  private probe?: CliProcess
  private mutation?: CliProcess
  private updating = false
  private latest?: { version: string; expiresAt: number }
  private checking?: Promise<string>
  private disposed = false

  constructor(private readonly options: CliOptions) {}

  private start(binary: string, args: string[], timeout: number) {
    return startProcess(binary, args, this.options.env ?? process.env, this.options.timeoutMs ?? timeout)
  }

  private cancelProbe() {
    this.probe?.stop()
    this.probe = undefined
  }

  private async account(binary: string, logout = false): Promise<AntigravityResult> {
    this.cancelProbe()
    const proc = this.start(binary, ['acp', '--stdio'], 15_000)
    if (logout) this.mutation = proc
    else this.probe = proc
    try {
      const result = await inspectAccount(proc, this.options.appVersion, logout)
      if (this.disposed || (!logout && this.probe !== proc)) return { state: 'cancelled' }
      return result
    } finally {
      if (this.probe === proc) this.probe = undefined
      if (this.mutation === proc) this.mutation = undefined
      proc.stop()
    }
  }

  cancelLogin(attemptId?: string) {
    if (!this.login || (attemptId && attemptId !== this.login.id)) return
    this.login.process.stop()
    this.login = undefined
  }

  dispose() {
    this.disposed = true
    this.cancelLogin()
    this.mutation?.stop()
    this.cancelProbe()
  }

  private async beginLogin(binary: string, id: string): Promise<AntigravityResult> {
    this.cancelLogin()
    this.cancelProbe()
    const proc = this.start(binary, ['acp', '--login'], 30_000)
    const login: LoginAttempt = { id, process: proc }
    this.login = login
    try {
      const lines = createInterface({ input: proc.child.stdout, crlfDelay: Infinity })
      for await (const line of lines) {
        if (this.login !== login) return { state: 'cancelled' }
        const url = loginUrl(line.trim())
        if (!url) continue
        login.state = url.searchParams.get('state')!
        await this.options.openExternal(url.href)
        if (this.login !== login) return { state: 'cancelled' }
        login.expiresAt = Date.now() + LOGIN_TTL
        proc.resetTimeout(LOGIN_TTL)
        void proc.exited.then(() => {
          if (this.login === login) this.login = undefined
        })
        return { state: 'awaiting-code', expiresAt: login.expiresAt }
      }
      if (this.login !== login) return { state: 'cancelled' }
      return failure(proc.timedOut ? 'timeout' : 'authFailed')
    } finally {
      if (!login.expiresAt && this.login === login) this.cancelLogin(id)
    }
  }

  private async submit(binary: string, id: string, input: string): Promise<AntigravityResult> {
    const login = this.login
    if (login?.id !== id || !login.state || !login.expiresAt || login.expiresAt <= Date.now()) return failure('expired')
    const code = loginCode(input, login.state)
    if (!code) return failure('invalidCode')
    const proc = login.process
    this.login = undefined
    this.mutation = proc
    try {
      proc.resetTimeout(this.options.timeoutMs ?? 30_000)
      proc.child.stdin.end(code + '\n')
      if (await proc.exited !== 0) return failure(proc.timedOut ? 'timeout' : 'authFailed')
      if (this.disposed) return { state: 'cancelled' }
      return await this.account(binary)
    } finally {
      this.mutation = undefined
    }
  }

  private async check(binary: string): Promise<AntigravityResult> {
    const url = manifestUrl()
    if (!url) return failure('unsupported')
    const installed = await probeAntigravityVersion(binary)
    if (!installed.version) return failure('checkFailed')
    if (!this.latest || this.latest.expiresAt <= Date.now()) {
      this.checking ??= this.options.fetchManifest(url, AbortSignal.timeout(10_000)).then(async response => {
        if (!response.ok) throw new Error('Manifest unavailable')
        const data = await response.json()
        if (typeof data?.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(data.version)) throw new Error('Invalid version')
        return data.version as string
      }).finally(() => { this.checking = undefined })
      this.latest = { version: await this.checking, expiresAt: Date.now() + VERSION_TTL }
    }
    const version = this.latest.version
    return newer(version, installed.version)
      ? { state: 'available', version }
      : { state: 'current', version: installed.version }
  }

  private async update(binary: string, target: string): Promise<AntigravityResult> {
    this.updating = true
    this.cancelProbe()
    try {
      const before = await probeAntigravityVersion(binary)
      if (this.disposed) return { state: 'cancelled' }
      if (!before.version) return failure('checkFailed')
      if (!newer(target, before.version)) return { state: 'current', version: before.version }
      const proc = this.start(binary, ['update'], 180_000)
      this.mutation = proc
      proc.child.stdin.end()
      if (await proc.exited !== 0) return failure(proc.timedOut ? 'timeout' : 'updateFailed')
      // An update may replace the symlink with one pointing at a new installation.
      const path = (this.options.resolveExecutable ?? findAntigravityExecutable)()
      if (!path) return failure('missing')
      const current = await probeAntigravityVersion(path)
      if (!current.version || newer(target, current.version)) return failure('updateFailed')
      return { state: 'updated', version: current.version }
    } finally {
      this.updating = false
      this.mutation = undefined
    }
  }

  async run(request: AntigravityRequest): Promise<AntigravityResult> {
    if (this.disposed) return { state: 'cancelled' }
    if (request.action === 'cancel') {
      this.cancelLogin(request.attemptId)
      return { state: 'cancelled' }
    }
    if (this.updating || this.mutation || (this.login && request.action !== 'login' && request.action !== 'submit')) return failure('busy')
    const binary = (this.options.resolveExecutable ?? findAntigravityExecutable)()
    if (!binary) return failure('missing')
    try {
      switch (request.action) {
        case 'inspect': return await this.account(binary)
        case 'logout': return await this.account(binary, true)
        case 'login': return await this.beginLogin(binary, request.attemptId)
        case 'submit': return await this.submit(binary, request.attemptId, request.code)
        case 'check': return await this.check(binary)
        case 'update': {
          if (!this.latest || this.latest.expiresAt <= Date.now()) return failure('checkFailed')
          return await this.update(binary, this.latest.version)
        }
      }
    } catch {
      // CLI output and OAuth details stay out of IPC errors and renderer logs.
      if (request.action === 'check') return failure('checkFailed')
      if (request.action === 'update') return failure('updateFailed')
      return failure('authFailed')
    }
  }
}

function newer(candidate: string, installed: string): boolean {
  // The manifest contains stable releases only. Ignore build metadata, but upgrade a matching prerelease.
  const [release = ''] = installed.split('+')
  const [core = '', prerelease] = release.split('-')
  const order = candidate.localeCompare(core, 'en', { numeric: true })
  return order > 0 || (order === 0 && Boolean(prerelease))
}
