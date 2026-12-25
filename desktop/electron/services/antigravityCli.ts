import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable, Writable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import { AGENT_METHODS, PROTOCOL_VERSION, RequestError, client, ndJsonStream } from '@agentclientprotocol/sdk'
import { PRODUCT_CLI_COMMAND } from '../../src/lib/productIdentity.generated'
import type { AntigravityRequest, AntigravityResult } from '../../src/lib/desktopHost/types'
import { findAntigravityExecutable, probeAntigravityVersion } from './runtimeDiscovery'
import { describeAntigravityAccount } from './antigravityDiscovery'
import { antigravityBridge, antigravityCommandEnv, type SystemProxyResolver } from './antigravityNetwork'
import { recordAntigravityOwner, recoverAntigravityProcesses, removeAntigravityDirectory, stopAntigravityProcess } from './antigravityProcess'

const CALLBACK = 'https://antigravity.google/oauth-callback'
const MANIFEST_ROOT = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
const LOGIN_TTL = 5 * 60_000
const VERSION_TTL = 20 * 60_000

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
  removeDir?: (directory: string) => Promise<void>
  resolveSystemProxy?: SystemProxyResolver
  onIdentityChange?: (change: AntigravityIdentityChange) => void | Promise<void>
}

/** Desktop main and its local server only. Never forward the snapshot to the renderer. */
export type AntigravityRuntimeSnapshot = {
  epoch: number
  executablePath: string | null
  acpFlag: '--stdio' | '--process-per-session'
  accountState: 'unknown' | 'signed-in' | 'signed-out'
  accountFingerprint?: string
}

export type AntigravityIdentityChange = AntigravityRuntimeSnapshot & {
  reason: 'login' | 'logout' | 'account' | 'installation'
}

type Installation = { executablePath: string; key: string }
type AccountIdentity = { fingerprint?: string; signedIn: boolean }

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
  let code = text
  if (!valid.test(text)) {
    if (!URL.canParse(text) || /\s/.test(text)) return null
    const url = new URL(text)
    const params = url.searchParams
    if (url.origin + url.pathname !== CALLBACK || url.username || url.password || url.hash || params.has('error') ||
        params.getAll('state').length !== 1 || params.get('state') !== state || params.getAll('code').length !== 1) return null
    code = params.get('code') ?? ''
  }
  try {
    return valid.test(code) && valid.test(decodeURIComponent(code)) ? code : null
  } catch {
    return null
  }
}

