import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Boxes, ChevronsUpDown, Ellipsis, ExternalLink, KeyRound, Layers, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import {
  echoflowApi, ECHOFLOW_BASE_URLS, type EchoFlowAccount, type EchoFlowCatalog, type EchoFlowChannelSource,
  type EchoFlowEndpoint, type EchoFlowFreeTierStatus, type EchoFlowSiHubStatus, type EchoFlowTokenOption, type EchoFlowTokenSource,
} from '@/api/echoflow'
import { ActionDialog } from '@/components/ui/ActionDialog'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { SearchField } from '@/components/ui/SearchField'
import { SelectField } from '@/components/ui/SelectField'
import { useTranslation, type TranslationKey } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { publicAssetPath } from '@/lib/publicAsset'
import { useProviderStore } from '@/stores/providerStore'
import type { ApiFormat, SavedProvider } from '@/types/provider'

type Choice = {
  id: string
  source: EchoFlowChannelSource
  label: string
  group: string
  token?: EchoFlowTokenOption
  refreshedAt?: number
  provider?: SavedProvider
  issue?: string
}

type Props = {
  endpoint: EchoFlowEndpoint
  account?: EchoFlowAccount | null
  oauth?: EchoFlowSiHubStatus | null
  summary?: string
  login?: ReactNode
  actions?: ReactNode
  feedback?: ReactNode
  busy: boolean
  refresh?: () => void | Promise<void>
  createToken?: (name: string) => Promise<boolean>
  onAddFromToken: (token: EchoFlowTokenSource) => void
  onChannelSaved?: (kind: EchoFlowChannelSource['kind']) => void
  currency: Intl.NumberFormat
}

function sourceId(source: EchoFlowChannelSource) {
  if (source.kind === 'personal') return 'personal:' + source.id
  if (source.kind === 'oauth') return JSON.stringify([source.kind, source.subject, source.bindingId])
  return JSON.stringify([source.kind, source.endpoint, source.userId, source.id])
}

function sourceMatches(provider: SavedProvider, source: EchoFlowChannelSource) {
  const saved = provider.credentialSource
  if (source.kind === 'oauth') {
    return saved?.kind === 'echoflowsihub-app-oauth' && saved.subject === source.subject && saved.bindingId === source.bindingId
  }
  if (saved?.kind !== 'echoflow-token' || saved.tokenId !== source.id) return false
  if (source.kind === 'personal') {
    return saved.personal === true && saved.endpoint === 'dedicated' && saved.accountId === undefined
      && provider.presetId === 'echoflowai' && provider.baseUrl === ECHOFLOW_BASE_URLS.dedicated
  }
  return !saved.personal && saved.endpoint === source.endpoint && saved.accountId === source.userId
}

const formatLabels: Record<ApiFormat, TranslationKey> = {
  anthropic: 'settings.providers.apiFormatAnthropic',
  openai_responses: 'settings.providers.apiFormatOpenaiResponses',
  openai_chat: 'settings.providers.apiFormatOpenaiChat',
  gemini: 'settings.providers.apiFormatGemini',
  google_vertex: 'settings.providers.apiFormatGoogleVertex',
  azure_openai: 'settings.providers.apiFormatAzureOpenai',
  bedrock_converse: 'settings.providers.apiFormatBedrockConverse',
}

function formatFor(protocol: string, source: EchoFlowChannelSource): ApiFormat | undefined {
  if (protocol === 'anthropic_messages') return 'anthropic'
  if (protocol === 'openai_responses') return protocol
  if (source.kind !== 'oauth' && (protocol === 'anthropic' || protocol === 'openai_chat')) return protocol
}

function validCatalog(result: EchoFlowCatalog) {
  const models = new Map<string, EchoFlowCatalog['models'][number]>()
  for (const model of result.models) {
    if (!model.id.trim()) continue
    const previous = models.get(model.id)
    if (previous && previous.protocol !== model.protocol) return
    models.set(model.id, model)
  }
  if (models.size) return { ...result, models: [...models.values()] }
}

