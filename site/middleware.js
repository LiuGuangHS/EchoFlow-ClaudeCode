export const config = { matcher: ['/oauth/callback'] }

// The Makers Node request logger includes the full upstream URL. Keep the
// browser's query on the edge and pass it only as an internal request header.
export function middleware({ request, next, rewrite }) {
  const url = new URL(request.url)
  if (url.pathname !== '/oauth/callback') return next()
  if (request.method !== 'GET' || url.origin !== 'https://code.echoflow.cn' ||
      request.headers.has('x-echoflowsihub-callback') || url.search.length > 8192) {
    return new Response(null, { status: 400, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
  }
  if (!url.search) return next()

  // Makers handles request overrides after URL rewrites. Only copy the
  // request override marker, never a response header containing the query.
  const target = rewrite('/oauth/callback')
  const override = next({ request: { headers: { 'x-echoflowsihub-callback': url.search } } })
  const patch = override.headers.get('x-middleware-request-headers')
  if (!patch) return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  target.headers.set('x-middleware-request-headers', patch)
  return target
}
