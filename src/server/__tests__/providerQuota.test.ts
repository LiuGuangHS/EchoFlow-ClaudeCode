import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleApiRequest } from '../router.js'
import { hahaGrokOAuthService } from '../services/hahaGrokOAuthService.js'
import { hahaDeepSeekOAuthService } from '../services/hahaDeepSeekOAuthService.js'
import { GROK_CLI_VERSION } from '../../services/grokAuth/fetch.js'

const grok = 'grok-official'
const deepseek = 'deepseek-account'
const period = { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: '2026-12-21T00:00:00Z', end: '2026-12-28T00:00:00Z' }
const grant = { issuer: 'https://platform.deepseek.com', deviceId: 'fixture', token: 'fixture-wallet' }

async function quota(provider: string, refresh = false, remoteBrowser = false) {
  const url = new URL('/api/providers/' + provider + '/quota' + (refresh ? '?refresh=1' : ''), 'http://localhost')
  const response = await handleApiRequest(new Request(url), url, { remoteBrowser })
  return { status: response.status, data: await response.json() }
}

describe('official provider quota via router', () => {
  let home: string
  let previous: Record<string, string | undefined>
  let clock: number
  const restore: Array<() => void> = []
  let account: string | null
  let deepSeekIssuer: string
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'provider-quota-'))
    previous = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }
    process.env.HOME = process.env.CLAUDE_CONFIG_DIR = home
    clock = Date.parse('2026-12-23T12:00:00Z')
    account = 'fixture-' + crypto.randomUUID()
    deepSeekIssuer = grant.issuer
    const time = spyOn(Date, 'now').mockImplementation(() => clock)
    const grokToken = spyOn(hahaGrokOAuthService, 'ensureFreshTokens').mockImplementation(async () => account
      ? { accessToken: account, refreshToken: 'fixture-refresh', email: null, expiresAt: null } : null)
    const walletToken = spyOn(hahaDeepSeekOAuthService, 'loadTokens').mockImplementation(async () => account
      ? { ...grant, issuer: deepSeekIssuer, token: account } : null)
    restore.push(() => time.mockRestore(), () => grokToken.mockRestore(), () => walletToken.mockRestore())
  })
  afterEach(async () => {
    for (const dispose of restore.splice(0)) dispose()
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(home, { recursive: true, force: true })
  })
  function stub(callback: (url: string, headers: Headers) => Response | Promise<Response>) {
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url, init) => {
      expect(init?.redirect).toBe('error')
      expect(init?.signal).toBeDefined()
      return callback(String(url), new Headers(init?.headers))
    }) as typeof fetch)
    restore.push(() => fetchSpy.mockRestore())
    return fetchSpy
  }

  test('Grok uses the official identity and coalesces reads, including zero credits omitted by proto-JSON', async () => {
    let used: number | undefined
    const fetchSpy = stub((url, headers) => {
      expect(headers.get('authorization')).toBe('Bearer ' + account)
      expect(headers.get('x-grok-client-version')).toBe(GROK_CLI_VERSION)
      expect(headers.get('x-xai-token-auth')).toBe('xai-grok-cli')
      expect(headers.get('accept')).toBe('application/json')
      if (url === 'https://cli-chat-proxy.grok.com/v1/settings') return Response.json({ subscription_tier_display: 'SuperGrok' })
      expect(url).toBe('https://cli-chat-proxy.grok.com/v1/billing?format=credits')
      return Response.json({ config: { currentPeriod: period, creditUsagePercent: used, onDemandCap: { val: '5000' } } })
    })
    const [first, second] = await Promise.all([quota(grok), quota(grok)])
    expect(first).toMatchObject({ status: 200, data: {
      providerId: grok, status: 'ok', planLabel: 'SuperGrok', onDemandCapCents: 5000,
      windows: [{ id: 'seven_day', usedPercent: 0, remainingPercent: 100, resetsAt: '2026-12-28T00:00:00.000Z' }],
    } })
    expect(second).toEqual(first)
    expect(await quota(grok, true)).toEqual(first)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    clock += 60_000
    used = 25
    expect((await quota(grok, true)).data.windows[0].remainingPercent).toBe(75)
    expect(fetchSpy).toHaveBeenCalledTimes(3)
  })

  test('Grok team 412 has no personal allowance and malformed periods do not become zero usage', async () => {
    let team = true
    stub(url => url.endsWith('/settings') ? Response.json({ subscription_tier_display: 'Grok Business' })
      : team ? new Response(null, { status: 412 }) : Response.json({ config: { currentPeriod: { ...period, end: period.start } } }))
    expect((await quota(grok)).data).toMatchObject({ status: 'local_only', noticeCode: 'grok_team_no_personal_quota', windows: [] })
    team = false
    clock += 301_000
    expect((await quota(grok)).data).toMatchObject({ status: 'unavailable', windows: [] })
  })

  test('DeepSeek preserves precise wallet strings, rate limit deadlines and account-local stale balances', async () => {
    let status = 200
    const fetchSpy = stub((url, headers) => {
      expect(url).toBe(grant.issuer + '/api/v0/users/get_user_summary')
      expect(headers.get('x-dsh-auth-token')).toBe(account)
      expect(headers.has('x-client-version')).toBe(true)
      if (status !== 200) return new Response('upstream ' + account, { status, headers: { 'retry-after': '120' } })
      return Response.json({ code: 0, data: { biz_code: 0, biz_data: {
        normal_wallets: [{ currency: 'CNY', balance: '0E-16' }, { currency: 'USD', balance: '10.002' }],
        bonus_wallets: [{ currency: 'CNY', balance: '12.30' }], extra: account,
      } } })
    })
    const first = await quota(deepseek)
    expect(first).toMatchObject({ status: 200, data: { status: 'ok', balance: {
      normalWallets: [{ currency: 'CNY', balance: '0E-16' }, { currency: 'USD', balance: '10.002' }],
      bonusWallets: [{ currency: 'CNY', balance: '12.30' }],
    } } })
    expect(JSON.stringify(first)).not.toContain(account!)
    clock += 301_000
    status = 429
    const limited = await quota(deepseek)
    expect(limited.data).toMatchObject({ status: 'rate_limited', rateLimitedUntil: new Date(clock + 120_000).toISOString(), balance: first.data.balance })
    clock += 60_000
    expect(await quota(deepseek, true)).toEqual(limited)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    clock += 61_000
    status = 503
    expect((await quota(deepseek, true)).data).toMatchObject({ status: 'unavailable', balance: first.data.balance })
    account = 'fixture-new'
    status = 401
    const switched = await quota(deepseek)
    expect(switched.data).toMatchObject({ httpStatus: 401 })
    expect(switched.data.balance).toBeFalsy()
    expect(JSON.stringify(switched)).not.toContain(account)
  })

  test('a failed credential read clears old quota without exposing account service details', async () => {
    const upstream = stub(() => Response.json({ code: 0, data: { biz_code: 0, biz_data: {
      normal_wallets: [{ currency: 'CNY', balance: '123.45' }], bonus_wallets: [],
    } } }))
    expect((await quota(deepseek)).data.status).toBe('ok')
    const load = spyOn(hahaDeepSeekOAuthService, 'loadTokens')
    load.mockRejectedValueOnce(new Error('fixture-private-detail'))
    const failed = await quota(deepseek)
    expect(failed).toMatchObject({ status: 200, data: { status: 'unavailable', windows: [] } })
    expect(JSON.stringify(failed)).not.toContain('fixture-private-detail')
    expect(failed.data.balance).toBeUndefined()
    expect((await quota(deepseek)).data.status).toBe('ok')
    expect(upstream).toHaveBeenCalledTimes(2)
  })

  test('a delayed response cannot repopulate another account, signed-out and remote calls make no requests', async () => {
    const pending = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    const fetchSpy = stub(() => { started.resolve(); return pending.promise })
    const old = quota(deepseek)
    await Promise.race([started.promise, old])
    account = null
    expect((await quota(deepseek)).data.signedIn).toBe(false)
    pending.resolve(Response.json({ code: 0, data: { biz_code: 0, biz_data: {
      normal_wallets: [{ currency: 'CNY', balance: '999' }], bonus_wallets: [],
    } } }))
    expect(JSON.stringify(await old)).not.toContain('999')
    expect((await quota(grok)).data.signedIn).toBe(false)
    expect((await quota(grok, false, true)).status).toBe(403)
    expect((await quota('custom')).status).toBe(404)
    account = 'fixture-wrong-issuer'
    deepSeekIssuer = 'https://unexpected.invalid'
    expect((await quota(deepseek)).data.signedIn).toBe(false)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })
})
