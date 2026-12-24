import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizePublicAccessOrigin } from '../../src/lib/desktopHost/publicAccessConfiguration'
import { validRemoteId, validRemoteName, type RemoteProfile } from '../../src/lib/desktopHost/remoteHosts'
import { areStorageWritesFrozen } from './storageMaintenance'

type Stored = RemoteProfile & Record<string, unknown> & {
  encryptedToken: string | null
  deviceId: string | null
}
type Profiles = Record<string, unknown> & { version: 1; activeProfileId: string; profiles: Stored[] }
export type HostCipher = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(data: Buffer): string
}
export const isNativeToken = (value: unknown): value is string => typeof value === 'string' && /^native_[\w-]{43}$/.test(value)

function optionalText(value: unknown): string | null {
  if (value == null) return null
  if (typeof value !== 'string') throw new Error('Invalid profile')
  return value
}

function profile(raw: unknown): Stored {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid profile')
  const value = raw as Record<string, unknown>
  const baseUrl = normalizePublicAccessOrigin(value.baseUrl)
  const hostId = optionalText(value.hostId)
  const deviceId = optionalText(value.deviceId)
  if (!baseUrl || !validRemoteId(value.id) || value.id === 'local' || !validRemoteName(value.name) ||
      (hostId !== null && (!validRemoteId(hostId) || hostId === 'local')) ||
      (deviceId !== null && !validRemoteId(deviceId)) ||
      (value.expiresAt != null && !Number.isSafeInteger(value.expiresAt)) ||
      (value.token != null && typeof value.token !== 'string')) throw new Error('Invalid profile')
  return {
    ...value, baseUrl, id: value.id, name: value.name.trim(), hostId, deviceId,
    expiresAt: typeof value.expiresAt === 'number' ? value.expiresAt : null,
    encryptedToken: optionalText(value.encryptedToken),
  }
}

function parse(raw: string | undefined): Profiles {
  if (raw === undefined) return { version: 1, activeProfileId: 'local', profiles: [] }
  const value = JSON.parse(raw)
  if (!value || !Array.isArray(value.profiles) || ![undefined, 0, 1].includes(value.version)) throw new Error('Invalid profiles')
  const profiles: Stored[] = value.profiles.map(profile)
  const ids = new Set(profiles.map(item => item.id))
  const activeProfileId = value.activeProfileId ?? 'local'
  if (ids.size !== profiles.length || (activeProfileId !== 'local' && !ids.has(activeProfileId))) throw new Error('Invalid selection')
  return { ...value, profiles, activeProfileId, version: 1 }
}

export class RemoteHostProfiles {
  private readonly file: string
  private previous?: string
  private saved: Profiles
  private transient = new Map<string, string>()

  constructor(private directory: string, private cipher: HostCipher, private replace = renameSync) {
    this.file = join(directory, 'server-profiles.json')
    this.previous = this.read()
    this.saved = parse(this.previous)
  }

  private read() {
    try { return readFileSync(this.file, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  get activeId() { return this.saved.activeProfileId }

  list(): RemoteProfile[] {
    return this.saved.profiles.map(({ id, name, baseUrl, hostId, expiresAt }) => ({
      id, name, baseUrl, hostId, expiresAt, sessionOnly: this.transient.has(id),
    }))
  }

  get(id: string) {
    return this.saved.profiles.find(item => item.id === id)
  }

  token(id: string): string | undefined {
    const item = this.get(id)
    if (!item) return
    let token: unknown = this.transient.get(id) ?? item.token
    const encoded = item.encryptedToken
    if (encoded?.startsWith('v1:safe:')) {
      if (!this.cipher.isEncryptionAvailable()) return
      token = this.cipher.decryptString(Buffer.from(encoded.slice(8), 'base64'))
    } else if (encoded?.startsWith('v1:b64:')) {
      token = Buffer.from(encoded.slice(7), 'base64').toString('utf8')
    } else if (encoded) return
    if (isNativeToken(token)) return token
  }

  /** Preserve unknown settings. Publish the selection only after the complete snapshot is durable. */
  private commit(profiles: Stored[], activeProfileId: string, credentials = new Map<string, string>()) {
    if (areStorageWritesFrozen()) throw new Error('Host profile writes suspended')
    const transient = new Map(this.transient)
    const updated = profiles.map(item => {
      const next = { ...item }
      const replacement = credentials.get(item.id)
      const legacy = item.token != null || item.encryptedToken?.startsWith('v1:b64:')
      if (replacement || legacy) {
        // Leave a pre-existing credential intact until it can be migrated. Selecting
        // local must still work when the OS keyring is temporarily unavailable.
        const secure = this.cipher.isEncryptionAvailable()
        if (!replacement && !secure) return next
        const token = replacement ?? this.token(item.id)
        if (!token) return next
        if (secure) {
          next.encryptedToken = 'v1:safe:' + this.cipher.encryptString(token).toString('base64')
          transient.delete(item.id)
        } else {
          // The device can be used until quit. Never persist an unprotected fallback.
          next.encryptedToken = null
          transient.set(item.id, token)
        }
        delete next.token
        delete next.tokenPreview
      }
      return next
    })
    const snapshot = { ...this.saved, profiles: updated, activeProfileId }
    const contents = JSON.stringify(snapshot)
    if (this.read() !== this.previous) throw new Error('Host profiles changed')
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const temp = this.file + '.' + randomUUID()
    try {
      writeFileSync(temp, contents, { mode: 0o600, flag: 'wx', flush: true })
      this.replace(temp, this.file)
    } catch (error) {
      try { unlinkSync(temp) } catch { /* Failed before creating the temporary file. */ }
      throw error
    }
    this.saved = snapshot
    this.previous = contents
    this.transient = transient
  }

  pair(input: { name: string; baseUrl: string; hostId: string; deviceId: string; expiresAt: number }, token: string) {
    if (!isNativeToken(token)) throw new Error('Invalid credential')
    const existing = this.saved.profiles.find(item => item.baseUrl === input.baseUrl && (!item.hostId || item.hostId === input.hostId))
    const id = existing?.id ?? randomUUID()
    const next = profile({ ...existing, ...input, id })
    this.commit([...this.saved.profiles.filter(item => item.id !== id), next], this.activeId, new Map([[id, token]]))
    return id
  }

  select(id: string) {
    if (id !== 'local' && !this.get(id)) throw new Error('Unknown profile')
    if (this.activeId !== id) this.commit(this.saved.profiles, id)
  }

  update(id: string, patch: Partial<Pick<Stored, 'hostId' | 'deviceId' | 'expiresAt' | 'name'>>) {
    if (!this.get(id)) throw new Error('Unknown profile')
    this.commit(this.saved.profiles.map(it => it.id === id ? profile({ ...it, ...patch }) : it), this.activeId)
  }

  forget(id: string) {
    if (id === this.activeId || !this.get(id)) throw new Error('Invalid deletion')
    this.commit(this.saved.profiles.filter(item => item.id !== id), this.activeId)
    this.transient.delete(id)
  }
}
