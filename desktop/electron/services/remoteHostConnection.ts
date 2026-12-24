import {
  REMOTE_HOST_HEADER, REMOTE_HOST_PROTOCOL, REMOTE_PROTOCOL_HEADER, type RemoteHostHello,
} from '../../../src/server/services/remoteHostProtocol'
import { validRemoteId, type RemoteError } from '../../src/lib/desktopHost/remoteHosts'

export class RemoteHostFault extends Error {
  constructor(readonly code: RemoteError) { super(code) }
}

export type HostFetch = (url: string, options: RequestInit) => Promise<Response>
export type HostCredential = { baseUrl: string; token: string; hostId?: string | null; deviceId?: string | null }

async function readJson(response: Response, max: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new RemoteHostFault('incompatible')
  const parts: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > max) {
        await reader.cancel()
        throw new RemoteHostFault('incompatible')
      }
      parts.push(chunk.value)
    }
  } finally { reader.releaseLock() }
  const parsed: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new RemoteHostFault('incompatible')
  return parsed as Record<string, unknown>
}

export async function hostRequest(
  transport: HostFetch, baseUrl: string, path: string, lifetime: AbortSignal, input?: unknown,
  credential?: HostCredential, localToken?: string,
) {
  lifetime.throwIfAborted()
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(path.endsWith('/apply') ? 90_000 : 20_000)])
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (localToken) {
    if (new URL(baseUrl).hostname !== '127.0.0.1' || path !== '/api/remote-host/sync/export') throw new RemoteHostFault('failed')
    headers.Authorization = 'Bearer ' + localToken
  } else {
    headers.Origin = baseUrl
    if (credential) {
      if (credential.baseUrl !== baseUrl) throw new RemoteHostFault('incompatible')
      headers.Authorization = 'Bearer ' + credential.token
      headers[REMOTE_PROTOCOL_HEADER] = String(REMOTE_HOST_PROTOCOL)
      if (credential.hostId) headers[REMOTE_HOST_HEADER] = credential.hostId
    }
  }
  if (input !== undefined) headers['Content-Type'] = 'application/json'
  try {
    const response = await transport(baseUrl + path, {
      method: input === undefined ? 'GET' : 'POST', signal, headers, redirect: 'error',
      credentials: 'omit', cache: 'no-store', body: input === undefined ? undefined : JSON.stringify(input),
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401) throw new RemoteHostFault('expired')
      if ([404, 409, 426].includes(response.status)) throw new RemoteHostFault('incompatible')
      throw new RemoteHostFault(response.status >= 500 ? 'offline' : 'failed')
    }
    const record = await readJson(response, localToken ? 16 * 1024 * 1024 : 64 * 1024)
    signal.throwIfAborted()
    return record
  } catch (error) {
    lifetime.throwIfAborted()
    if (error instanceof RemoteHostFault) throw error
    throw new RemoteHostFault(error instanceof SyntaxError ? 'incompatible' : 'offline')
  }
}

export async function negotiateHost(transport: HostFetch, auth: HostCredential, signal: AbortSignal): Promise<RemoteHostHello> {
  const result = await hostRequest(transport, auth.baseUrl, '/api/remote-host', signal, undefined, auth)
  const { protocol, hostId, deviceId, version, expiresAt, directory, platform } = result
  const caps = result.capabilities as Record<string, unknown> | undefined
  const status = result.diagnostics as Record<string, unknown> | undefined
  if (protocol !== REMOTE_HOST_PROTOCOL || !validRemoteId(hostId) || hostId === 'local' ||
      !validRemoteId(deviceId) || (auth.hostId && auth.hostId !== hostId) || (auth.deviceId && auth.deviceId !== deviceId) ||
      typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) ||
      typeof version !== 'string' || !version || version.length > 80 ||
      typeof directory !== 'string' || !directory || directory.length > 4096 ||
      typeof platform !== 'string' || !platform || platform.length > 40 ||
      !caps || caps.localRuntimeControl !== false || !status || typeof status.headless !== 'boolean' ||
      typeof status.systemBrowser !== 'boolean') throw new RemoteHostFault('incompatible')
  if (expiresAt <= Date.now()) throw new RemoteHostFault('expired')
  return {
    protocol, hostId, deviceId, expiresAt, version, directory, platform,
    capabilities: {
      projects: caps.projects === true, git: caps.git === true, browser: caps.browser === true,
      settings: caps.settings === true, login: caps.login === true, im: caps.im === true,
      extensions: caps.extensions === true, localRuntimeControl: false,
    },
    diagnostics: {
      headless: status.headless, systemBrowser: status.systemBrowser,
      chineseFonts: status.chineseFonts === 'available' || status.chineseFonts === 'missing' ? status.chineseFonts : 'unknown',
    },
  }
}
