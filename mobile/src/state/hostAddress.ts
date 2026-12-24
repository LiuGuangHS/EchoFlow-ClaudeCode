import { ApiClient, type FetchAdapter } from '../core/client'
import { isLocalHostname, normalizeHostUrl } from '../core/connection'
import type { Host } from '../core/types'
import type { HostRepository, Registry } from './storage'

export type AddressNotice = { hostId: string; addressProof: string }

export function addressNotice(data: Record<string, unknown> | null): AddressNotice | undefined {
  if (data?.eventType !== 'host_address' || typeof data.hostId !== 'string' ||
      !/^[\w-]{1,100}$/.test(data.hostId) || typeof data.addressProof !== 'string' ||
      !/^[A-Za-z0-9+/]{40,4096}={0,2}$/.test(data.addressProof)) return
  return { hostId: data.hostId, addressProof: data.addressProof }
}

/** The public gateway already retains SHA-256(native bearer), never the bearer itself. */
export async function openAddressProof(proof: string, credential: string): Promise<unknown> {
  const crypto = await import('expo-crypto')
  const sha256 = (input: string) => crypto.digestStringAsync(crypto.CryptoDigestAlgorithm.SHA256, input)
  const keyHex = await sha256('EchoFlow/mobile/host_address/v1:' + await sha256(credential))
  const key = await crypto.AESEncryptionKey.import(keyHex, 'hex')
  const bytes = await crypto.aesDecryptAsync(crypto.AESSealedData.fromCombined(proof), key)
  return JSON.parse(new TextDecoder().decode(bytes))
}

const fresh = (issuedAt: number, now: number) => Number.isSafeInteger(issuedAt) &&
  issuedAt <= now + 30_000 && issuedAt > now - 300_000

type Probe = { issuedAt: number; done: Promise<Registry | undefined> }
const probes = new WeakMap<HostRepository, Map<string, Probe>>()

/** Verify locally before constructing a client. Never use a push URL or route the probe through the old tunnel. */
export async function recoverHostAddress(
  host: Host,
  notice: AddressNotice,
  repository: HostRepository,
  fetch: FetchAdapter,
  options: { open?: typeof openAddressProof; now?: () => number; signal?: AbortSignal } = {}
): Promise<Registry | undefined> {
  if (host.id !== notice.hostId || host.auth !== 'remote' || host.page || options.signal?.aborted) return
  const credential = await repository.credential(host.id)
  if (!credential?.startsWith('native_')) return
  const now = options.now ?? Date.now
  const raw = await (options.open ?? openAddressProof)(notice.addressProof, credential)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const { hostId, url, issuedAt } = raw as Record<string, unknown>
  if (hostId !== host.id || typeof issuedAt !== 'number' || !fresh(issuedAt, now()) ||
      issuedAt <= (host.addressUpdatedAt ?? 0) || typeof url !== 'string' || url.length > 1024 ||
      normalizeHostUrl(url, 'remote') !== url || isLocalHostname(new URL(url).hostname)) return
  // Serialize authenticated candidates per pairing, without holding the storage lock across I/O.
  const pending = probes.get(repository) ?? new Map<string, Probe>()
  probes.set(repository, pending)
  const previous = pending.get(host.id)
  if (previous && previous.issuedAt >= issuedAt) return
  const current = () => pending.get(host.id)?.issuedAt === issuedAt && !options.signal?.aborted && fresh(issuedAt, now())
  const done = Promise.resolve(previous?.done).catch(() => undefined).then(async () => {
    if (!current()) return
    const saved = (await repository.load()).hosts.find(item => item.id === host.id)
    if (saved?.auth !== 'remote' || issuedAt <= (saved.addressUpdatedAt ?? 0) ||
        await repository.credential(host.id) !== credential || !current()) return
    const client = new ApiClient({ ...saved, url }, credential, { fetch, timeoutMs: 8000, bodyTimeoutMs: 8000 })
    await client.verify({ signal: options.signal })
    if (current()) return repository.move(host.id, credential, { url, issuedAt })
  })
  pending.set(host.id, { issuedAt, done })
  try {
    return await done
  } finally {
    if (pending.get(host.id)?.done === done) pending.delete(host.id)
  }
}