// Only management commands run here. Model turns are owned by the server runtime.
function startProcess(binary: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, removeDir?: CliOptions['removeDir']) {
  const cwd = mkdtempSync(join(tmpdir(), 'echoflow-agy-'))
  let child: ChildProcessWithoutNullStreams
  const cleanup = () => removeAntigravityDirectory(cwd, removeDir)
  try {
    child = spawn(binary, args, { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32' })
  } catch (error) {
    void cleanup()
    throw error
  }
  if (args[0] === 'acp' && child.pid) recordAntigravityOwner(cwd, binary, child.pid)
  let timedOut = false
  let stopped = false
  let finish!: (code: number | null) => void
  const exited = new Promise<number | null>(resolve => { finish = resolve })
  let closeTimeout: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    stopAntigravityProcess(child, process.platform, env)
    child.stdin.destroy()
    child.stdout.destroy()
    child.stderr.destroy()
    // A stuck OS handle must not pin the IPC operation. Only close owns cleanup.
    closeTimeout = setTimeout(() => finish(null), 1_500)
  }
  const expire = () => {
    timedOut = true
    stop()
  }
  let timer = setTimeout(expire, timeoutMs)
  child.once('error', stop)
  child.once('close', code => {
    clearTimeout(timer)
    clearTimeout(closeTimeout)
    stopped = true
    void cleanup().then(() => finish(code))
  })
  child.stdin.on('error', stop)
  child.stdout.on('error', stop)
  child.stderr.on('error', stop)
  let bytes = 0
  const countOutput = (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes > 4 * 1024 * 1024) stop()
  }
  child.stdout.on('data', countOutput)
  child.stderr.on('data', countOutput)
  let startupDiagnostic = ''
  let receivedOutput = false
  if (args[1] === '--stdio') {
    child.stdout.once('data', () => { receivedOutput = true })
    child.stderr.on('data', (chunk: Buffer) => {
      if (startupDiagnostic.length < 2048) startupDiagnostic += chunk.toString().slice(0, 2048 - startupDiagnostic.length)
    })
  }
  return {
    child, cwd, exited, stop,
    get timedOut() { return timedOut },
    get rejectedStdio() {
      return !timedOut && !receivedOutput &&
        /^(?:error:\s*)?(?:unknown|unsupported|unrecognized) (?:flag|option|argument):?\s+['"]?--stdio['"]?\s*$/im.test(stripVTControlCharacters(startupDiagnostic))
    },
    resetTimeout(ms: number) {
      clearTimeout(timer)
      if (!stopped) timer = setTimeout(expire, ms)
    },
  }
}

type CliProcess = ReturnType<typeof startProcess>
type LoginAttempt = { id: string; installation: Installation; process: CliProcess; state?: string; expiresAt?: number }

type Inspection = { result: AntigravityResult; fingerprint?: string; uncertainLogout?: boolean }

async function inspectAccount(proc: CliProcess, appVersion: string, logout?: { expected?: AccountIdentity; isCurrent(): boolean }): Promise<Inspection> {
  // Some CLI versions print an interactive challenge in place of an RPC error.
  // Only a separate, user-initiated --login may open a browser.
  let challenge = false
  let logoutSent = false
  const streams = [proc.child.stdout, proc.child.stderr].map(input => createInterface({ input, crlfDelay: Infinity }))
  for (const lines of streams) lines.on('line', line => {
    if (logoutSent || line.length > 16_384 || line.startsWith('{')) return
    if (stripVTControlCharacters(line).trimStart().startsWith('Open the following link to authenticate the ACP server:')) {
      challenge = true
      proc.stop()
    }
  })
  const output = Writable.toWeb(proc.child.stdin)
  // Node and Bun declare different BYOB overloads. ACP reads stdout with the default byte reader.
  const input = Readable.toWeb(proc.child.stdout) as unknown as ReadableStream<Uint8Array>
  const connection = client({ name: PRODUCT_CLI_COMMAND }).connect(ndJsonStream(output, input))
  try {
    const hello = await connection.agent.request(AGENT_METHODS.initialize, {
      protocolVersion: PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: PRODUCT_CLI_COMMAND, version: appVersion },
    })
    if (hello.protocolVersion !== PROTOCOL_VERSION) return { result: failure('unsupported') }
    const canLogout = Boolean(hello.agentCapabilities?.auth?.logout)
    if (logout && !canLogout) return { result: failure('unsupported') }
    // An authenticated CLI can advertise login methods too. Only session/new confirms readiness.
    const result = await connection.agent.request(AGENT_METHODS.session_new, { cwd: proc.cwd, mcpServers: [] })
    if (typeof result.sessionId !== 'string' || !result.sessionId) return { result: failure('authFailed') }
    if (hello.agentCapabilities?.sessionCapabilities?.close) {
      await connection.agent.request(AGENT_METHODS.session_close, { sessionId: result.sessionId })
    }
    const inspection = describeAntigravityAccount(result, canLogout, hello.agentInfo?.version)
    // The account may have been changed externally since the user saw the button.
    if (!logout || (logout.expected && (!logout.expected.signedIn || inspection.fingerprint !== logout.expected.fingerprint))) return inspection
    if (!logout.isCurrent()) return { result: failure('authFailed') }
    logoutSent = true
    await connection.agent.request(AGENT_METHODS.logout, {})
    return { result: { state: 'signed-out' } }
  } catch (error) {
    if (challenge) return { result: { state: 'signed-out' } }
    if (error instanceof RequestError && (error.code === -32000 ||
        (error.code === -32603 && error.message.startsWith('No browser is available here')))) return { result: { state: 'signed-out' } }
    return { result: failure(proc.timedOut ? 'timeout' : 'authFailed'), uncertainLogout: logoutSent }
  } finally {
    for (const lines of streams) lines.close()
    connection.close()
  }
}

export function antigravityManifestUrl(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  musl = platform === 'linux' && existsSync(arch === 'x64' ? '/lib/ld-musl-x86_64.so.1' : '/lib/ld-musl-aarch64.so.1'),
): string | null {
  if (!['linux', 'darwin', 'win32'].includes(platform) || !['arm64', 'x64'].includes(arch)) return null
  const os = platform === 'win32' ? 'windows' : platform
  const cpu = arch === 'x64' ? 'amd64' : 'arm64'
  return `${MANIFEST_ROOT}/${os}_${cpu}${musl ? '_musl' : ''}.json`
}

