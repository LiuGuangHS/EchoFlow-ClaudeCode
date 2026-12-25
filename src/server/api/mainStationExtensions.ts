import { MainStationContentClient, MainStationContentError } from '../services/mainStationContent/contentClient.js'
import { getConnectorDetail, installConnector, listConnectors } from '../services/mainStationExtensions/connectors.js'
import { MainStationExtensionError, isRecord } from '../services/mainStationExtensions/errors.js'
import { listHomeScenes, listPlaybooks, preparePlaybook } from '../services/mainStationExtensions/playbooks.js'
import { errorResponse } from '../middleware/errorHandler.js'
import type { ApiRequestContext } from '../remoteBrowserPolicy.js'

export type MainStationExtensionApiDeps = {
  createClient?: () => MainStationContentClient
}

const defaultDeps: Required<MainStationExtensionApiDeps> = {
  createClient: () => new MainStationContentClient(),
}

function errorBody(code: string, message?: string): Response {
  return Response.json({ error: code, ...(message ? { message } : {}) }, { status: code === 'MAIN_STATION_AUTH_REQUIRED' ? 401 : 500 })
}

function handleError(error: unknown): Response {
  if (error instanceof MainStationExtensionError) {
    return Response.json(
      { error: error.code, ...(error.status === 500 ? { message: error.message } : { detail: error.message }) },
      { status: error.status },
    )
  }
  if (error instanceof MainStationContentError) {
    if (error.code === 'auth_required') return errorBody('MAIN_STATION_AUTH_REQUIRED')
    if (error.code === 'not_found') return Response.json({ error: 'MAIN_STATION_NOT_FOUND' }, { status: 404 })
    const status = error.status && error.status >= 400 && error.status < 600 && error.status !== 401 ? error.status : 502
    return Response.json({ error: 'MAIN_STATION_UNAVAILABLE', detail: error.detail ?? error.code }, { status })
  }
  return errorResponse(error)
}

async function parseBody(req: Request): Promise<Record<string, unknown>> {
  if (!req.body) return {}
  try {
    const value = await req.json() as unknown
    return isRecord(value) ? value : {}
  } catch {
    return {}
  }
}

export async function handleMainStationExtensionsApi(
  req: Request,
  url: URL,
  segments: string[],
  context: ApiRequestContext = {},
  deps: MainStationExtensionApiDeps = {},
): Promise<Response> {
  const createClient = deps.createClient ?? defaultDeps.createClient
  const parts = segments.slice(2)
  try {
    if (context.remoteBrowser && req.method !== 'GET') {
      return Response.json({ error: 'desktop_only' }, { status: 403 })
    }
    if (parts[0] === 'connectors') {
      const slug = parts[1]
      const action = parts[2]
      if (req.method === 'GET' && !slug && parts.length === 1) {
        const result = await listConnectors(createClient(), url.searchParams.get('refresh') === '1')
        return Response.json(result)
      }
      if (req.method === 'GET' && slug && parts.length === 2) {
        return Response.json(await getConnectorDetail(createClient(), slug))
      }
      if (req.method === 'POST' && slug && action === 'install' && parts.length === 3) {
        const body = await parseBody(req)
        const result = await installConnector(createClient(), slug, {
          ...(typeof body.tokenValue === 'string' ? { tokenValue: body.tokenValue } : {}),
          ...(typeof body.nameOverride === 'string' ? { nameOverride: body.nameOverride } : {}),
        })
        return Response.json(result)
      }
    }

    if (parts[0] === 'home-scenes' && parts.length === 1 && req.method === 'GET') {
      return Response.json(await listHomeScenes(createClient(), url.searchParams.get('refresh') === '1'))
    }

    if (parts[0] === 'playbooks') {
      if (parts.length === 1 && req.method === 'GET') {
        const expertSlug = url.searchParams.get('expertSlug') ?? undefined
        return Response.json(await listPlaybooks(createClient(), expertSlug))
      }
      if (parts[2] === 'prepare' && parts.length === 3 && req.method === 'POST') {
        return Response.json(await preparePlaybook(createClient(), parts[1] ?? ''))
      }
    }

    return Response.json({ error: 'NOT_FOUND' }, { status: 404 })
  } catch (error) {
    return handleError(error)
  }
}
