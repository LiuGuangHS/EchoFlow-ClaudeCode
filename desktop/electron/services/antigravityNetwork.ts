import { antigravityEnvironment } from '../../../src/shared/antigravityEnvironment'
import { SystemProxyBridge } from './systemProxyBridge'
import { readEnvWithLegacy } from '../../../src/shared/brandCompatibility'

export type SystemProxyResolver = (url: string) => Promise<string>

async function resolveDesktopProxy(url: string) {
  const { session } = await import('electron')
  return session.defaultSession.resolveProxy(url)
}

// A managed command runs outside the server sidecar. Use the same Chromium
// per-target PAC resolver for its lifetime, including the browser code exchange.
export function antigravityBridge(source: NodeJS.ProcessEnv, resolver?: SystemProxyResolver) {
  if (readEnvWithLegacy(source, 'SYSTEM_PROXY_URL') || readEnvWithLegacy(source, 'SYSTEM_PROXY_ERROR')) return
  if (source.HTTP_PROXY || source.http_proxy || source.HTTPS_PROXY || source.https_proxy || source.ALL_PROXY || source.all_proxy) return
  if (!resolver && !process.versions.electron) return
  return new SystemProxyBridge(resolver ?? resolveDesktopProxy)
}

export function antigravityCommandEnv(source: NodeJS.ProcessEnv, bridge?: string) {
  const env: NodeJS.ProcessEnv = antigravityEnvironment(source)
  if (source.AGY_CLI_AUTO_COMPACT_OVERRIDE) env.AGY_CLI_AUTO_COMPACT_OVERRIDE = source.AGY_CLI_AUTO_COMPACT_OVERRIDE
  const system = bridge ?? readEnvWithLegacy(source, 'SYSTEM_PROXY_URL')
  if (system) {
    const url = new URL(system)
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('Invalid desktop proxy bridge')
    }
  } else if (readEnvWithLegacy(source, 'SYSTEM_PROXY_ERROR')) {
    throw new Error('Desktop proxy unavailable')
  }
  // Go's HTTP proxy lookup does not use ALL_PROXY. Keep remote DNS on the
  // SOCKS path and propagate both casings to the CLI and its updater.
  const all = system || env.ALL_PROXY || env.all_proxy
  const proxies = {
    HTTP_PROXY: system || env.HTTP_PROXY || env.http_proxy || all,
    HTTPS_PROXY: system || env.HTTPS_PROXY || env.https_proxy || all,
    ALL_PROXY: all,
  }
  for (const [key, value] of Object.entries(proxies)) {
    if (value) env[key] = env[key.toLowerCase()] = value.replace(/^socks5h:\/\//i, 'socks5://')
  }
  if (proxies.HTTP_PROXY || proxies.HTTPS_PROXY) {
    const bypass = (env.NO_PROXY || env.no_proxy || '').split(/[,\s]+/).filter(Boolean)
    env.NO_PROXY = env.no_proxy = [...new Set([...bypass, 'localhost', '127.0.0.1', '::1'])].join(',')
  }
  return env
}
