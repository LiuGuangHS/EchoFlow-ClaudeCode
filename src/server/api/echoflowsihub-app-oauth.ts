import { z } from 'zod'
import { isLocalAccessAuthorized } from '../localAccessAuth.js'
import { EchoFlowSiHubError, echoFlowSiHubOAuthService } from '../services/echoFlowSiHubOAuthService.js'
import { ProviderService } from '../services/providerService.js'
import { commitChannel, hasSiteSessionBridgeToken } from './echoflow.js'
import type { ApiRequestContext } from '../remoteBrowserPolicy.js'

const providers = new ProviderService()
const callbackSchema = z.strictObject({ callback: z.url().max(8192) })
const cancelSchema = z.strictObject({ state: z.string().min(1).max(1024) })
const modelsSchema = z.strictObject({
  subject: z.string().min(1),
  bindingId: z.string().min(1),
  model: z.string().min(1).optional(),
  sync: z.literal(true).optional(),
}).refine(input => !(input.model && input.sync))

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

export async function handleEchoFlowSiHubOAuthApi(req: Request, segments: string[], context: ApiRequestContext = {}) {
  const action = segments[2]
  const service = echoFlowSiHubOAuthService
  try {
    if (!context.localTrustedRequest && !isLocalAccessAuthorized(req)) return reply({ error: 'desktop_only' }, 403)
    if (!action && req.method === 'GET') return reply(await service.status())
    if (!action && req.method === 'DELETE') return reply(await service.logout())
    if (req.method !== 'POST' || segments.length !== 3) return reply({ error: 'not_found' }, 404)
    if (action === 'models') {
      const { subject, bindingId, model, sync } = modelsSchema.parse(await req.json().catch(() => null))
      const models = await service.syncModels(subject, bindingId, req.signal, model || sync ? (source, signal) => commitChannel(async () => {
        let selected = model
        if (sync) {
          const { providers: saved } = await providers.listProviders()
          const existing = saved.find(provider => {
            const credential = provider.credentialSource
            return credential?.kind === source.kind && credential.subject === subject
          })
          const credential = existing?.credentialSource
          if (credential?.kind === source.kind && credential.bindingId === bindingId) selected = existing?.models.main
        }
        if (!selected || !source.models.some(entry => entry.id === selected)) {
          throw new EchoFlowSiHubError(sync ? 'model_unavailable' : 'invalid_catalog')
        }
        signal.throwIfAborted()
        await providers.configureEchoFlowSiHub(source, selected, signal, true)
      }) : undefined)
      return reply({ models })
    }
    const browserSessionAction = action === 'browser-start' || action === 'callback' || action === 'cancel'
    if (!hasSiteSessionBridgeToken(req) && !(context.localTrustedRequest && browserSessionAction)) {
      return reply({ error: 'desktop_bridge_required' }, 403)
    }
    if (action === 'start' || action === 'browser-start') return reply(await service.start(action === 'browser-start'))
    const body: unknown = await req.json().catch(() => null)
    if (action === 'cancel') {
      await service.cancel(cancelSchema.parse(body).state)
      return reply({ ok: true })
    }
    if (action === 'callback') {
      const result = await service.complete(callbackSchema.parse(body).callback, (source, main, signal) =>
        commitChannel(() => providers.configureEchoFlowSiHub(source, main, signal)))
      if (result === 'syncFailed') return reply({ pending: true, syncFailed: true })
      return reply({ ok: true })
    }
    return reply({ error: 'not_found' }, 404)
  } catch (error) {
    if (error instanceof z.ZodError) return reply({ error: 'invalid_request' }, 400)
    const code = error instanceof EchoFlowSiHubError ? error.code : 'unavailable'
    if (code === 'model_unavailable') return reply({ error: code }, 409)
    const status = ['unavailable', 'not_configured', 'invalid_redirect_uri'].includes(code) ? 503 : 400
    return reply({ error: code }, status)
  }
}
