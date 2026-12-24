import { randomUUID } from 'node:crypto'
import { watchRemoteExpiry, type RemoteHostHello, type RemoteSyncEntry } from '../../../src/server/services/remoteHostProtocol'
import {
  readRemotePairLink, validRemoteId, type RemoteConnection, type RemoteError, type RemoteHostRequest,
  type RemoteHostResult, type RemoteSyncChoice,
} from '../../src/lib/desktopHost/remoteHosts'
import { RemoteHostProfiles, isNativeToken } from './remoteHostProfiles'
import { RemoteHostFault, hostRequest, negotiateHost, type HostCredential, type HostFetch } from './remoteHostConnection'
import { relayRemoteLogin } from './remoteHostLogin'
import type { RemoteView } from './remoteWorkspaceView'

type Dependencies = {
  store: () => RemoteHostProfiles
  transport: HostFetch
  local: () => Promise<{ baseUrl: string; token: string }>
  open: (address: string) => Promise<unknown>
  view: (baseUrl: string, token: string, expired: () => void, offline: () => void) => RemoteView
  changed: (connection: RemoteConnection) => void
}

type Pairing = {
  attempt: string
  name: string
  baseUrl: string
  controller: AbortController
  claim?: { id: string; claimSecret: string }
  approved?: HostCredential
  busy: boolean
}
type Connection = {
  lifetime: AbortController
  credential: HostCredential
  hello: RemoteHostHello
  timer?: ReturnType<typeof setTimeout>
  stopExpiry?: () => void
  view?: RemoteView
  login?: AbortController
  im?: AbortController
  sync?: AbortController
  selection?: Map<string, RemoteSyncEntry>
}

function failure(error: unknown): RemoteError {
  return error instanceof RemoteHostFault ? error.code : 'failed'
}

export class RemoteHostManager {
  private profiles?: RemoteHostProfiles
  private generation = 0
  private revision = 0
  private pending?: Pairing
  private connecting?: AbortController
  private current?: Connection
  private error?: RemoteError
  private localRecovery = false

  constructor(private deps: Dependencies) {
    try { this.profiles = deps.store() } catch { this.error = 'storage' }
  }

  get activeId() { return this.profiles?.activeId ?? (this.localRecovery ? 'local' : 'unavailable') }

  status(): RemoteConnection {
    return {
      generation: this.generation, revision: this.revision, activeId: this.activeId, profiles: this.profiles?.list() ?? [],
      hello: this.current?.hello, error: this.error,
    }
  }

  private notify() {
    this.revision++
    this.deps.changed(this.status())
  }

  private storage<T>(fn: (store: RemoteHostProfiles) => T) {
    try {
      if (!this.profiles) throw new Error()
      return fn(this.profiles)
    } catch { throw new RemoteHostFault('storage') }
  }

  reset() {
    this.generation++
    this.connecting?.abort()
    this.connecting = undefined
    this.pending?.controller.abort()
    this.pending = undefined
    const old = this.current
    this.current = undefined
    if (old) {
      clearTimeout(old.timer)
      old.stopExpiry?.()
      old.lifetime.abort()
      old.view?.close()
      old.selection?.clear()
    }
  }

  private disconnect(connection: Connection, error: RemoteError) {
    if (this.current !== connection) return
    this.reset()
    this.error = error
    this.notify()
  }

  private monitor(connection: Connection) {
    connection.stopExpiry?.()
    connection.stopExpiry = watchRemoteExpiry(connection.hello.expiresAt, () => this.disconnect(connection, 'expired'))
    if (connection.hello.expiresAt - Date.now() <= 20_000) return
    connection.timer = setTimeout(async () => {
      if (this.current !== connection) return
      if (connection.hello.expiresAt <= Date.now()) return this.disconnect(connection, 'expired')
      try {
        const hello = await negotiateHost(this.deps.transport, connection.credential, connection.lifetime.signal)
        if (this.current !== connection) return
        if (JSON.stringify(connection.hello) !== JSON.stringify(hello)) {
          const previous = connection.hello.capabilities
          const next = hello.capabilities
          if (!next.login) connection.login?.abort()
          if (!next.im) {
            connection.im?.abort()
            connection.im = undefined
          }
          if (previous.settings !== next.settings || previous.extensions !== next.extensions) {
            connection.sync?.abort()
            connection.sync = undefined
            connection.selection = undefined
          }
          connection.hello = hello
          this.notify()
        }
        this.monitor(connection)
      } catch (error) { this.disconnect(connection, failure(error)) }
    }, 20_000)
    connection.timer.unref?.()
  }