function EchoFlowModelDialog({ choices, draft, setDraft, busy, close, verified, saved }: {
  choices: Choice[]
  draft: EchoFlowChannelSource
  setDraft: (source: EchoFlowChannelSource) => void
  busy: boolean
  close: () => void
  verified: (token: EchoFlowTokenOption, group?: string) => void
  saved: (choice: Choice, group?: string) => void
}) {
  const t = useTranslation()
  const [catalog, setCatalog] = useState<EchoFlowCatalog & { previousGroup?: string }>()
  const [model, setModel] = useState('')
  const [filter, setFilter] = useState('')
  const [manual, setManual] = useState<ApiFormat | ''>('')
  const [error, setError] = useState<TranslationKey>()
  const [saving, setSaving] = useState(false)
  const [retry, setRetry] = useState(0)
  const version = useRef(0)
  const id = sourceId(draft)
  const choice = choices.find(entry => entry.id === id)
  const issue = choice ? choice.issue : t('echoflowsihub.unavailable')
  const source = busy || issue ? undefined : draft
  const current = choice?.provider
  const previous = current?.models.main
  const previousFormat = current?.apiFormat
  const accountGroup = source?.kind === 'account' ? choice?.token?.group : undefined
  // Invalidate the old model before the new credential's controls can receive input.
  useLayoutEffect(() => {
    const request = ++version.current
    setCatalog(undefined)
    setModel('')
    setFilter('')
    setManual('')
    setError(undefined)
    if (!source) return
    void echoflowApi.channel(source).then(result => {
      if (request !== version.current) return
      const next = validCatalog(result)
      if (!next) {
        setError('echoflowsihub.catalogFailed')
        return
      }
      const token = choice?.token
      setCatalog({ ...next, previousGroup: token?.group })
      // Verification itself updates the local key, even when the channel draft is cancelled.
      if (source.kind === 'personal' && token && token.group !== next.group) verified(token, next.group)
      if (previous && next.models.some(item => item.id === previous)) {
        setModel(previous)
        setManual(previousFormat ?? '')
      }
    }).catch(() => {
      if (request === version.current) setError('echoflowsihub.catalogFailed')
    })
    return () => { version.current++ }
  }, [source, choice?.refreshedAt, choice?.token?.keyPreview, accountGroup, choice?.token?.automatic,
    previous, previousFormat, retry, verified])

  const selected = catalog?.models.find(item => item.id === model)
  const needsFormat = selected && selected.protocol === undefined && source?.kind !== 'oauth'
  const detected = selected?.protocol && source ? formatFor(selected.protocol, source) : undefined
  const format = needsFormat ? manual : detected
  const missingPrevious = !model && previous && catalog && !catalog.models.some(item => item.id === previous)
  const modelHint = missingPrevious ? [previous, t('echoflowsihub.unavailable')].join(' · ')
    : detected && t(formatLabels[detected])
  const groupHint = source?.kind === 'personal' && catalog && catalog.previousGroup !== catalog.group
    ? <>{catalog.previousGroup || t('echoflowsihub.unknown')} → <span>{catalog.group || t('echoflowsihub.unknown')}</span></>
    : undefined
  const visible = catalog?.models.filter(item => item.id.toLowerCase().includes(filter.trim().toLowerCase())) ?? []
  const options = choices.map(entry => ({
    value: entry.id,
    label: [entry.group, entry.source.kind === 'personal' && t('echoflowsihub.personal'), entry.label, entry.issue].filter(Boolean).join(' · '),
    disabled: !!entry.issue,
  }))
  if (!choice) options.unshift({ value: '', label: t('echoflowsihub.unavailable'), disabled: true })
  const canSave = !!source && !!selected && !!format && !error && !saving
  const save = async () => {
    if (!canSave || !choice || !catalog) return
    const request = version.current
    let result: EchoFlowCatalog
    setSaving(true)
    try {
      result = await echoflowApi.channel(source, { model: selected.id, apiFormat: format, group: catalog.group })
    } catch {
      if (request === version.current) setError('echoflowsihub.saveFailed')
      return
    } finally {
      setSaving(false)
    }
    void useProviderStore.getState().fetchProviders()
    if (request === version.current) saved(choice, result.group ?? catalog.group)
  }
  return (
    <ActionDialog open onClose={close} title={t('echoflowsihub.configure')} width={530}
      actions={[
        { label: t('common.cancel'), onClick: close },
        { label: t('common.save'), onClick: save, variant: 'primary', loading: saving,
          disabled: !canSave },
      ]}
      body={<div className="flex min-w-0 flex-col gap-4">
        <SelectField label={t('echoflowsihub.group')} value={choice?.id ?? ''} disabled={saving || busy}
          options={options} hint={groupHint} error={issue || (error && t(error))} onChange={nextId => {
            const next = choices.find(entry => entry.id === nextId)
            if (next && !next.issue) setDraft(next.source)
          }} />
        {source && error && <Button size="sm" variant="secondary" onClick={() => setRetry(value => value + 1)}>
          {t('echoflowApiOfficialLogin.refresh')}
        </Button>}
        {!issue && !error && (!catalog || !source) && <p role="status">{t('common.loading')}</p>}
        {source && catalog && !error && <>
          {catalog.group && catalog.group !== choice?.group && <p className="break-words text-sm">{catalog.group}</p>}
          <SearchField label={t('echoflowsihub.searchModels')} placeholder={t('echoflowsihub.searchModels')}
            disabled={saving} clearable={!saving} clearLabel={t('common.clearSearch')} value={filter} onChange={value => {
              setFilter(value)
              if (!model.toLowerCase().includes(value.trim().toLowerCase())) {
                setModel('')
                setManual('')
              }
            }} />
          {!visible.length && <p role="status" className="text-sm">{t('echoflowsihub.noResults')}</p>}
          <SelectField label={t('echoflowsihub.model')} value={model} disabled={saving || !visible.length}
            error={selected && !needsFormat && !format ? t('echoflowsihub.unavailable') : undefined}
            hint={modelHint}
            onChange={next => {
              setModel(next)
              setManual('')
            }}
            options={[{ label: t('echoflowsihub.choose'), value: '' }, ...visible.map(item => ({ label: item.id, value: item.id }))]} />
          {needsFormat && <SelectField<ApiFormat | ''> label={t('settings.providers.apiFormat')} value={manual} onChange={setManual} disabled={saving}
            options={[
              { label: t('echoflowsihub.choose'), value: '' },
              { label: t(formatLabels.anthropic), value: 'anthropic' },
              { label: t(formatLabels.openai_responses), value: 'openai_responses' },
              { label: t(formatLabels.openai_chat), value: 'openai_chat' },
            ]} />}
          <p className="break-words text-sm text-[var(--color-text-secondary)]">{current ? t('echoflowsihub.updateChannel', { name: current.name }) : t('echoflowsihub.newChannel')}</p>
        </>}
      </div>} />
  )
}

