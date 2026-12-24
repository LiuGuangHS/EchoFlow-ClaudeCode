import { useEffect, useRef, useState } from 'react'
import { api } from '@/api/client'
import { publicAccessApi } from '@/api/publicAccess'
import { SettingsGroup, SettingsPageHeader, SettingsRow, SettingsSection, SettingsSwitchRow } from '@/components/settings/SettingsSection'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { Input } from '@/components/ui/Input'
import { LoadingState } from '@/components/ui/LoadingState'
import { useTranslation } from '@/i18n'
import { getDesktopHost, type DesktopPublicAccessStatus } from '@/lib/desktopHost'
import {
  readRemotePairLink, validRemoteName, type RemoteConnection, type RemoteHostsBridge,
  type RemoteHostRequest, type RemoteSyncChoice,
} from '@/lib/desktopHost/remoteHosts'
import { remoteErrors, useRemoteHosts } from '@/lib/desktopHost/useRemoteHosts'
import type { RemoteHostGrant, RemoteLoginProvider, RemoteWorkspaceItem } from '../../../../src/server/services/remoteHostProtocol'

type Grant = { id: string; grants: RemoteHostGrant[] }
const permissions = { im: 'remoteHost.restartIm', login: 'remoteHost.login', extensions: 'remoteHost.extensions' } as const
const diagnosticKeys = {
  'proxy-auth': 'remoteHost.proxyAuth', 'connect-failed': 'remoteHost.connectFailed', 'edge-connected': 'remoteHost.edgeConnected',
  'edge-tls': 'remoteHost.edgeTls', registered: 'remoteHost.registered',
} as const

function LocalGrants() {
  const t = useTranslation()
  const [devices, setDevices] = useState<Array<Grant & { name: string }>>([])
  const [tunnel, setTunnel] = useState<DesktopPublicAccessStatus>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const path = '/api/remote-host/grants'
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      try {
        const [status, paired, grants] = await Promise.all([
          getDesktopHost().publicAccess.getStatus(), publicAccessApi.get(), api.get<{ devices: Grant[] }>(path),
        ])
        if (!active) return
        setTunnel(status)
        setDevices(grants.devices.flatMap(grant => {
          const device = paired.devices.find(it => it.id === grant.id)
          return device ? [{ ...grant, name: device.name }] : []
        }))
        setFailed(false)
      } catch { if (active) setFailed(true) }
      if (active) timer = setTimeout(refresh, 5000)
    }
    if (!busy) void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [busy, revision])
  const change = async (deviceId: string, grant: RemoteHostGrant, enabled: boolean) => {
    setBusy(true)
    try {
      await api.put(path, { deviceId, grant, enabled })
      setRevision(previous => previous + 1)
    } catch { setFailed(true) } finally { setBusy(false) }
  }
  return (
    <SettingsSection title={t('remoteHost.grants')} description={t('remoteHost.grantHint')}>
      {failed && <p role="alert" className="text-sm text-[var(--color-error)]">{t('publicAccess.genericError')}</p>}
      {tunnel?.diagnostic && tunnel.state !== 'disabled' && (
        <SettingsGroup><SettingsRow title={t('publicAccess.title')} description={t(diagnosticKeys[tunnel.diagnostic])} /></SettingsGroup>
      )}
      {!devices.length && <p className="text-xs text-[var(--color-text-tertiary)]">{t('publicAccess.pairSetupHint')}</p>}
      {devices.map(device => (
        <SettingsGroup key={device.id}>
          <SettingsRow title={device.name} description={device.id.slice(0, 8)} />
          {(['login', 'im', 'extensions'] as const).map(grant => (
            <SettingsSwitchRow key={grant} disabled={busy} title={t(permissions[grant])} checked={device.grants.includes(grant)}
              onChange={value => void change(device.id, grant, value)} />
          ))}
        </SettingsGroup>
      ))}
    </SettingsSection>
  )
}

