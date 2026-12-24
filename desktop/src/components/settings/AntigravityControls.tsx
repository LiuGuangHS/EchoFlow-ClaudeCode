import { useCallback, useEffect, useRef, useState } from 'react'
import { isModelReasoningEffort } from '../../../../src/shared/modelReasoning'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import type { AntigravityRequest, AntigravityResult } from '@/lib/desktopHost/types'
import type { AntigravityAccount } from '@/types/antigravity'

type Account = AntigravityAccount | Extract<AntigravityResult, { state: 'signed-out' }>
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
      if (request.action === 'check' || request.action === 'update' || result.reason === 'missing') setRelease(undefined)
      if (request.action === 'inspect' || request.action === 'logout' || request.action === 'update' || result.reason === 'missing' ||
          (request.action === 'submit' && result.reason !== 'invalidCode')) setAccount(undefined)
      return
    }
    attempt.current = undefined
    setExpiresAt(undefined)
    if (result.state === 'cancelled') {
      setAccount(undefined)
      setRelease(current => current?.state === 'updated' ? current : undefined)
      return
    }
    if (result.state === 'signed-in' || result.state === 'signed-out') {
      setAccount(result)
      if (request.action === 'submit' && result.state === 'signed-out') setError('authFailed')
    } else {
      setRelease(result)
      if (request.action === 'update') {
        setAccount(undefined)
        onUpdated()
        if (account) void run({ action: 'inspect' })
      }
    }
  }

  const busy = Boolean(pending)
  const signedIn = account?.state === 'signed-in' ? account : undefined
  const currentModel = signedIn?.models?.find(model => model.id === signedIn.currentModelId)
  const effort = signedIn?.currentEffortLevel
  const effortLabel = effort && isModelReasoningEffort(effort) ? t(`settings.general.effort.${effort}`) : effort
  const details = [signedIn?.tierName, signedIn?.version].filter(Boolean).join(' · ')
  return (
    <div className="mt-2 grid min-w-0 gap-2 text-xs text-[var(--color-text-secondary)]">
      {account && <p role="status" className="break-words">
        {account.state === 'signed-in'
          ? account.account ?? t('settings.runtime.antigravity.signedIn')
          : t('settings.runtime.antigravity.signedOut')}
      </p>}
      {details && <p className="break-words">{details}</p>}
      {signedIn?.models?.length ? (
        <details className="min-w-0">
          <summary className="cursor-pointer break-words">{[t('trace.models'), currentModel?.name].filter(Boolean).join(' · ')}</summary>
          {effortLabel && <p className="mt-1 break-words">{t('model.effort')} · {effortLabel}</p>}
          <ul className="mt-1 grid max-h-40 gap-1 overflow-auto">
            {signedIn.models.map(model => (
              <li key={model.id} aria-current={model.id === signedIn.currentModelId || undefined} className="break-words">
                <span>{model.name}</span>
                {model.id !== model.name && <code className="ml-1 break-all text-[var(--color-text-tertiary)]">{model.id}</code>}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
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
          {account && (
            <Button size="sm" variant={signedIn ? 'secondary' : 'primary'} disabled={busy} loading={pending === 'login'} onClick={() => void run({ action: 'login', attemptId: crypto.randomUUID() })}>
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