export class AntigravityCli {
  private login?: LoginAttempt
  private probe?: CliProcess
  private mutation?: CliProcess
  private updating = false
  private latest?: { version: string; expiresAt: number; installation: Installation }
  private checking?: Promise<string>
  private disposed = false
  private readonly lifetime = new AbortController()
  private installation: Installation | null
  private previous?: AccountIdentity
  private acpFlag: AntigravityRuntimeSnapshot['acpFlag'] = '--stdio'
  private epoch = 0
  private bridge?: ReturnType<typeof antigravityBridge>
  private bridgeUrl?: string
  private preparing?: AntigravityRequest
  private operations = 0

  constructor(private readonly options: CliOptions) {
    this.installation = this.discoverInstallation()
    if (process.platform === 'linux' && this.installation) {
      void recoverAntigravityProcesses(this.installation.executablePath).catch(() => {})
    }
  }

  get authEpoch() { return this.epoch }

  private discoverInstallation(): Installation | null {
    try {
      const binary = this.options.resolveExecutable ? this.options.resolveExecutable() : findAntigravityExecutable(this.options.env)
      if (!binary) return null
      const executablePath = realpathSync.native(binary)
      const info = statSync(executablePath, { bigint: true })
      if (!info.isFile()) return null
      const key = [executablePath, info.dev, info.ino, info.mtimeNs, info.size].join('\0')
      return { executablePath, key }
    } catch {
      return null
    }
  }

  private invalidateInstallation() {
    this.acpFlag = '--stdio'
    this.previous = undefined
    this.notify('installation')
  }

  private refreshInstallation() {
    if (this.disposed) return null
    const current = this.discoverInstallation()
    if (current?.key !== this.installation?.key) {
      this.installation = current
      this.latest = undefined
      this.cancelProbe()
      this.cancelLogin()
      this.invalidateInstallation()
    }
    return this.installation
  }

  private snapshot(): AntigravityRuntimeSnapshot {
    return {
      epoch: this.epoch,
      executablePath: this.installation?.executablePath ?? null,
      acpFlag: this.acpFlag,
      accountState: !this.previous ? 'unknown' : this.previous.signedIn ? 'signed-in' : 'signed-out',
      ...(this.previous?.fingerprint && { accountFingerprint: this.previous.fingerprint }),
    }
  }

  /** Re-resolve only the native installation. No ACP session or login is started. */
  refreshRuntime(): AntigravityRuntimeSnapshot {
    this.refreshInstallation()
    return this.snapshot()
  }

  private async releaseBridge() {
    if (!this.bridge || (!this.disposed && (this.login || this.operations))) return
    const bridge = this.bridge
    this.bridge = undefined
    this.bridgeUrl = undefined
    await bridge.stop().catch(() => {})
  }

  private start(binary: string, args: string[], timeout: number) {
    const env = antigravityCommandEnv(this.options.env ?? process.env, this.bridgeUrl)
    return startProcess(binary, args, env, this.options.timeoutMs ?? timeout, this.options.removeDir)
  }

  private cancelProbe() {
    this.probe?.stop()
    this.probe = undefined
  }

  private notify(reason: AntigravityIdentityChange['reason']) {
    this.epoch++
    // Notification runs after a CLI side effect. Never ask the user to replay it.
    try {
      const notified = this.options.onIdentityChange?.({ ...this.snapshot(), reason })
      void Promise.resolve(notified).catch(() => {})
    } catch { /* The next inspection can still observe the new epoch. */ }
  }

  private async account(installation: Installation, action: 'inspect' | 'logout' | 'login' = 'inspect'): Promise<AntigravityResult> {
    const logout = action === 'logout'
    const previous = this.previous
    // After an installation change or an uncertain mutation a stale sign-out
    // button has no confirmed account to act on.
    if (logout && !previous && this.epoch > 0) return failure('authFailed')
    this.cancelProbe()
    const transport = this.acpFlag
    const proc = this.start(installation.executablePath, ['acp', transport], 15_000)
    if (logout) this.mutation = proc
    else this.probe = proc
    try {
      const { result, fingerprint, uncertainLogout } = await inspectAccount(proc, this.options.appVersion, logout ? {
        expected: previous, isCurrent: () => this.refreshInstallation() === installation,
      } : undefined)
      proc.stop()
      await proc.exited
      if ((!logout && this.probe !== proc) || this.refreshInstallation() !== installation) return { state: 'cancelled' }
      if (uncertainLogout) {
        this.previous = undefined
        this.notify('account')
        return result
      }
      // A CLI option error before any ACP output proves no session was opened.
      // Never retry a timeout, an RPC error or an unacknowledged logout.
      if (result.state === 'error' && transport === '--stdio' && proc.rejectedStdio) {
        this.acpFlag = '--process-per-session'
        return await this.account(installation, action)
      }
      if (result.state !== 'signed-out' && result.state !== 'signed-in') return result
      const signedIn = result.state === 'signed-in'
      this.previous = { fingerprint, signedIn }
      if (logout && !signedIn) this.notify('logout')
      else if (action === 'login') this.notify('login')
      else if (previous && (previous.signedIn !== signedIn || previous.fingerprint !== fingerprint ||
        (signedIn && !fingerprint))) {
        // A keychain-only CLI has no stable public identifier. Manual inspection
        // is the user's explicit request to discard an unverifiable connection.
        this.notify('account')
      }
      return result
    } finally {
      if (this.probe === proc) this.probe = undefined
      if (this.mutation === proc) this.mutation = undefined
      proc.stop()
    }
  }