const accounts = { claude: 'Claude', openai: 'ChatGPT', grok: 'Grok', deepseek: 'DeepSeek' }
const categories = {
  settings: 'remoteHost.syncSettings', provider: 'settings.tab.providers', mcp: 'settings.tab.mcp', skill: 'settings.tab.skills',
} as const
const results = {
  added: 'echoflowApiOfficialLogin.added', failed: 'remoteHost.syncFailed',
  conflict: 'remoteHost.syncConflict', unsupported: 'remoteHost.syncUnsupported',
} as const

export function RemoteHostSettings() {
  const { bridge, connection, ...actions } = useRemoteHosts()
  const t = useTranslation()
  if (!bridge) return null
  if (!connection) return actions.error
    ? <p role="alert">{t(remoteErrors[actions.error])}</p>
    : <LoadingState label={t('common.loading')} />
  return <HostForm key={connection.generation} bridge={bridge} connection={connection} {...actions} />
}

function HostForm({ bridge, connection, send, error }: {
  bridge: RemoteHostsBridge
  connection: RemoteConnection
} & Pick<ReturnType<typeof useRemoteHosts>, 'send' | 'error'>) {
  const t = useTranslation()
  const [name, setName] = useState('')
  const [link, setLink] = useState('')
  const [rename, setRename] = useState<{ id: string; name: string }>()
  const [attempt, setAttempt] = useState<string>()
  const [retryClaim, setRetryClaim] = useState(false)
  const [busy, setBusy] = useState(false)
  const [choices, setChoices] = useState<RemoteSyncChoice[]>()
  const [selection, setSelection] = useState<string[]>([])
  const [login, setLogin] = useState<RemoteLoginProvider>()
  const [signedIn, setSignedIn] = useState<RemoteLoginProvider>()
  const [running, setRunning] = useState<string[]>()
  const [workspace, setWorkspace] = useState<RemoteWorkspaceItem[]>()
  const pairing = useRef<string | undefined>(undefined)
  const signingIn = useRef<{ id: string; generation: number } | undefined>(undefined)

  useEffect(() => () => {
    if (pairing.current) void bridge.request({ action: 'cancelPair', attempt: pairing.current }).catch(() => {})
    if (signingIn.current) void bridge.request({ action: 'cancelLogin', ...signingIn.current }).catch(() => {})
  }, [bridge])
  useEffect(() => {
    if (!attempt || retryClaim) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const result = await send({ action: 'claim', attempt })
      if (!active) return
      if (result?.pairing === 'pending') timer = setTimeout(poll, 1500)
      else if (result?.pairing === 'approved') {
        pairing.current = undefined
        setAttempt(undefined)
        setName('')
      } else setRetryClaim(true)
    }
    timer = setTimeout(poll, 1000)
    return () => { active = false; clearTimeout(timer) }
  }, [attempt, retryClaim, send])

  const { activeId, generation, profiles, hello } = connection
  const active = profiles.find(item => item.id === activeId)
  const target = { generation, id: activeId }
  const run = async (request: RemoteHostRequest) => {
    setBusy(true)
    if (request.action === 'apply' || request.action === 'preview') {
      setChoices(undefined)
      setSelection([])
    }
    try {
      const reply = await send(request)
      if (reply?.choices) setChoices(reply.choices)
      if (reply?.running) setRunning(reply.running)
      if (reply?.workspace) setWorkspace(reply.workspace)
      if (request.action === 'login') {
        signingIn.current = undefined
        setLogin(undefined)
        if (reply && !reply.cancelled) setSignedIn(request.provider)
      }
      if (request.action === 'rename' && reply) setRename(undefined)
      if (request.action === 'pair') {
        if (reply?.pairing === 'pending') { setLink(''); setAttempt(request.attempt) }
        else pairing.current = undefined
      }
    } finally { setBusy(false) }
  }
  const capabilities = hello?.capabilities
  const diagnostic = hello?.diagnostics
  useEffect(() => {
    setChoices(undefined)
    setSelection([])
  }, [capabilities?.extensions, capabilities?.settings])
  useEffect(() => {
    if (!capabilities?.im) setRunning(undefined)
    if (!capabilities?.login) setSignedIn(undefined)
  }, [capabilities?.im, capabilities?.login])
  return (
    <div className="min-w-0">
      <SettingsPageHeader title={t('remoteHost.title')} description={active?.baseUrl ?? t('remoteHost.local')} />
      {error && <p role="alert" className="mt-3 text-sm text-[var(--color-error)]">{t(remoteErrors[error])}</p>}
      <SettingsSection title={t('remoteHost.switch')}>
        <SettingsGroup>
          <SettingsRow title={t('remoteHost.local')}>
            {activeId === 'local' ? t('common.active') : (
              <Button variant="secondary" onClick={() => void send({ action: 'switch', id: 'local', generation })}>{t('remoteHost.switchLocal')}</Button>
            )}
          </SettingsRow>
          {profiles.map(profile => (
            <SettingsRow key={profile.id} title={profile.name} layout="responsive" description={
              <span className="break-all">{profile.baseUrl}
                {profile.sessionOnly && <span className="block break-normal">{t('remoteHost.sessionOnly')}</span>}
              </span>
            }>
              {rename?.id === profile.id ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Input aria-label={t('remoteHost.name')} value={rename.name} maxLength={80}
                    onChange={event => setRename({ ...rename, name: event.target.value })} />
                  <Button disabled={busy || !validRemoteName(rename.name)} onClick={() => void run({ action: 'rename', ...rename, generation })}>{t('common.save')}</Button>
                  <Button variant="ghost" onClick={() => setRename(undefined)}>{t('common.cancel')}</Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="ghost" disabled={busy} onClick={() => setRename({ id: profile.id, name: profile.name })}>{t('common.rename')}</Button>
                  {profile.id !== activeId && (
                    <Button variant="ghost" disabled={busy} onClick={() => void run({ action: 'forget', generation, id: profile.id })}>{t('common.delete')}</Button>
                  )}
                  {profile.id === activeId && hello ? t('common.active') : (
                    <Button variant="secondary" disabled={busy} onClick={() => void run({ action: 'switch', generation, id: profile.id })}>{t('h5Connect.submit')}</Button>
                  )}
                </div>
              )}
            </SettingsRow>
          ))}
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title={t('publicAccess.requestPair')} description={t('remoteHost.pairHint')}>
        <SettingsGroup>
          <SettingsRow title={t('remoteHost.name')} htmlFor="remote-host-name">
            <Input id="remote-host-name" value={name} maxLength={80} disabled={!!attempt || busy} onChange={event => setName(event.target.value)} />
          </SettingsRow>
          <SettingsRow title={t('remoteHost.pairLink')} htmlFor="remote-host-link" layout="stack">
            {attempt ? (
              <div className="flex flex-wrap items-center gap-2">
                {retryClaim ? <Button onClick={() => setRetryClaim(false)}>{t('common.retry')}</Button> : <span role="status">{t('publicAccess.phonePending')}</span>}
                <Button variant="secondary" onClick={() => {
                  pairing.current = undefined
                  setRetryClaim(false)
                  setAttempt(undefined)
                  void send({ action: 'cancelPair', attempt })
                }}>{t('common.cancel')}</Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Input id="remote-host-link" type="password" autoComplete="off" spellCheck={false} value={link} maxLength={2200}
                  className="grow" disabled={busy} onChange={event => setLink(event.target.value.trim())} />
                <Button disabled={busy || !readRemotePairLink(link) || !validRemoteName(name)} onClick={() => {
                  pairing.current = crypto.randomUUID()
                  void run({ action: 'pair', link, name, attempt: pairing.current })
                }}>{t('publicAccess.requestPair')}</Button>
              </div>
            )}
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      {activeId === 'local' && <LocalGrants />}
      {active && hello && diagnostic && (
        <SettingsSection title={t('remoteHost.workspace')}>
          <SettingsGroup>
            <SettingsRow title={active.name + ' · ' + hello.platform + ' · ' + hello.version}
              description={<span className="break-all">{hello.directory}</span>} />
            <SettingsRow title={t('settings.browserUse.title')} description={[
              diagnostic.headless && t('remoteHost.headless'),
              !diagnostic.systemBrowser && t('remoteHost.noBrowser'),
              diagnostic.chineseFonts === 'missing' && t('remoteHost.noFonts'),
            ].filter(Boolean).join(' · ') || t('workspace.browser.use.system')} />
            {capabilities?.im && (
              <SettingsRow title={t('remoteHost.im')} description={running?.join(' · ') || (running && '—')}>
                <div className="flex flex-wrap gap-2">
                  <Button variant="ghost" disabled={busy} onClick={() => void run({ action: 'im', ...target })}>{t('trace.status')}</Button>
                  <Button variant="secondary" disabled={busy} onClick={() => void run({ action: 'restartIm', ...target })}>{t('remoteHost.restartIm')}</Button>
                </div>
              </SettingsRow>
            )}
          </SettingsGroup>
        </SettingsSection>
      )}
      {capabilities?.projects && (
        <SettingsSection title={t('sidebar.projects')}>
          <SettingsGroup>
            <SettingsRow title={active?.name} description={active?.baseUrl}>
              <Button variant="secondary" disabled={busy} onClick={() => void run({ action: 'workspace', ...target })}>{t('workspace.refresh')}</Button>
            </SettingsRow>
            {workspace?.map(item => (
              <SettingsRow key={item.sessionId} title={item.title || item.sessionId}
                description={<span className="break-all">{item.directory}</span>}>
                <div className="max-w-sm break-all text-xs text-[var(--color-text-secondary)]">
                  <p>{[item.engine, item.model].filter(Boolean).join(' · ')}</p>
                  <p>{[item.branch, item.headSha?.slice(0, 10), item.changedFiles === null ? null :
                    t('workspace.changedFiles') + ' ' + item.changedFiles].filter(Boolean).join(' · ')}</p>
                </div>
              </SettingsRow>
            ))}
          </SettingsGroup>
        </SettingsSection>
      )}
      {capabilities?.settings && (
        <SettingsSection title={t('remoteHost.sync')} description={t('remoteHost.syncHint')}>
          <SettingsGroup>
            <SettingsRow title={active?.name} description={active?.baseUrl}>
              <Button variant="secondary" disabled={busy} onClick={() => void run({ action: 'preview', ...target })}>{t('common.select')}</Button>
            </SettingsRow>
            {choices?.map(choice => (
              <SettingsRow key={choice.id} title={choice.kind === 'provider'
                ? t(categories.provider) + ' · ' + t('settings.providers.apiKey')
                : t(categories[choice.kind])} description={choice.kind !== 'settings' && choice.name}>
                {choice.status === 'ready' ? (
                  <Checkbox label={choice.kind === 'settings' ? t(categories.settings) : choice.name} labelHidden
                    checked={selection.includes(choice.id)} disabled={busy}
                    onChange={event => setSelection(event.target.checked ? [...selection, choice.id] : selection.filter(id => id !== choice.id))} />
                ) : t(results[choice.status])}
              </SettingsRow>
            ))}
            {choices?.some(choice => choice.status === 'ready') && (
              <SettingsRow title={t('remoteHost.sync')}>
                <Button disabled={!selection.length || busy} onClick={() => void run({ action: 'apply', selection, ...target })}>{t('remoteHost.sync')}</Button>
              </SettingsRow>
            )}
          </SettingsGroup>
        </SettingsSection>
      )}
      {capabilities?.login && (
        <SettingsSection title={t('remoteHost.login')}>
          <SettingsGroup>
            {login ? (
              <SettingsRow title={accounts[login]} description={t('remoteHost.loginWaiting')}>
                <Button variant="secondary" onClick={() => void send({ action: 'cancelLogin', ...target })}>{t('common.cancel')}</Button>
              </SettingsRow>
            ) : (Object.keys(accounts) as RemoteLoginProvider[]).map(provider => (
              <SettingsRow key={provider} title={accounts[provider]} description={signedIn === provider && t('settings.runtime.antigravity.signedIn')}>
                <Button variant="secondary" disabled={busy} onClick={() => {
                  signingIn.current = target
                  setLogin(provider)
                  void run({ action: 'login', ...target, provider })
                }}>{t('remoteHost.login')}</Button>
              </SettingsRow>
            ))}
          </SettingsGroup>
        </SettingsSection>
      )}
    </div>
  )
}