type CredentialEdit =
  | { action: 'add' }
  | { action: 'rename' | 'remove'; token: EchoFlowTokenOption }

function CredentialDialog({ edit, dedicated, busy, createToken, close, changed }: {
  edit: CredentialEdit
  dedicated: boolean
  busy: boolean
  createToken: Props['createToken']
  close: () => void
  changed: (key?: EchoFlowTokenOption) => void
}) {
  const t = useTranslation()
  const [alias, setAlias] = useState(edit.action === 'rename' ? edit.token.name : dedicated ? '' : t('echoflowsihub.selfTokenDefaultName'))
  const [secret, setSecret] = useState('')
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const { providers, activeId, isLoading, error, hasLoadedProviders, fetchProviders } = useProviderStore()
  const removing = edit.action === 'remove'
  const addingKey = dedicated && edit.action === 'add'
  const keyValue = secret.trim()
  const invalidKey = addingKey && /[*•…\s]|\.{3}|^sk-$/i.test(keyValue)
  const failure = failed || invalidKey ? t(dedicated ? 'echoflowsihub.keyFailed' : 'echoflowApiOfficialLogin.createTokenFailed') : undefined
  const linked = removing
    ? providers.filter(provider => sourceMatches(provider, { kind: 'personal', id: edit.token.id }))
    : []
  const active = linked.some(provider => provider.id === activeId)
  const title = removing ? t('echoflowsihub.remove') : edit.action === 'rename'
    ? t('common.rename') : dedicated ? t('echoflowsihub.addKey') : t('echoflowApiOfficialLogin.createToken')
  const name = alias.trim()
  const needsProviders = !hasLoadedProviders || !!error
  const invalid = removing
    ? active || isLoading || needsProviders
    : !name || (edit.action === 'rename' && name === edit.token.name) || (addingKey && !keyValue) || invalidKey
  const submit = async () => {
    if (pending || busy || invalid) return
    setPending(true)
    setFailed(false)
    try {
      if (!dedicated) {
        if (await createToken?.(name)) changed()
        else setFailed(true)
        return
      }
      const { key } = await echoflowApi.changePersonalKey(edit.action === 'add'
        ? { action: 'add', key: keyValue, name }
        : edit.action === 'rename' ? { action: 'rename', id: edit.token.id, name } : { action: 'remove', id: edit.token.id })
      changed(key)
      if (removing) void fetchProviders()
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <ActionDialog open onClose={close} title={title}
      body={<div className="flex flex-col gap-3 break-words text-sm">
        {removing ? <>
          <p>{t('echoflowsihub.removeHint', { name: [edit.token.name, edit.token.keyPreview].filter(Boolean).join(' · ') })}</p>
          {linked.length > 0 && <ul className="list-disc pl-5">
            {linked.map(provider => <li key={provider.id}>{provider.name}</li>)}
          </ul>}
          {active && <p role="alert">{t('echoflowsihub.active')}</p>}
          {isLoading && <p role="status">{t('common.loading')}</p>}
          {needsProviders && !isLoading && <>
            <p role="alert">{t('echoflowsihub.unavailable')}</p>
            <Button variant="secondary" size="sm" onClick={() => void fetchProviders()}>{t('common.retry')}</Button>
          </>}
        </> : <Input label={t('echoflowsihub.name')} value={alias} disabled={pending} maxLength={64}
          hint={edit.action === 'rename' ? edit.token.keyPreview : undefined}
          error={addingKey ? undefined : failure}
          onChange={event => {
            setAlias(event.target.value)
            setFailed(false)
          }} />}
        {edit.action === 'add' && (dedicated
          ? <Input label={t('echoflowsihub.personal')} type="password" autoComplete="off" value={secret} disabled={pending}
              error={failure} onChange={event => {
                setSecret(event.target.value)
                setFailed(false)
              }} />
          : <p>{t('echoflowsihub.createHint')}</p>)}
        {removing && failure && <p role="alert" className="text-[var(--color-error)]">{failure}</p>}
      </div>}
      actions={[
        { label: t('common.cancel'), onClick: close },
        { label: title, variant: removing ? 'danger' : 'primary', onClick: submit, loading: pending, disabled: busy || invalid },
      ]} />
  )
}

export function EchoFlowChannels({
  endpoint, account, oauth, summary, login, actions, feedback, busy, refresh, createToken, onAddFromToken, onChannelSaved, currency,
}: Props) {
  const t = useTranslation()
  const dedicated = endpoint === 'dedicated'
  const connected = !!oauth?.loggedIn || (!!account && account.live !== false)
  const name = dedicated ? t('echoflowsihub.expressName') : t('echoflowsihub.sihubName')
  const logoSrc = publicAssetPath('echoflowsihub-logo.png')
  const title = useId()
  const panelId = useId()
  const manageButton = useRef<HTMLButtonElement>(null)
  const { providers, activeId } = useProviderStore()
  const [personal, setPersonal] = useState<EchoFlowTokenOption[]>([])
  const [keysState, setKeysState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [retry, setRetry] = useState(0)
  const [panel, setPanel] = useState<'manage' | 'more' | null>(null)
  const [edit, setEdit] = useState<CredentialEdit>()
  const [consoleFailed, setConsoleFailed] = useState(false)
  const [freeTier, setFreeTier] = useState<EchoFlowFreeTierStatus>()
  const [freeTierLoading, setFreeTierLoading] = useState(false)
  const [freeTierError, setFreeTierError] = useState(false)
  const [freeProviderBusy, setFreeProviderBusy] = useState(false)
  const [freeProviderAdded, setFreeProviderAdded] = useState(false)
  const freeProviderSyncKey = useRef('')
  const [resetTarget, setResetTarget] = useState<EchoFlowTokenOption>()
  const [resetBusy, setResetBusy] = useState(false)
  const [resetError, setResetError] = useState(false)
  const [bindTarget, setBindTarget] = useState<EchoFlowTokenOption>()
  const [bindValue, setBindValue] = useState('')
  const [bindBusy, setBindBusy] = useState(false)
  const [bindError, setBindError] = useState<string>()
  const [tokenUsage, setTokenUsage] = useState<Record<string, number>>({})
  const [renameTarget, setRenameTarget] = useState<EchoFlowTokenOption>()
  const [renameValue, setRenameValue] = useState('')
  const [renamePriority, setRenamePriority] = useState('auto')
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState('')
  const [draft, setDraft] = useState<EchoFlowChannelSource>()
  const updatePersonalGroup = useCallback((token: EchoFlowTokenOption, group?: string) => {
    setPersonal(items => items.map(item => item.id === token.id ? { ...item, group } : item))
    setFilter(current => current === token.group ? '' : current)
  }, [])
  const reloadFreeTier = useCallback(async (force = false) => {
    setFreeTierLoading(true)
    setFreeTierError(false)
    try {
      const { status } = await echoflowApi.freeTier(force)
      setFreeTier(status)
    } catch {
      setFreeTierError(true)
    } finally {
      setFreeTierLoading(false)
    }
  }, [])
  const freeModels = freeTier?.freeModels
  useEffect(() => {
    if (dedicated) {
      setFreeTier(undefined)
      return
    }
    void reloadFreeTier()
  }, [account?.live, account?.userId, dedicated, reloadFreeTier])
  useEffect(() => {
    if (!dedicated) return
    let cancelled = false
    setKeysState('loading')
    void echoflowApi.personalKeys().then(({ keys }) => {
      if (cancelled) return
      setPersonal(keys)
      setKeysState('ready')
    }).catch(() => {
      if (!cancelled) setKeysState('failed')
    })
    return () => { cancelled = true }
  }, [dedicated, retry])

  useEffect(() => {
    if (dedicated || panel !== 'manage' || !account?.live) return
    let cancelled = false
    void echoflowApi.tokenUsage().then(result => {
      if (!cancelled) setTokenUsage(result.tokenUsage ?? {})
    }).catch(() => {})
    return () => { cancelled = true }
  }, [dedicated, panel, account?.live, account?.refreshedAt])

  useEffect(() => {
    if (dedicated) return
    setEdit(undefined)
    setQuery('')
    setFilter('')
    if (!account?.userId) setPanel(current => current === 'manage' ? null : current)
  }, [dedicated, account?.userId, account?.live])

  const choices: Choice[] = []
  const activeProvider = providers.find(provider => provider.id === activeId)
  const providerFor = (source: EchoFlowChannelSource) => activeProvider && sourceMatches(activeProvider, source)
    ? activeProvider : providers.find(provider => sourceMatches(provider, source))
  if (dedicated && oauth?.loggedIn && oauth.bindingId) {
    const source: EchoFlowChannelSource = { kind: 'oauth', subject: oauth.subject, bindingId: oauth.bindingId }
    choices.push({ id: sourceId(source), source, label: t('echoflowsihub.auth'), group: t('echoflowsihub.authGroup'),
      provider: providerFor(source) })
  }
  const addToken = (token: EchoFlowTokenOption, source: EchoFlowChannelSource) => {
    const disabled = /^(?:0|2|3|4|disabled|inactive|revoked|expired|exhausted)$/i.test(token.status?.trim() ?? '')
    const issue = disabled || (source.kind === 'account' && account?.live === false) ? t('echoflowsihub.unavailable')
      : !token.keyPreview ? t('echoflowsihub.keyNotStored') : undefined
    const group = token.automatic ? t('echoflowsihub.auto') : token.group || t('echoflowsihub.unknown')
    choices.push({ id: sourceId(source), source, group, issue, token,
      refreshedAt: source.kind === 'account' ? account?.refreshedAt : undefined,
      label: [token.name, token.keyPreview].filter(Boolean).join(' · '), provider: providerFor(source) })
  }
  if (account) {
    for (const token of account.tokens ?? []) addToken(token, { kind: 'account', endpoint, userId: account.userId, id: token.id })
  }
  if (dedicated) {
    for (const token of personal) addToken(token, { kind: 'personal', id: token.id })
  }
  const tokens = choices.filter((entry): entry is Choice & { token: EchoFlowTokenOption } => !!entry.token)
  const groups = [...new Set(tokens.filter(({ token }) => token.automatic || token.group).map(entry => entry.group))]
  const groupFilter = groups.includes(filter) ? filter : ''
  const visible = tokens.filter(item => (!groupFilter || item.group === groupFilter) && item.label.toLowerCase().includes(query.trim().toLowerCase()))
  const available = choices.filter(item => !item.issue)
  const current = available.find(item => item.id === selected) ?? available.find(item => item.provider?.id === activeId)
    ?? available.find(item => item.provider) ?? available[0] ?? choices[0]
  const manage = dedicated ? t('echoflowsihub.keys') : t('echoflowsihub.tokens')
  const toggle = (next: 'manage' | 'more') => {
    setPanel(panel === next ? null : next)
    setConsoleFailed(false)
    setQuery('')
    setFilter('')
  }
  const credentialChanged = (key?: EchoFlowTokenOption) => {
    if (key) {
      setPersonal(items => {
        if (edit?.action === 'remove') return items.filter(item => item.id !== key.id)
        if (!items.some(item => item.id === key.id)) return [...items, key]
        return items.map(item => item.id === key.id ? key : item)
      })
      if (edit?.action === 'add') setSelected(sourceId({ kind: 'personal', id: key.id }))
      if (edit?.action === 'remove') manageButton.current?.focus()
    } else {
      if (panel !== 'manage') manageButton.current?.focus()
      setPanel('manage')
    }
    setEdit(undefined)
    setFilter('')
    setQuery('')
  }
  const openConsole = () => {
    const url = ECHOFLOW_BASE_URLS[endpoint] + (dedicated ? '/keys' : '/console/token')
    setConsoleFailed(false)
    void getDesktopHost().shell.open(url).catch(() => setConsoleFailed(true))
  }
  const addFreeProvider = async () => {
    setFreeProviderBusy(true)
    setFreeProviderAdded(false)
    setFreeTierError(false)
    try {
      await echoflowApi.createFreeProvider()
      await useProviderStore.getState().fetchProviders()
      setFreeProviderAdded(true)
      await reloadFreeTier(true)
      return true
    } catch {
      setFreeTierError(true)
      return false
    } finally {
      setFreeProviderBusy(false)
    }
  }

  useEffect(() => {
    if (dedicated || !account?.live) {
      freeProviderSyncKey.current = ''
      return
    }
    if (!createToken || freeTierLoading || freeTierError || freeProviderBusy || !freeTier?.ready || !freeTier.enabled || !freeModels?.length) return
    const syncKey = `${account.userId}:${freeModels.join('\u0000')}`
    if (freeProviderSyncKey.current === syncKey) return
    freeProviderSyncKey.current = syncKey
    void addFreeProvider().then(success => {
      if (!success && freeProviderSyncKey.current === syncKey) freeProviderSyncKey.current = ''
    })
  }, [account?.live, account?.userId, createToken, dedicated, freeModels, freeProviderBusy, freeTierLoading, freeTierError, freeTier?.enabled, freeTier?.ready])
  const resetAccountToken = async () => {
    if (!resetTarget) return
    setResetBusy(true)
    setResetError(false)
    try {
      await echoflowApi.resetTokenKey(resetTarget.id)
      await refresh?.()
      setResetTarget(undefined)
    } catch {
      setResetError(true)
    } finally {
      setResetBusy(false)
    }
  }

  const submitBindKey = async () => {
    if (!bindTarget || !account) return
    setBindBusy(true)
    setBindError(undefined)
    try {
      await echoflowApi.bindTokenKey(endpoint, bindTarget.id, bindValue.trim())
      setBindTarget(undefined)
      setBindValue('')
      await refresh?.()
    } catch (caught) {
      setBindError(caught instanceof Error && caught.message && !/^API error/.test(caught.message)
        ? caught.message : t('echoflowsihub.bindKeyFailed'))
    } finally {
      setBindBusy(false)
    }
  }

  const submitRename = async () => {
    if (!renameTarget) return
    setRenameBusy(true)
    setRenameError(false)
    try {
      const updateFields: string[] = []
      const fields: { name?: string; routingPriority?: string } = {}
      if (renameValue.trim() && renameValue.trim() !== renameTarget.name) {
        updateFields.push('name')
        fields.name = renameValue.trim()
      }
      if (renamePriority !== (renameTarget.routingPriority ?? (renameTarget.automatic ? 'auto' : 'auto'))) {
        updateFields.push('routing_priority')
        fields.routingPriority = renamePriority
      }
      if (updateFields.length) await echoflowApi.updateTokens({ ids: [renameTarget.id], updateFields, fields })
      setRenameTarget(undefined)
      await refresh?.()
    } catch {
      setRenameError(true)
    } finally {
      setRenameBusy(false)
    }
  }

  const consoleButton = <Button variant="ghost" size="sm" icon={<ExternalLink size={14} strokeWidth={1.75} />} onClick={openConsole}>
    {t('echoflowApiOfficialLogin.openConsole')}
  </Button>
  const addButton = (dedicated || (connected && createToken)) && <Button variant="secondary" size="md"
    disabled={busy || (dedicated && keysState !== 'ready')} aria-haspopup="dialog"
    icon={<Plus size={14} strokeWidth={1.75} />} onClick={() => setEdit({ action: 'add' })}>
    {dedicated ? t('echoflowsihub.addKey') : t('echoflowApiOfficialLogin.createToken')}
  </Button>
  const field = (kind: 'group' | 'model', value: string, hint: string | undefined, icon: ReactNode) => (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-[var(--color-text-secondary)]">{t(`echoflowsihub.${kind}`)}</span>
      <button type="button" aria-label={t(`echoflowsihub.${kind}`) + ' · ' + value} aria-haspopup="dialog"
        aria-describedby={hint ? title + '-' + kind : undefined}
        className="flex h-10 min-w-0 items-center gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-left text-sm hover:bg-[var(--color-surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        disabled={busy || !!current?.issue} onClick={() => setDraft(current?.source)}>
        {icon}<span className="min-w-0 flex-1 truncate">{value}</span><ChevronsUpDown size={14} strokeWidth={1.75} />
      </button>
      {hint && <span id={title + '-' + kind} className="break-words text-xs text-[var(--color-text-tertiary)]">{hint}</span>}
    </div>
  )
  return (
    <section aria-labelledby={title} className="flex min-w-0 flex-col gap-3 p-4">
      <div className="grid min-w-0 grid-cols-1 items-center gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex min-w-0 items-center gap-3">
          <img aria-hidden="true" alt="" draggable={false} src={logoSrc}
            className="h-7 w-7 flex-shrink-0 rounded-[var(--radius-md)] object-contain" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id={title} className="text-sm font-semibold">{name}</h3>
              {connected && <span className="text-xs text-[var(--color-success)]">{t('echoflowsihub.connected')}</span>}
            </div>
            <p className="break-words text-xs leading-5 text-[var(--color-text-secondary)]">
              {oauth?.loggedIn ? oauth.name || oauth.subject : summary || (dedicated ? t('echoflowsihub.hint') : t('echoflowsihub.mainHint'))}
            </p>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-start gap-2 sm:justify-end">
          {login}
          {(connected || account || dedicated) && <Button ref={manageButton} variant="secondary" size="md" onClick={() => toggle('manage')}
            icon={<KeyRound size={14} strokeWidth={1.75} />} aria-expanded={panel === 'manage'}
            aria-controls={panel === 'manage' ? panelId : undefined}>{manage}</Button>}
          {refresh && <IconButton label={t('echoflowApiOfficialLogin.refresh')} icon={<RefreshCw size={16} strokeWidth={1.75} />}
            onClick={refresh} disabled={busy} />}
          <IconButton label={t('echoflowsihub.more', { name })} icon={<Ellipsis size={16} strokeWidth={1.75} />}
            aria-expanded={panel === 'more'} aria-controls={panel === 'more' ? panelId : undefined} onClick={() => toggle('more')} />
        </div>
      </div>
      {panel === 'more' && <div id={panelId} className="flex flex-wrap items-center gap-2">
        {consoleButton}{actions}
      </div>}
      {feedback}
      {consoleFailed && <p role="alert">{t('echoflowsihub.unavailable')}</p>}
      {!dedicated && <section aria-label={t('settings.echoflowAPIOfficialLogin.freeTier')}
        className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="min-w-0 flex-1 text-sm font-semibold">{t('settings.echoflowAPIOfficialLogin.freeTier')}</h4>
          {freeTier?.ready && freeTier.enabled && <Badge tone="success">{t('settings.echoflowAPIOfficialLogin.freeReady')}</Badge>}
          <Button variant="ghost" size="sm" icon={<RefreshCw size={14} strokeWidth={1.75} />}
            disabled={freeTierLoading || freeProviderBusy || busy} onClick={() => void reloadFreeTier(true)}>
            {t('settings.echoflowAPIOfficialLogin.freeRefresh')}
          </Button>
        </div>
        {freeTierLoading && !freeTier && <p role="status" className="text-xs text-[var(--color-text-secondary)]">{t('common.loading')}</p>}
        {freeTier && <div className="flex min-w-0 flex-col gap-1 text-xs text-[var(--color-text-secondary)]">
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {freeTier.remainingToday !== undefined && <span>{t('settings.echoflowAPIOfficialLogin.freeRemaining', { remaining: String(freeTier.remainingToday) })}</span>}
            {freeTier.perDay !== undefined && <span>{t('settings.echoflowAPIOfficialLogin.freeDaily', { limit: String(freeTier.perDay) })}</span>}
            {freeTier.perMinute !== undefined && <span>{t('settings.echoflowAPIOfficialLogin.freeRpm', { limit: String(freeTier.perMinute) })}</span>}
          </div>
          {freeTier.freeModels.length > 0
            ? <p className="break-words">{t('settings.echoflowAPIOfficialLogin.freeModels', { models: freeTier.freeModels.join('、') })}</p>
            : <p>{t('settings.echoflowAPIOfficialLogin.freeNoModels')}</p>}
          {!connected && <p>{t('settings.echoflowAPIOfficialLogin.freeSignInHint')}</p>}
          {freeTier.message && !freeTier.enabled && connected && <p>{t('settings.echoflowAPIOfficialLogin.freeStatusFailed')}</p>}
        </div>}
        {freeTierError && <p role="alert" className="text-xs text-[var(--color-error)]">{t('settings.echoflowAPIOfficialLogin.freeStatusFailed')}</p>}
        {freeProviderBusy && <p role="status" className="text-xs text-[var(--color-text-secondary)]">{t('settings.echoflowAPIOfficialLogin.freeSyncing')}</p>}
        {freeProviderAdded && <p role="status" className="text-xs text-[var(--color-success)]">{t('settings.echoflowAPIOfficialLogin.freeAdded')}</p>}
      </section>}
      {dedicated && oauth?.loggedIn && !oauth.bindingId && <p className="text-sm text-[var(--color-text-secondary)]">
        {t('echoflowsihub.auth')} · {t('echoflowsihub.unavailable')}
      </p>}
      {!dedicated && !current && !panel && addButton && <div className="flex flex-col items-start gap-2">
        {addButton}
        <p className="text-sm text-[var(--color-text-secondary)]">{t('echoflowApiOfficialLogin.noTokens')}</p>
      </div>}
      {current && <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,210px),1fr))] gap-3">
        {field('group', current.group, current.label, <Layers size={16} strokeWidth={1.75} />)}
        {field('model', current.provider?.models.main || t('echoflowsihub.choose'),
          current.issue || (current.provider && t(formatLabels[current.provider.apiFormat])), <Boxes size={16} strokeWidth={1.75} />)}
      </div>}
      {panel === 'manage' && <div id={panelId} className="flex min-w-0 flex-col gap-3 border-t border-[var(--color-border-separator)] pt-3">
        <div className="flex flex-wrap items-center gap-2">
          {tokens.length > 0 && <SearchField containerClassName="min-w-0 flex-[1_1_150px]" label={t('echoflowsihub.search')}
            placeholder={t('echoflowsihub.search')} value={query} onChange={setQuery} clearLabel={t('common.clearSearch')} />}
          {groups.length > 0 && <SelectField labelHidden label={t('echoflowsihub.group')} containerClassName="min-w-0 max-w-full"
            options={[{ value: '', label: t('echoflowsihub.all') }, ...groups.map(group => ({ value: group, label: group }))]}
            value={groupFilter} onChange={setFilter} />}
          {addButton}
        </div>
        {dedicated && keysState === 'loading' && <p role="status">{t('common.loading')}</p>}
        {dedicated && keysState === 'failed' && <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-[var(--color-error)]">{t('echoflowApiOfficialLogin.loadFailed')}</p>
          <Button variant="secondary" size="sm" onClick={() => setRetry(value => value + 1)}>{t('common.retry')}</Button>
        </div>}
        {visible.map(item => {
          const token = item.token
          const quota = token.unlimitedQuota ? t('echoflowApiOfficialLogin.unlimitedQuota')
            : token.remainQuotaText ?? (token.remainQuota !== undefined ? currency.format(token.remainQuota) : null)
          const usageQuota = tokenUsage[token.id]
          const usageLabel = usageQuota !== undefined
            ? t('echoflowsihub.weeklyUsage', { value: (usageQuota / 500000).toFixed(2) })
            : undefined
          const details = [item.group, quota, usageLabel, item.issue, item.provider && t('echoflowApiOfficialLogin.added'),
            item.provider?.id === activeId && t('settings.providers.default')]
          return <div key={item.id} role="group" aria-label={item.label} className="flex flex-wrap items-center gap-2 text-sm">
            <div className="min-w-0 flex-[1_1_160px]">
              <p className="break-words">{item.label}</p>
              <p className="break-words text-xs text-[var(--color-text-secondary)]">
                {details.filter(Boolean).join(' · ')}
              </p>
            </div>
            <Button size="sm" variant="secondary" disabled={busy || !!item.issue} aria-haspopup="dialog"
              onClick={() => setDraft(item.source)}>{item.source.kind === 'personal' ? t('echoflowsihub.verify') : t('echoflowsihub.configure')}</Button>
            {item.source.kind === 'personal' ? <>
              <IconButton label={t('common.rename')} icon={<Pencil size={14} strokeWidth={1.75} />} disabled={busy}
                aria-haspopup="dialog" onClick={() => setEdit({ action: 'rename', token })} />
              <IconButton label={t('echoflowsihub.remove')} icon={<Trash2 size={14} strokeWidth={1.75} />} disabled={busy}
                aria-haspopup="dialog" tone="muted" hoverTone="danger" onClick={() => setEdit({ action: 'remove', token })} />
            </> : <Button variant="secondary" size="sm" disabled={!!item.provider || !!item.issue || busy} onClick={() => onAddFromToken({
              endpoint, userId: account?.userId, tokenId: token.id, tokenName: token.name,
              keyPreview: token.keyPreview, remainQuota: token.remainQuota, unlimitedQuota: token.unlimitedQuota,
            })}>{t('echoflowsihub.advanced')}</Button>}
            {!dedicated && item.source.kind === 'account' && <Button variant="ghost" size="sm" disabled={busy || resetBusy}
              onClick={() => { setResetTarget(token); setResetError(false) }}>
              {t('settings.echoflowAPIOfficialLogin.freeReset')}
            </Button>}
            {!dedicated && item.source.kind === 'account' && !token.keyPreview && <Button variant="secondary" size="sm" disabled={busy}
              aria-haspopup="dialog" onClick={() => { setBindTarget(token); setBindValue(''); setBindError(undefined) }}>
              {t('echoflowsihub.bindKey')}
            </Button>}
            {!dedicated && item.source.kind === 'account' && <IconButton label={t('common.rename')} icon={<Pencil size={14} strokeWidth={1.75} />}
              disabled={busy} aria-haspopup="dialog" onClick={() => {
                setRenameTarget(token)
                setRenameValue(token.name)
                setRenamePriority(token.routingPriority ?? 'auto')
                setRenameError(false)
              }} />}
          </div>
        })}
        {!visible.length && (!dedicated || keysState === 'ready') && <p role="status" className="text-sm text-[var(--color-text-secondary)]">
          {tokens.length ? t('echoflowsihub.noResults') : dedicated ? t('echoflowsihub.empty')
            : connected && createToken ? t('echoflowApiOfficialLogin.noTokens') : t('echoflowsihub.unavailable')}
        </p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-[1_1_200px] text-xs text-[var(--color-text-secondary)]">
            {dedicated ? t('echoflowsihub.keyHint') : t('echoflowsihub.tokenHint')}
          </p>{consoleButton}
        </div>
      </div>}
      {draft && <EchoFlowModelDialog choices={choices} draft={draft} setDraft={setDraft} busy={busy}
        close={() => setDraft(undefined)} verified={updatePersonalGroup}
        saved={({ id, source, token }, group) => {
          if (source.kind === 'personal' && token && token.group !== group) updatePersonalGroup(token, group)
          setSelected(id)
          setDraft(undefined)
          if (panel === 'manage') manageButton.current?.focus()
          setPanel(null)
          onChannelSaved?.(source.kind)
        }} />}
      {edit && <CredentialDialog edit={edit} dedicated={dedicated} busy={busy} createToken={createToken}
        close={() => setEdit(undefined)} changed={credentialChanged} />}
      <ConfirmDialog open={!!resetTarget} onClose={() => { if (!resetBusy) setResetTarget(undefined) }}
        onConfirm={resetAccountToken} title={t('settings.echoflowAPIOfficialLogin.freeResetTitle')}
        body={<div className="flex flex-col gap-2">
          <p>{t('settings.echoflowAPIOfficialLogin.freeResetWarning')}</p>
          {resetError && <p role="alert" className="text-sm text-[var(--color-error)]">{t('settings.echoflowAPIOfficialLogin.freeStatusFailed')}</p>}
        </div>}
        confirmLabel={t('settings.echoflowAPIOfficialLogin.freeReset')} cancelLabel={t('common.cancel')} loading={resetBusy} />
      {bindTarget && <ActionDialog open onClose={() => { if (!bindBusy) setBindTarget(undefined) }}
        title={t('echoflowsihub.bindKey')} body={<div className="flex flex-col gap-3 text-sm">
          <p className="text-[var(--color-text-secondary)]">{t('echoflowsihub.bindKeyHint')}</p>
          <Input label={t('echoflowsihub.bindKeyInput')} type="password" autoComplete="off" value={bindValue} disabled={bindBusy}
            error={bindError} onChange={event => { setBindValue(event.target.value); setBindError(undefined) }} />
        </div>}
        actions={[
          { label: t('common.cancel'), onClick: () => { if (!bindBusy) setBindTarget(undefined) } },
          { label: t('echoflowsihub.bindKey'), variant: 'primary', onClick: submitBindKey, loading: bindBusy, disabled: !bindValue.trim() },
        ]} />}
      {renameTarget && <ActionDialog open onClose={() => { if (!renameBusy) setRenameTarget(undefined) }}
        title={t('common.rename')} body={<div className="flex flex-col gap-3 text-sm">
          <Input label={t('echoflowsihub.name')} value={renameValue} maxLength={30} disabled={renameBusy}
            error={renameError ? t('echoflowsihub.renameFailed') : undefined} onChange={event => { setRenameValue(event.target.value); setRenameError(false) }} />
          <SelectField label={t('echoflowsihub.routingPriority')} value={renamePriority} disabled={renameBusy}
            onChange={value => { setRenamePriority(value); setRenameError(false) }}
            options={['auto', 'price', 'speed', 'success_rate'].map(value => ({ value, label: t(`echoflowsihub.priority_${value}` as TranslationKey) }))} />
        </div>}
        actions={[
          { label: t('common.cancel'), onClick: () => { if (!renameBusy) setRenameTarget(undefined) } },
          { label: t('common.save'), variant: 'primary', onClick: submitRename, loading: renameBusy, disabled: !renameValue.trim() },
        ]} />}
    </section>
  )
}
