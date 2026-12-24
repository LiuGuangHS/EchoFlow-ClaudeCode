import { z } from 'zod/v4'
import { generateCodeChallenge, generateCodeVerifier, generateState } from '../../services/oauth/crypto.js'
import { buildAuthUrl, exchangeCodeForTokens, fetchProfileInfo, parseScopes } from '../../services/oauth/client.js'
import {
  buildOpenAIAuthorizeUrl, exchangeOpenAICodeForTokens, normalizeOpenAITokens, OPENAI_CODEX_OAUTH_PORT,
  OPENAI_CODEX_REDIRECT_PATH,
} from '../../services/openaiAuth/client.js'
import { buildGrokAuthorizeUrl, exchangeGrokCodeForTokens, generateGrokNonce, normalizeGrokTokens } from '../../services/grokAuth/client.js'
import {
  cancelDeepSeekAuth, DEEPSEEK_CALLBACK_PATH, exchangeDeepSeekCode, getDeepSeekPlatformOrigin, initDeepSeekAuth,
  logoutDeepSeekAccount, resolveDeepSeekClientIdentity,
} from '../../services/deepseekAuth/client.js'
import { echoFlowOAuthService } from './echoFlowOAuthService.js'
import { echoFlowOpenAIOAuthService } from './echoFlowOpenAIOAuthService.js'
import { echoFlowGrokOAuthService } from './echoFlowGrokOAuthService.js'
import { hahaDeepSeekOAuthService } from './hahaDeepSeekOAuthService.js'
import { getNetworkProxyUrl, loadNetworkSettings } from './networkSettings.js'
import { remoteHostIdentity } from './remoteHostDiagnostics.js'
import type { RemoteLoginProvider } from './remoteHostProtocol.js'

const start = z.strictObject({
  provider: z.enum(['claude', 'openai', 'grok', 'deepseek']), port: z.number().int().min(1024).max(65535),
})
const reference = z.strictObject({ state: z.string().min(16).max(256) })
const finish = reference.extend({ code: z.string().min(1).max(8192) })

type Flow = {
  authorizeUrl: string
  ttlMs?: number
  cancel?(): Promise<void>
  exchange(code: string, signal: AbortSignal): Promise<void>
}

/** The verifier and resulting account grant live exclusively on the selected host. */
async function createFlow(provider: RemoteLoginProvider, port: number, state: string): Promise<Flow> {
  const codeVerifier = generateCodeVerifier()
  const codeChallenge = generateCodeChallenge(codeVerifier)
  const proxyUrl = getNetworkProxyUrl(await loadNetworkSettings())
  if (provider === 'claude') {
    return {
      authorizeUrl: buildAuthUrl({ codeChallenge, port, state, isManual: false, loginWithClaudeAi: true }),
      async exchange(code, signal) {
        const response = await exchangeCodeForTokens(code, state, codeVerifier, port, false, undefined, { proxyUrl })
        const profile = await fetchProfileInfo(response.access_token, { proxyUrl })
        signal.throwIfAborted()
        await echoFlowOAuthService.saveTokens({
          accessToken: response.access_token, refreshToken: response.refresh_token ?? null,
          expiresAt: Date.now() + response.expires_in * 1000, scopes: parseScopes(response.scope),
          subscriptionType: profile.subscriptionType,
        })
      },
    }
  }
  if (provider === 'openai') {
    if (port !== OPENAI_CODEX_OAUTH_PORT) throw new Error('Unexpected callback port')
    const redirectUri = 'http://localhost:' + port + OPENAI_CODEX_REDIRECT_PATH
    return {
      authorizeUrl: buildOpenAIAuthorizeUrl({ state, codeVerifier, redirectUri }),
      async exchange(code, signal) {
        const tokens = normalizeOpenAITokens(await exchangeOpenAICodeForTokens({ code, codeVerifier, redirectUri, proxyUrl }))
        signal.throwIfAborted()
        await echoFlowOpenAIOAuthService.saveTokens({ ...tokens, email: tokens.email ?? null, accountId: tokens.accountId ?? null })
      },
    }
  }
  if (provider === 'grok') {
    const redirectUri = 'http://127.0.0.1:' + port + '/callback'
    return {
      authorizeUrl: buildGrokAuthorizeUrl({ state, codeVerifier, redirectUri, nonce: generateGrokNonce() }),
      async exchange(code, signal) {
        const tokens = normalizeGrokTokens(await exchangeGrokCodeForTokens({ code, codeVerifier, redirectUri, proxyUrl }))
        signal.throwIfAborted()
        await echoFlowGrokOAuthService.saveTokens({ ...tokens, email: tokens.email ?? null })
      },
    }
  }
  const redirectUri = 'http://127.0.0.1:' + port + DEEPSEEK_CALLBACK_PATH
  const identity = resolveDeepSeekClientIdentity()
  const init = await initDeepSeekAuth({ codeChallenge, state, redirectUri, identity, proxyUrl })
  return {
    authorizeUrl: init.authorizeUrl, ttlMs: init.expiresInSeconds * 1000,
    cancel: () => cancelDeepSeekAuth({ authorizeId: init.authorizeId, codeVerifier, identity, proxyUrl }),
    async exchange(code, signal) {
      const deviceId = remoteHostIdentity()
      const grant = await exchangeDeepSeekCode({ code, codeVerifier, redirectUri, deviceId, identity, proxyUrl })
      try {
        signal.throwIfAborted()
        await hahaDeepSeekOAuthService.saveTokens({
          token: grant.token, name: grant.name, contact: grant.contact, issuer: getDeepSeekPlatformOrigin(), deviceId,
        })
      } catch (error) {
        void logoutDeepSeekAccount(grant.token, { identity, proxyUrl }).catch(() => {})
        throw error
      }
    },
  }
}

