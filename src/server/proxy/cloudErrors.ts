import { CloudAuthError } from './cloudAuth.js'
import { RequestCompatibilityError } from './transform/requestCompatibility.js'

export function cloudErrorType(status: number): string {
  if (status === 401) return 'authentication_error'
  if (status === 403) return 'permission_error'
  if (status === 429) return 'rate_limit_error'
  if (status === 413) return 'request_too_large'
  if (status === 400 || status === 422) return 'invalid_request_error'
  if (status === 503 || status === 529) return 'overloaded_error'
  return 'api_error'
}

export function cloudErrorRedactor(raw: string, headers: Record<string, string>) {
  const values = new Set([raw.trim(), raw.trim().replace(/^Bearer\s+/i, '')])
  for (const [name, value] of Object.entries(headers)) {
    if (/^(?:authorization|api-key|x-goog-api-key|x-amz-security-token)$/i.test(name)) {
      values.add(value.replace(/^Bearer\s+/i, ''))
      const accessKey = /Credential=([^/]+)/.exec(value)?.[1]
      if (accessKey) values.add(accessKey)
    }
  }
  return (message: string) => {
    let safe = message
    for (const secret of values) {
      if (secret) safe = safe.replaceAll(secret, '[redacted]')
    }
    return safe.replace(/\bBearer\s+[\w.+=/-]+/gi, 'Bearer [redacted]')
      .replace(/((?:[?&]|["'\s])(?:api[_-]?key|key|access_token|token|sig|signature|x-amz-security-token)["']?\s*[:=]\s*["']?)[^"'\s,;&]+/gi, '$1[redacted]')
      .slice(0, 1000)
  }
}

export function cloudFailure(error: unknown, redact: (message: string) => string, status?: number) {
  const code = status && status >= 400 && status <= 599 ? status
    : error instanceof CloudAuthError ? 401 : error instanceof RequestCompatibilityError ? 400 : 502
  const message = redact(error instanceof Error ? error.message : String(error))
  return { status: code, body: { type: 'error', error: { type: cloudErrorType(code), message } } }
}

/** Azure converters and Vertex rawPredict emit Anthropic SSE. Only error frames may echo credentials. */
export function redactCloudStreamErrors(source: ReadableStream<Uint8Array>, redact: (value: string) => string) {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let pending = ''
  function sanitize(frame: string) {
    if (!/^event:\s*error\s*$/m.test(frame) && !/"type"\s*:\s*"error"/.test(frame)) return frame
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')
    try {
      const payload = JSON.parse(data)
      if (payload?.type !== 'error' && !payload?.error) return frame
      const safe = JSON.stringify(payload, (_key, value) => typeof value === 'string' ? redact(value) : value)
      return 'event: error\ndata: ' + safe
    } catch {
      return 'event: error\ndata: {"type":"error","error":{"type":"api_error","message":"Malformed cloud error frame"}}'
    }
  }
  return source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const frames = (pending + decoder.decode(chunk, { stream: true })).split(/\r?\n\r?\n/)
      pending = frames.pop()!
      for (const frame of frames) controller.enqueue(encoder.encode(sanitize(frame) + '\n\n'))
    },
    flush(controller) {
      pending += decoder.decode()
      if (pending) controller.enqueue(encoder.encode(sanitize(pending)))
    },
  }))
}
