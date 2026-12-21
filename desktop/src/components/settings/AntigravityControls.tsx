import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import type { AntigravityRequest, AntigravityResult } from '@/lib/desktopHost/types'

type Account = Extract<AntigravityResult, { state: 'signed-in' | 'signed-out' }>
type Release = Extract<AntigravityResult, { version: string }>
type Failure = Extract<AntigravityResult, { state: 'error' }>['reason']

export function AntigravityControls({ onUpdated }: { onUpdated: () => void }) {
  const t = useTranslation()
  const { antigravity } = getDesktopHost().runtimeDiscovery
  const [account, setAccount] = useState<Account>()
  const [release, setRelease] = useState<Release>()
  const [pending, setPending] = useState<AntigravityRequest['action']>()
  const [error, setError] = useState<Failure>()
  const [expiresAt, setExpiresAt] = useState<number>()
  const [code, setCode] = useState('')
  const attempt = useRef<string | undefined>(undefined)
  const sequence = useRef(0)

  const cancel = useCallback(() => {
    sequence.current++
    const attemptId = attempt.current
    attempt.current = undefined
    if (attemptId) void antigravity({ action: 'cancel', attemptId }).catch(() => {})
  }, [antigravity])

  useEffect(() => cancel, [cancel])

  const dismiss = useCallback((reason?: Failure) => {
    cancel()
    setPending(undefined)
    setExpiresAt(undefined)
    setCode('')
    setError(reason)
  }, [cancel])

  useEffect(() => {
    if (!expiresAt || pending === 'submit') return
    const timer = setTimeout(() => dismiss('expired'), Math.max(0, expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [expiresAt, pending, dismiss])

  async function run(request: AntigravityRequest) {
    const id = ++sequence.current
    setPending(request.action)
    setError(undefined)
    if (request.action === 'login') attempt.current = request.attemptId
    if (request.action === 'submit') setCode('')
    const result = await antigravity(request).catch((): AntigravityResult => ({ state: 'error', reason: 'unavailable' }))
    if (id !== sequence.current) return
    setPending(undefined)
    if (result.state === 'awaiting-code') {
      setExpiresAt(result.expiresAt)
      return
    }
    if (result.state === 'error') {
      if (attempt.current && result.reason !== 'invalidCode') dismiss(result.reason)
      else setError(result.reason)
      if (request.action === 'check' || request.action === 'update') setRelease(undefined)
      if (request.action === 'inspect' || request.action === 'logout') setAccount(undefined)
      return
    }
    attempt.current = undefined
    setExpiresAt(undefined)
    if (result.state === 'cancelled') return
    if (result.state === 'signed-in' || result.state === 'signed-out') {
      setAccount(result)
      if (request.action === 'submit' && result.state === 'signed-out') setError('authFailed')
    } else {
      setRelease(result)
      if (request.action === 'update') {
        setAccount(undefined)
        onUpdated()
      }
    }
  }

  const busy = Boolean(pending)
  return (
    <div className="mt-2 grid gap-2 text-xs text-[var(--color-text-secondary)]">
      {account && <p role="status" className="break-words">
        {account.state === 'signed-in'
          ? account.account ?? t('settings.runtime.antigravity.signedIn')
          : t('settings.runtime.antigravity.signedOut')}
      </p>}
      {expiresAt ? (
        <form className="grid gap-2" onSubmit={event => {
          event.preventDefault()
          if (attempt.current && code.trim() && !pending) void run({ action: 'submit', attemptId: attempt.current, code: code.trim() })
        }}>
          <Input type="password" autoComplete="off" size="md" maxLength={16_384} value={code}
            label={t('settings.runtime.antigravity.code')} onChange={event => setCode(event.target.value)}
            disabled={busy} error={error && t(`settings.runtime.antigravity.${error}`)} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="submit" loading={pending === 'submit'} disabled={!code.trim()}>{t('settings.runtime.antigravity.submit')}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => dismiss()}>{t('common.cancel')}</Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={busy} loading={pending === 'inspect'} onClick={() => void run({ action: 'inspect' })}>
            {t('settings.runtime.antigravity.inspect')}
          </Button>
          {account?.state === 'signed-out' && (
            <Button size="sm" disabled={busy} loading={pending === 'login'} onClick={() => void run({ action: 'login', attemptId: crypto.randomUUID() })}>
              {t('settings.runtime.antigravity.login')}
            </Button>
          )}
          {pending === 'login' && <Button size="sm" variant="ghost" onClick={() => dismiss()}>{t('common.cancel')}</Button>}
          {account?.state === 'signed-in' && account.canLogout && (
            <Button size="sm" variant="ghost" disabled={busy} loading={pending === 'logout'} onClick={() => void run({ action: 'logout' })}>
              {t('settings.runtime.antigravity.logout')}
            </Button>
          )}
          <Button size="sm" variant="secondary" disabled={busy} loading={pending === 'check'} onClick={() => void run({ action: 'check' })}>
            {t('settings.runtime.antigravity.check')}
          </Button>
          {release?.state === 'available' && (
            <Button size="sm" disabled={busy} loading={pending === 'update'} onClick={() => void run({ action: 'update' })}>
              {t('settings.runtime.antigravity.update', { version: release.version })}
            </Button>
          )}
        </div>
      )}
      {release && release.state !== 'available' && <p role="status">{t(`settings.runtime.antigravity.${release.state}`, { version: release.version })}</p>}
      {!expiresAt && error && <p role="alert" className="text-[var(--color-error)]">{t(`settings.runtime.antigravity.${error}`)}</p>}
    </div>
  )
}