  cancelLogin(attemptId?: string) {
    if (this.preparing?.action === 'login' && (!attemptId || this.preparing.attemptId === attemptId)) {
      this.preparing = undefined
    }
    if (!this.login || (attemptId && attemptId !== this.login.id)) return
    this.login.process.stop()
    this.login = undefined
    void this.releaseBridge()
  }

  dispose() {
    this.disposed = true
    this.installation = null
    this.previous = undefined
    this.acpFlag = '--stdio'
    this.lifetime.abort()
    this.preparing = undefined
    this.latest = undefined
    this.cancelLogin()
    this.mutation?.stop()
    this.cancelProbe()
    void this.releaseBridge()
  }

  private async beginLogin(installation: Installation, id: string): Promise<AntigravityResult> {
    this.cancelLogin()
    this.cancelProbe()
    const proc = this.start(installation.executablePath, ['acp', '--login'], 30_000)
    const login: LoginAttempt = { id, installation, process: proc }
    this.login = login
    const streams = [proc.child.stdout, proc.child.stderr].map(input => createInterface({ input, crlfDelay: Infinity }))
    try {
      const destination = new Promise<URL>(resolve => {
        for (const lines of streams) lines.on('line', line => {
          const url = loginUrl(stripVTControlCharacters(line).trim())
          if (url) resolve(url)
        })
      })
      const ended = proc.exited.then(() => null)
      const url = await Promise.race([destination, ended])
      if (this.login !== login || this.refreshInstallation() !== installation) return { state: 'cancelled' }
      if (!url) return failure(proc.timedOut ? 'timeout' : 'authFailed')
      login.state = url.searchParams.get('state')!
      const opened = await Promise.race([this.options.openExternal(url.href).then(() => true), ended])
      if (this.login !== login || this.refreshInstallation() !== installation) return { state: 'cancelled' }
      if (!opened) return failure(proc.timedOut ? 'timeout' : 'authFailed')
      login.expiresAt = Date.now() + LOGIN_TTL
      proc.resetTimeout(LOGIN_TTL)
      void proc.exited.then(() => {
        if (this.login === login) {
          this.login = undefined
          void this.releaseBridge()
        }
      })
      return { state: 'awaiting-code', expiresAt: login.expiresAt }
    } finally {
      for (const lines of streams) lines.close()
      proc.child.stdout.resume()
      proc.child.stderr.resume()
      if (!login.expiresAt && this.login === login) this.cancelLogin(id)
    }
  }

  private async submit(installation: Installation, id: string, input: string): Promise<AntigravityResult> {
    const login = this.login
    if (login?.id !== id || !login.state || !login.expiresAt) return failure('expired')
    if (login.expiresAt <= Date.now() || login.installation !== installation) {
      this.cancelLogin(id)
      return failure('expired')
    }
    const code = loginCode(input, login.state)
    if (!code) return failure('invalidCode')
    const proc = login.process
    this.login = undefined
    this.mutation = proc
    const epoch = this.epoch
    try {
      proc.resetTimeout(this.options.timeoutMs ?? 30_000)
      proc.child.stdin.end(code + '\n')
      const status = await proc.exited
      if (this.disposed) return { state: 'cancelled' }
      if (this.refreshInstallation() !== installation) return failure('authFailed')
      if (status !== 0) return failure(proc.timedOut ? 'timeout' : 'authFailed')
      return await this.account(installation, 'login')
    } finally {
      // The CLI may have stored the new account before losing its reply.
      if (!this.disposed && this.epoch === epoch) {
        this.previous = undefined
        this.notify('login')
      }
      this.mutation = undefined
    }
  }

