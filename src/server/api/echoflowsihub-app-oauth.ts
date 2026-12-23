import { z } from 'zod'
import { isLocalAccessAuthorized } from '../localAccessAuth.js'
import { EchoFlowSiHubError, echoFlowSiHubOAuthService } from '../services/echoFlowSiHubOAuthService.js'
import { ProviderService } from '../services/providerService.js'
import { hasSiteSessionBridgeToken } from './echoflow.js'

const providers = new ProviderService()
const callbackSchema = z.strictObject({ callback: z.url().max(8192) })
const cancelSchema = z.strictObject({ state: z.string().min(1).max(1024) })

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

export async function handleEchoFlowSiHubOAuthApi(req: Request, segments: string[]) {
  const action = segments[2]
  const service = echoFlowSiHubOAuthService
  try {
    if (!isLocalAccessAuthorized(req)) return reply({ error: 'desktop_only' }, 403)
    if (!action && req.method === 'GET') return reply(await service.status())
    if (!action && req.method === 'DELETE') return reply(await service.logout())
    if (req.method !== 'POST' || segments.length !== 3) return reply({ error: 'not_found' }, 404)
    if (!hasSiteSessionBridgeToken(req)) return reply({ error: 'desktop_bridge_required' }, 403)
    if (action === 'start') return reply(await service.start())
    const body: unknown = await req.json().catch(() => null)
    if (action === 'cancel') {
      service.cancel(cancelSchema.parse(body).state)
      return reply({ ok: true })
    }
    if (action === 'callback') {
      await service.complete(callbackSchema.parse(body).callback, (source, main, signal) =>
        providers.configureEchoFlowSiHub(source, main, signal))
      return reply({ ok: true })
    }
    return reply({ error: 'not_found' }, 404)
  } catch (error) {
    if (error instanceof z.ZodError) return reply({ error: 'invalid_request' }, 400)
    const code = error instanceof EchoFlowSiHubError ? error.code : 'unavailable'
    const status = ['unavailable', 'not_configured', 'invalid_redirect_uri'].includes(code) ? 503 : 400
    return reply({ error: code }, status)
  }
}
