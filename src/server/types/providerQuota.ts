export type QuotaProviderId = 'grok-official' | 'deepseek-account'

export type ProviderWallet = { currency: 'USD' | 'CNY'; balance: string }

export type ProviderQuota = {
  providerId: QuotaProviderId
  signedIn: boolean
  status: 'ok' | 'signed_out' | 'local_only' | 'rate_limited' | 'unavailable' | 'unauthorized'
  fetchedAt?: string
  httpStatus?: number
  rateLimitedUntil?: string
  planLabel?: string
  noticeCode?: 'grok_team_no_personal_quota'
  windows: Array<{
    id: 'seven_day' | 'current_period'
    usedPercent: number
    remainingPercent: number
    resetsAt: string
    periodMs: number
  }>
  onDemandCapCents?: number
  balance?: { normalWallets: ProviderWallet[]; bonusWallets: ProviderWallet[] }
}