export function createRemoteLogin(prepare = createFlow) {
  const attempts = new Map<RemoteLoginProvider, { state: string; device: string; grant: AbortSignal; dispose: () => Promise<void>; flow?: Flow; consumed: boolean }>()
  return async (path: string, input: unknown, device: string, grant: AbortSignal, signal: AbortSignal) => {
    signal.throwIfAborted()
    grant.throwIfAborted()
    if (path === '/login/start') {
      const { provider, port } = start.parse(input)
      if (attempts.has(provider)) throw new Error('Login already pending')
      const state = generateState()
      let timer: ReturnType<typeof setTimeout>
      const dispose = async () => {
        if (attempts.get(provider) !== attempt) return
        attempts.delete(provider)
        grant.removeEventListener('abort', dispose)
        clearTimeout(timer)
        if (!attempt.consumed) await attempt.flow?.cancel?.().catch(() => {})
      }
      const attempt = { state, device, grant, dispose, consumed: false, flow: undefined as Flow | undefined }
      attempts.set(provider, attempt)
      grant.addEventListener('abort', dispose, { once: true })
      try {
        const flow = await prepare(provider, port, state)
        if (grant.aborted || signal.aborted || attempts.get(provider) !== attempt) {
          void flow.cancel?.().catch(() => {})
          throw new Error('Login cancelled')
        }
        attempt.flow = flow
        timer = setTimeout(dispose, Math.min(flow.ttlMs ?? Infinity, 300_000))
        timer.unref?.()
        return { authorizeUrl: flow.authorizeUrl, state }
      } catch (error) {
        await dispose()
        throw error
      }
    }
    if (path !== '/login/cancel' && path !== '/login/complete') throw new Error('Unknown action')
    const request: { state: string; code?: string } = path === '/login/cancel' ? reference.parse(input) : finish.parse(input)
    const attempt = [...attempts.values()].find(item => item.state === request.state && item.device === device && item.grant === grant)
    if (!attempt?.flow || attempt.consumed) throw new Error('Unknown login')
    if (request.code === undefined) {
      await attempt.dispose()
      return { ok: true }
    }
    attempt.consumed = true
    try {
      await attempt.flow.exchange(request.code, AbortSignal.any([grant, signal]))
      return { ok: true }
    } finally { await attempt.dispose() }
  }
}
