import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { WindowControls } from '@/components/layout/WindowControls'
import { Button } from '@/components/ui/Button'
import { LoadingState } from '@/components/ui/LoadingState'
import { useTranslation } from '@/i18n'
import { remoteErrors, useRemoteHosts } from '@/lib/desktopHost/useRemoteHosts'
import type { RemoteHostsBridge } from '@/lib/desktopHost/remoteHosts'
import { RemoteHostSettings } from '@/pages/settings/RemoteHostSettings'

function RemoteWorkspace({ bridge, id, generation }: { bridge: RemoteHostsBridge; id: string; generation: number }) {
  const slot = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const t = useTranslation()
  useLayoutEffect(() => {
    const element = slot.current
    if (!element) return
    let active = true
    const update = () => {
      const { x, y, width, height } = element.getBoundingClientRect()
      const bounds = width && height ? { x, y, width, height } : null
      void bridge.request({ action: 'bounds', id, generation, bounds }).then(result => {
        if (active) setFailed(!!result.error)
      }).catch(() => { if (active) setFailed(true) })
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    update()
    return () => {
      active = false
      observer.disconnect()
      void bridge.request({ action: 'bounds', id, generation, bounds: null }).catch(() => {})
    }
  }, [bridge, generation, id])
  return <div ref={slot} className="grid min-h-0 grow place-items-center">
    {failed ? <p role="alert">{t('remoteHost.offline')}</p> : <LoadingState label={t('common.loading')} />}
  </div>
}

export function RemoteHostBoundary({ children }: { children: ReactNode }) {
  const { bridge, connection, send, error } = useRemoteHosts()
  const [managedGeneration, setManagedGeneration] = useState<number>()
  const t = useTranslation()
  if (!bridge || connection?.activeId === 'local') return children
  if (!connection) return error
    ? <p role="alert">{t(remoteErrors[error])}</p>
    : <LoadingState label={t('app.launching')} />
  const { activeId: id, generation, hello } = connection
  const manage = managedGeneration === generation
  const profile = connection.profiles.find(item => item.id === id)
  return (
    <main className="flex h-screen min-w-0 flex-col bg-[var(--color-surface)] text-[var(--color-text-primary)]">
      <header data-desktop-drag-region className="flex min-h-12 shrink-0 items-center gap-2 border-b border-[var(--color-border)] pl-3 pr-2"
        style={{ paddingLeft: /Mac/.test(navigator.platform) ? 'calc(80px / var(--app-zoom, 1))' : undefined }}>
        <div className="min-w-0 grow truncate text-sm font-medium" title={profile?.baseUrl}>
          {profile?.name ?? t('remoteHost.title')}
          <span className="ml-2 text-xs font-normal text-[var(--color-text-tertiary)]">{profile?.baseUrl}</span>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setManagedGeneration(manage ? undefined : generation)}>
          {t(manage ? 'remoteHost.workspace' : 'remoteHost.manage')}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => void send({ action: 'switch', generation, id: 'local' })}>
          {t('remoteHost.switchLocal')}
        </Button>
        <WindowControls />
      </header>
      {manage ? (
        <div className="min-h-0 grow overflow-y-auto">
          <div className="mx-auto max-w-[1120px] px-6 py-9 sm:px-10"><RemoteHostSettings /></div>
        </div>
      ) : error ? (
        <div className="m-auto grid justify-items-center gap-4 p-6">
          <p role="alert" className="text-sm">{t(remoteErrors[error])}</p>
          <Button variant="secondary" onClick={() => void send({ action: 'reconnect', id, generation })}>{t('common.retry')}</Button>
        </div>
      ) : hello ? (
        <RemoteWorkspace key={generation} bridge={bridge} id={id} generation={generation} />
      ) : <LoadingState label={t('publicAccess.connecting')} />}
    </main>
  )
}
