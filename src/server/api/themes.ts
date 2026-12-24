import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { isThemeObject, MAX_THEME_BYTES, ThemeValidationError } from '../services/themeSchema.js'
import { ThemeService } from '../services/themeService.js'

export async function handleThemesApi(req: Request, _url: URL, segments: string[]): Promise<Response> {
  try {
    const action = segments[2]
    const headers = { 'Cache-Control': 'no-store' }
    const wrongMethod = new ApiError(405, 'Method not allowed', 'METHOD_NOT_ALLOWED')
    if (!action && segments.length <= 3) {
      if (req.method !== 'GET') throw wrongMethod
      return Response.json(await ThemeService.read(), { headers })
    }
    if (segments.length > 3 || (action !== 'save' && action !== 'delete' && action !== 'apply')) {
      throw ApiError.notFound('Unknown theme endpoint')
    }
    if (req.method !== 'POST') throw wrongMethod
    const tooLarge = new ApiError(413, 'Theme too large', 'THEME_TOO_LARGE')
    if (Number(req.headers.get('content-length')) > MAX_THEME_BYTES) throw tooLarge
    const bytes = await req.arrayBuffer()
    if (bytes.byteLength > MAX_THEME_BYTES) throw tooLarge
    const body: unknown = JSON.parse(new TextDecoder().decode(bytes))
    if (!isThemeObject(body)) throw new ThemeValidationError()
    return Response.json(await ThemeService.update(action, body), { headers })
  } catch (error) {
    if (error instanceof ThemeValidationError && error.code === 'contrast') {
      return errorResponse(new ApiError(400, 'Theme text contrast must be at least 4.5:1', 'THEME_CONTRAST'))
    }
    if (error instanceof SyntaxError || error instanceof ThemeValidationError) {
      return errorResponse(ApiError.badRequest('Invalid theme'))
    }
    return errorResponse(error)
  }
}