  private async check(installation: Installation): Promise<AntigravityResult> {
    const url = antigravityManifestUrl()
    if (!url) return failure('unsupported')
    const installed = await probeAntigravityVersion(installation.executablePath, this.options.env, this.lifetime.signal)
    if (this.refreshInstallation() !== installation) return { state: 'cancelled' }
    if (!installed.version) return failure('checkFailed')
    if (!this.latest || this.latest.installation !== installation || this.latest.expiresAt <= Date.now()) {
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(10_000)])
      this.checking ??= this.options.fetchManifest(url, signal).then(async response => {
        if (!response.ok) {
          await response.body?.cancel()
          throw new Error('Manifest unavailable')
        }
        const data = await response.json()
        if (typeof data?.version !== 'string' || !/^(?:0|[1-9]\d{0,9})(?:\.(?:0|[1-9]\d{0,9})){2}$/.test(data.version)) {
          throw new Error('Invalid version')
        }
        return data.version as string
      }).finally(() => { this.checking = undefined })
      const version = await this.checking
      if (this.refreshInstallation() !== installation) return { state: 'cancelled' }
      this.latest = { version, installation, expiresAt: Date.now() + VERSION_TTL }
    }
    const version = this.latest.version
    return newer(version, installed.version)
      ? { state: 'available', version }
      : { state: 'current', version: installed.version }
  }

  private async update(installation: Installation, target: string): Promise<AntigravityResult> {
    this.updating = true
    this.cancelProbe()
    try {
      const before = await probeAntigravityVersion(installation.executablePath, this.options.env, this.lifetime.signal)
      if (this.disposed) return { state: 'cancelled' }
      if (this.refreshInstallation() !== installation || !before.version) return failure('checkFailed')
      if (!newer(target, before.version)) return { state: 'current', version: before.version }
      const proc = this.start(installation.executablePath, ['update'], 180_000)
      this.mutation = proc
      proc.child.stdin.end()
      const status = await proc.exited
      if (this.disposed) return { state: 'cancelled' }
      // The binary or symlink may already have changed even on a failed update.
      const replacement = this.refreshInstallation()
      if (status !== 0) return failure(proc.timedOut ? 'timeout' : 'updateFailed')
      if (!replacement) return failure('missing')
      const current = await probeAntigravityVersion(replacement.executablePath, this.options.env, this.lifetime.signal)
      if (this.refreshInstallation() !== replacement) return { state: 'cancelled' }
      if (!current.version || newer(target, current.version)) return failure('updateFailed')
      if (replacement === installation) this.invalidateInstallation()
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
    if (this.preparing && this.preparing.action !== 'inspect' &&
        !(this.preparing.action === 'login' && request.action === 'login')) return failure('busy')
    this.operations++
    try {
      const installation = this.refreshInstallation()
      if (!installation) {
        if (request.action === 'submit') this.cancelLogin(request.attemptId)
        return failure('missing')
      }
      if (request.action !== 'check' && request.action !== 'submit' && !this.bridgeUrl) {
        this.bridge ??= antigravityBridge(this.options.env ?? process.env, this.options.resolveSystemProxy)
        if (this.bridge) {
          this.preparing = request
          const url = await this.bridge.start()
          if (this.preparing !== request || this.refreshInstallation() !== installation) return { state: 'cancelled' }
          this.preparing = undefined
          this.bridgeUrl = url
        }
      }
      switch (request.action) {
        case 'inspect': return await this.account(installation)
        case 'logout': return await this.account(installation, 'logout')
        case 'login': return await this.beginLogin(installation, request.attemptId)
        case 'submit': return await this.submit(installation, request.attemptId, request.code)
        case 'check': return await this.check(installation)
        case 'update': {
          if (!this.latest || this.latest.expiresAt <= Date.now() || this.latest.installation !== installation) {
            return failure('checkFailed')
          }
          return await this.update(installation, this.latest.version)
        }
        default: return failure('unsupported')
      }
    } catch {
      // CLI output and OAuth details stay out of IPC errors and renderer logs.
      if (this.disposed) return { state: 'cancelled' }
      if (request.action === 'check') return failure('checkFailed')
      if (request.action === 'update') return failure('updateFailed')
      if (request.action === 'submit') this.cancelLogin(request.attemptId)
      return failure('authFailed')
    } finally {
      if (this.preparing === request) this.preparing = undefined
      this.operations--
      await this.releaseBridge()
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
