import { timingSafeEqual } from 'node:crypto'
import { isLoopbackHost } from './h5AccessPolicy.js'
import { currentEnvName, readEnvWithLegacy } from '../shared/brandCompatibility.js'
import { isMobileSidecar, mobileInstanceId } from '../utils/desktopBundledCli.js'
import { validateUuid } from '../utils/uuid.js'

export const LOCAL_ACCESS_TOKEN_ENV = currentEnvName('LOCAL_ACCESS_TOKEN')
export const PET_ACCESS_TOKEN_ENV = currentEnvName('PET_ACCESS_TOKEN')
/** Per-launch credential of the desktop's P2P endpoint link (set by Electron). */
export const P2P_ENDPOINT_TOKEN_ENV = currentEnvName('P2P_ENDPOINT_TOKEN')

function configuredAccessToken(envName: string): string | null {
  const suffix = envName.startsWith('ECHOFLOW_') ? envName.slice('ECHOFLOW_'.length) : envName
  const token = readEnvWithLegacy(process.env, suffix)?.trim()
  return token || null
}

function configuredLocalAccessToken(): string | null {
  return configuredAccessToken(LOCAL_ACCESS_TOKEN_ENV)
}

function configuredPetAccessToken(): string | null {
  return configuredAccessToken(PET_ACCESS_TOKEN_ENV)
}

function tokensEqual(actual: string, expected: string): boolean {
  const actualBuffer = Buffer.from(actual)
  const expectedBuffer = Buffer.from(expected)
  return actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
}

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get('Authorization')
  if (!authorization) return null
  const [scheme, token] = authorization.split(' ')
  return scheme === 'Bearer' && token ? token : null
}

export function hasConfiguredLocalAccessToken(): boolean {
  return configuredLocalAccessToken() !== null
}

export function hasConfiguredPetAccessToken(): boolean {
  return configuredPetAccessToken() !== null
}

export function isLocalAccessAuthorized(
  request: Request,
  tokenOverride?: string | null,
): boolean {
  const expected = configuredLocalAccessToken()
  if (!expected) return false

  const candidate = tokenOverride ?? bearerToken(request)
  return candidate ? tokensEqual(candidate, expected) : false
}

const mobileReads = new Set([
  '/api/status', '/api/providers', '/api/providers/presets', '/api/models', '/api/models/current',
  '/api/effort', '/api/permissions/mode', '/api/sessions', '/api/sessions/mobile-status',
  '/api/sessions/recent-projects', '/api/skills/commands', '/api/skills/mentions',
])

function isMobileRuntimeRoute(method: string, path: string): boolean {
  if (method === 'POST') {
    return path === '/api/providers' || path === '/api/sessions' ||
      /^\/api\/providers\/[\w~-]+\/activate$/.test(path) ||
      /^\/proxy\/(?:providers\/[\w~-]+\/)?v1\/messages$/.test(path)
  }
  if (method === 'PUT') return path === '/api/models/current' || path === '/api/effort' ||
    Boolean(validateUuid(/^\/api\/providers\/([^/]+)$/.exec(path)?.[1]))
  const session = /^\/api\/sessions\/([^/]+)(?:\/(.+))?$/.exec(path)
  if (session && validateUuid(session[1])) {
    const part = session[2]
    if (!part) return ['GET', 'PATCH', 'DELETE'].includes(method)
    if (method === 'PATCH') return part === 'archive'
    return method === 'GET' && /^(messages|summary|slash-commands|inspection|background-tasks|media-image|tool-images\/[\w-]+\/\d+|turn-checkpoints(?:\/diff)?|workspace\/(tree|file|status|download))$/.test(part)
  }
  return method === 'GET' && (mobileReads.has(path) || /^\/(?:ws|sdk)\/[\w-]{1,64}$/.test(path))
}

export function createMobileRuntimeAccess(host: string) {
  if (!isMobileSidecar()) return null
  const instanceId = mobileInstanceId()
  if (!instanceId) throw new Error('Invalid ECHOFLOW_MOBILE_INSTANCE')
  if (host !== '127.0.0.1') throw new Error('Mobile server requires 127.0.0.1')
  if (process.env.SERVER_AUTH_REQUIRED !== '1') throw new Error('Mobile server requires SERVER_AUTH_REQUIRED=1')
  const credential = process.env[LOCAL_ACCESS_TOKEN_ENV]
  if (!credential || /[\s,]/.test(credential)) throw new Error('Invalid ECHOFLOW_LOCAL_ACCESS_TOKEN')

  return {
    instanceId,
    reject(req: Request, url: URL, address: string | undefined, port: number): Response | null {
      const origin = req.headers.get('Origin')
      if (
        address !== host || url.origin !== `http://${host}:${port}` || (origin && origin !== url.origin) ||
        ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'via']
          .some(name => req.headers.has(name))
      ) {
        return Response.json({ error: 'Forbidden' }, { status: 403 })
      }
      if (!isMobileRuntimeRoute(req.method, url.pathname)) {
        return Response.json({ error: 'Not Found' }, { status: 404 })
      }
      // Force-auth also accepts model and H5 keys. This listener accepts only
      // the launcher's bearer. The SDK query token independently proves ownership.
      const sdk = url.pathname.startsWith('/sdk/')
      if (
        process.env[LOCAL_ACCESS_TOKEN_ENV] !== credential ||
        !/^Bearer [^\s,]+$/.test(req.headers.get('Authorization') ?? '') ||
        !isLocalAccessAuthorized(req) ||
        url.searchParams.has('localToken') ||
        (sdk ? url.searchParams.size !== 1 || !url.searchParams.has('token') : url.searchParams.has('token'))
      ) return Response.json({ error: 'Unauthorized' }, { status: 401 })
      return null
    },
  }
}

/**
 * The desktop's WebRTC endpoint (a hidden window) relays P2P frames only, so it
 * holds its own token instead of the local access token that opens every
 * local API. Loopback only; without the variable the link stays closed.
 */
export function isP2PEndpointAuthorized(token: string | null, address: string): boolean {
  const expected = configuredAccessToken(P2P_ENDPOINT_TOKEN_ENV)
  return !!expected && !!token && isLoopbackHost(address) && tokensEqual(token, expected)
}

export function isPetAccessAuthorized(
  request: Request,
  tokenOverride?: string | null,
): boolean {
  const expected = configuredPetAccessToken()
  if (!expected) return false

  const candidate = tokenOverride ?? bearerToken(request)
  return candidate ? tokensEqual(candidate, expected) : false
}
