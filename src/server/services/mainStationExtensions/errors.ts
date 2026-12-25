export class MainStationExtensionError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message?: string,
  ) {
    super(message ? `${code}: ${message}` : code)
    this.name = 'MainStationExtensionError'
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function textField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function stringMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') out[key] = entry
  }
  return out
}

export function moduleItems(raw: unknown): unknown[] | undefined {
  if (Array.isArray(raw)) return raw
  if (isRecord(raw) && Array.isArray(raw.items)) return raw.items
  return undefined
}