  private async select(id: string) {
    if (!this.profiles && id === 'local') {
      this.localRecovery = true
    } else {
      this.storage(store => store.select(id))
    }
    this.reset()
    this.error = this.profiles ? undefined : 'storage'
    this.notify()
    if (id === 'local') return
    const controller = new AbortController()
    this.connecting = controller
    try {
      const saved = this.profiles?.get(id)
      if (!saved || (saved.expiresAt && saved.expiresAt <= Date.now())) throw new RemoteHostFault('expired')
      const token = this.storage(store => store.token(id))
      if (!token) throw new RemoteHostFault('expired')
      const auth = { baseUrl: saved.baseUrl, token, hostId: saved.hostId, deviceId: saved.deviceId }
      const hello = await negotiateHost(this.deps.transport, auth, controller.signal)
      if (this.connecting !== controller) return
      const { hostId, deviceId, expiresAt } = hello
      if (!saved.hostId || !saved.deviceId || saved.expiresAt !== expiresAt || saved.token || saved.encryptedToken?.startsWith('v1:b64:')) {
        this.storage(store => store.update(id, { hostId, deviceId, expiresAt }))
      }
      const connection: Connection = { lifetime: controller, credential: { ...auth, hostId, deviceId }, hello }
      this.current = connection
      this.monitor(connection)
    } catch (error) {
      if (this.connecting === controller) this.error = failure(error)
    } finally {
      if (this.connecting === controller) {
        this.connecting = undefined
        this.notify()
      }
    }
  }

  private async pair(request: Extract<RemoteHostRequest, { action: 'pair' }>) {
    const link = readRemotePairLink(request.link)
    if (!link) throw new RemoteHostFault('incompatible')
    this.pending?.controller.abort()
    const pending: Pairing = {
      attempt: request.attempt, name: request.name.trim(), baseUrl: link.baseUrl,
      controller: new AbortController(), busy: false,
    }
    this.pending = pending
    const { id, claimSecret } = await hostRequest(this.deps.transport, link.baseUrl, '/api/public-access/pair',
      pending.controller.signal, { name: 'EchoFlow Desktop · ' + pending.name, secret: link.secret, clientType: 'native' })
    if (pending !== this.pending || !validRemoteId(id) || !validRemoteId(claimSecret)) throw new RemoteHostFault('failed')
    pending.claim = { id, claimSecret }
  }

  private async claim(attempt: string) {
    const pending = this.pending
    if (!pending?.claim || pending.attempt !== attempt || pending.busy) throw new RemoteHostFault('failed')
    pending.busy = true
    const { controller, baseUrl, name } = pending
    try {
      if (!pending.approved) {
        const response = await hostRequest(this.deps.transport, baseUrl, '/api/public-access/claim', controller.signal, pending.claim)
        if (response.status === 'pending') return 'pending'
        if (response.status !== 'approved' || !isNativeToken(response.token) || response.tokenType !== 'Bearer' ||
            response.deviceId !== pending.claim.id || typeof response.expiresAt !== 'number' ||
            response.expiresAt <= Date.now()) throw new RemoteHostFault('expired')
        pending.approved = { baseUrl, token: response.token, deviceId: pending.claim.id }
      }
      const { hostId, deviceId, expiresAt } = await negotiateHost(this.deps.transport, pending.approved, controller.signal)
      if (this.pending !== pending) throw new RemoteHostFault('failed')
      const id = this.storage(store => store.pair({ hostId, name, deviceId, expiresAt, baseUrl }, pending.approved!.token))
      this.pending = undefined
      if (id === this.activeId) await this.select(id)
      else this.notify()
      return 'approved'
    } finally {
      pending.busy = false
    }
  }

  private async operation(connection: Connection, path: string, input?: unknown, signal = connection.lifetime.signal) {
    const { credential } = connection
    try {
      if (connection.hello.expiresAt <= Date.now()) throw new RemoteHostFault('expired')
      return await hostRequest(this.deps.transport, credential.baseUrl, '/api/remote-host' + path, signal, input, credential)
    } catch (error) {
      const code = failure(error)
      if (code === 'expired' || code === 'incompatible') this.disconnect(connection, code)
      throw error
    }
  }

  private async sync(connection: Connection, selection?: string[]) {
    const choices: RemoteSyncChoice[] = []
    connection.sync ??= new AbortController()
    const signal = AbortSignal.any([connection.lifetime.signal, connection.sync.signal])
    if (!selection) {
      const { baseUrl, token } = await this.deps.local()
      const { items } = await hostRequest(this.deps.transport, baseUrl, '/api/remote-host/sync/export',
        signal, undefined, undefined, token)
      if (!Array.isArray(items)) throw new RemoteHostFault('failed')
      const entries = new Map<string, RemoteSyncEntry>()
      for (const item of items as RemoteSyncEntry[]) {
        const id = randomUUID()
        const blocked = !item.data || ((item.kind === 'mcp' || item.kind === 'skill') && !connection.hello.capabilities.extensions)
        if (!blocked) entries.set(id, item)
        choices.push({ id, kind: item.kind, name: item.name, status: blocked ? 'unsupported' : 'ready' })
      }
      connection.selection = entries
      return choices
    }
    const entries = connection.selection
    if (!entries || selection.some(id => !entries.has(id))) throw new RemoteHostFault('failed')
    // Single use, even if the final response is lost. Only the items explicitly selected leave this process.
    connection.selection = undefined
    for (const id of selection) {
      const item = entries.get(id)!
      const choice: RemoteSyncChoice = { id, kind: item.kind, name: item.name, status: 'failed' }
      choices.push(choice)
      const preview = await this.operation(connection, '/sync/preview', item, signal)
      if (preview.status === 'ready') {
        const applied = await this.operation(connection, '/sync/apply', item, signal)
        if (applied.status === 'added' || applied.status === 'conflict') choice.status = applied.status
      } else if (preview.status === 'conflict' || preview.status === 'unsupported') choice.status = preview.status
    }
    return choices
  }

