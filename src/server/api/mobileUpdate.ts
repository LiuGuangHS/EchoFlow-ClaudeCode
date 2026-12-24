import type { ApiRequestContext } from '../remoteBrowserPolicy.js'
import { MobileUpdateService, unsatisfiable } from '../services/mobileUpdateService.js'
import { parseRange } from './previewFs.js'

const route = '/api/mobile-update/android'
const service = new MobileUpdateService()

/** Issued only by the request's authenticating listener after pairing validation. */
export type MobileUpdateAccess = {
  kind: 'native' | 'lan'
  isCurrent(): boolean
  signal?: AbortSignal
}

export function isMobileUpdateRoute(url: URL, method: string) {
  if (method !== 'GET') return false
  if (url.pathname === route) return !url.search
  if (url.pathname !== route + '/apk') return false
  const query = url.searchParams
  return [...query.keys()].length === 2 && /^v\d+\.\d+\.\d+$/.test(query.get('tag') ?? '') &&
    /^[a-f0-9]{64}$/.test(query.get('sha256') ?? '')
}

function failure(status: number, error: string) {
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
}

export async function handleMobileUpdateApi(
  req: Request,
  url: URL,
  context: ApiRequestContext,
  updates = service,
): Promise<Response> {
  const access = context.mobileUpdateAccess
  const bearer = req.headers.get('authorization') ?? ''
  if (!access || !/^Bearer [^\s,]+$/i.test(bearer)) return failure(401, 'PAIRING_REQUIRED')
  const isCurrent = () => {
    if (access.signal?.aborted || !access.isCurrent()) return false
    if (access.kind === 'lan') return !context.remoteDeviceId
    return access.kind === 'native' && !!context.remoteDeviceId &&
      (context.remoteDeviceExpiresAt ?? 0) > Date.now() && /^Bearer native_[a-z0-9_-]{43}$/i.test(bearer)
  }
  if (!isCurrent()) return failure(403, 'PAIRING_REVOKED')
  if (req.method !== 'GET') return failure(405, 'METHOD_NOT_ALLOWED')
  if (!isMobileUpdateRoute(url, req.method)) return failure(400, 'INVALID_UPDATE_REQUEST')
  const request = { isCurrent, signal: access.signal ? AbortSignal.any([req.signal, access.signal]) : req.signal }
  try {
    const apk = await updates.manifest(request)
    if (!isCurrent()) return failure(403, 'PAIRING_REVOKED')
    if (url.pathname === route) return Response.json(apk, { headers: { 'Cache-Control': 'no-store' } })
    if (url.searchParams.get('tag') !== apk.tag || url.searchParams.get('sha256') !== apk.sha256) {
      return failure(409, 'ANDROID_UPDATE_CHANGED')
    }
    const header = req.headers.get('range')
    const range = parseRange(header, apk.size)
    if (range === 'unsatisfiable' || (header !== null && !range)) return unsatisfiable(apk.size)
    return await updates.download(apk, range, request)
  } catch {
    if (req.signal.aborted) return new Response(null, { status: 499 })
    if (!isCurrent()) return failure(403, 'PAIRING_REVOKED')
    return failure(502, 'ANDROID_UPDATE_UNAVAILABLE')
  }
}