  private async connected(request: RemoteHostRequest, connection: Connection): Promise<Partial<RemoteHostResult>> {
    switch (request.action) {
      case 'bounds': {
        if (!connection.view && request.bounds) {
          const { baseUrl, token } = connection.credential
          connection.view = this.deps.view(baseUrl, token, () => this.disconnect(connection, 'expired'),
            () => this.disconnect(connection, 'offline'))
        }
        connection.view?.resize(request.bounds)
        return {}
      }
      case 'preview':
      case 'apply':
        if (!connection.hello.capabilities.settings) throw new RemoteHostFault('failed')
        return { choices: await this.sync(connection, request.action === 'apply' ? request.selection : undefined) }
      case 'workspace': {
        if (!connection.hello.capabilities.projects) throw new RemoteHostFault('failed')
        const { items } = await this.operation(connection, '/workspace')
        if (!Array.isArray(items) || items.length > 12) throw new RemoteHostFault('incompatible')
        const workspace = items.map(item => {
          const { sessionId, title, directory, engine, model, branch, headSha, changedFiles } = item
          if (!validRemoteId(sessionId) || typeof title !== 'string' || typeof directory !== 'string' ||
              ![engine, model, branch, headSha].every(value => value === null || typeof value === 'string') ||
              !(changedFiles === null || Number.isSafeInteger(changedFiles) && changedFiles >= 0)) throw new RemoteHostFault('incompatible')
          return { sessionId, title, directory, engine, model, branch, headSha, changedFiles }
        })
        return { workspace }
      }
      case 'cancelLogin':
        connection.login?.abort()
        return {}
      case 'login': {
        if (!connection.hello.capabilities.login || connection.login) throw new RemoteHostFault('failed')
        const login = new AbortController()
        connection.login = login
        try {
          await relayRemoteLogin(request.provider, AbortSignal.any([login.signal, connection.lifetime.signal]),
            (path, input, signal) => this.operation(connection, path, input, signal), this.deps.open)
        } catch (error) {
          if (login.signal.aborted && failure(error) !== 'loginUnknown') return { cancelled: true }
          throw error
        } finally { connection.login = undefined }
        return {}
      }
      case 'im':
      case 'restartIm': {
        if (!connection.hello.capabilities.im) throw new RemoteHostFault('failed')
        connection.im ??= new AbortController()
        const signal = AbortSignal.any([connection.lifetime.signal, connection.im.signal])
        const result = request.action === 'im'
          ? await this.operation(connection, '/im', undefined, signal)
          : await this.operation(connection, '/im/restart', {}, signal)
        if (!Array.isArray(result.running) || !result.running.every(label => typeof label === 'string' && /^[a-z]{1,20}$/.test(label))) throw new RemoteHostFault('failed')
        return { running: result.running }
      }
      default: throw new RemoteHostFault('failed')
    }
  }

  async request(request: RemoteHostRequest): Promise<RemoteHostResult> {
    let extra: Partial<RemoteHostResult> = {}
    try {
      if ('generation' in request && request.generation !== this.generation) throw new RemoteHostFault('failed')
      switch (request.action) {
        case 'status':
          if (this.activeId !== 'local' && !this.current && !this.connecting && !this.error) await this.select(this.activeId)
          break
        case 'pair':
          await this.pair(request)
          extra.pairing = 'pending'
          break
        case 'cancelPair':
          if (this.pending?.attempt === request.attempt) {
            this.pending.controller.abort()
            this.pending = undefined
          }
          break
        case 'claim':
          extra.pairing = await this.claim(request.attempt)
          break
        case 'rename':
          this.storage(store => store.update(request.id, { name: request.name }))
          this.notify()
          break
        case 'forget':
          this.storage(store => store.forget(request.id))
          this.notify()
          break
        case 'switch':
          await this.select(request.id)
          break
        case 'reconnect':
          if (request.id !== this.activeId) throw new RemoteHostFault('failed')
          await this.select(request.id)
          break
        default: {
          const target = this.current
          if (!target || request.id !== this.activeId) throw new RemoteHostFault('expired')
          if (target.hello.expiresAt <= Date.now()) {
            this.disconnect(target, 'expired')
            throw new RemoteHostFault('expired')
          }
          extra = await this.connected(request, target)
          if (target !== this.current) throw new RemoteHostFault('failed')
        }
      }
    } catch (error) {
      extra = error instanceof DOMException && error.name === 'AbortError'
        ? { cancelled: true }
        : { error: failure(error) }
    }
    return { connection: this.status(), ...extra }
  }
}
