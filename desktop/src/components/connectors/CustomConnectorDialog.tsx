import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { SelectField } from '@/components/ui/SelectField'
import { useTranslation } from '@/i18n'
import { useConnectorStore } from '@/stores/connectorStore'
import { useSessionStore } from '@/stores/sessionStore'
import type { ConnectorAuthMode, CustomConnector } from '@/types/connector'
import { customConnectorDefinition } from '../../../../src/services/connectors/customConnector'

export function ConnectorAuthSelect({ value, onChange, disabled }: {
  value: ConnectorAuthMode
  onChange: (value: ConnectorAuthMode) => void
  disabled?: boolean
}) {
  const t = useTranslation()
  return (
    <SelectField<ConnectorAuthMode>
      size="md"
      label={t('connectors.custom.auth')}
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={[
        { value: 'oauth', label: 'OAuth' },
        { value: 'api-key', label: t('settings.providers.apiKey') + ' (Bearer)' },
        { value: 'none', label: t('connectors.custom.none') },
      ]}
    />
  )
}

function createId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return 'custom-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

export function CustomConnectorDialog({ onClose, onPrepared }: {
  onClose: () => void
  onPrepared: (id: string) => void
}) {
  const t = useTranslation()
  const [id] = useState(createId)
  const [name, setName] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [transport, setTransport] = useState<CustomConnector['transport']>('http')
  const [authMode, setAuthMode] = useState<ConnectorAuthMode>('oauth')
  const [failed, setFailed] = useState(false)
  const saving = useConnectorStore(state => !!state.pending[id])
  const definition = customConnectorDefinition(id, { name, endpoint, transport }, authMode)

  async function submit() {
    if (!definition?.custom || saving) return
    const sessionId = useSessionStore.getState().activeSessionId
    await useConnectorStore.getState().act(id, 'prepare', {
      custom: definition.custom, authMode, ...(sessionId ? { sessionId } : {}),
    })
    const state = useConnectorStore.getState()
    if (state.error && !state.items.some(item => item.id === id)) setFailed(true)
    else onPrepared(id)
  }

  return (
    <Modal
      open
      onClose={() => { if (!saving) onClose() }}
      title={t('connectors.custom.add')}
      typography="interface"
      footer={(
        <>
          <Button disabled={saving} variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={!definition || saving} loading={saving} variant="primary" onClick={submit}>{t('common.add')}</Button>
        </>
      )}
    >
      <fieldset className="space-y-4" disabled={saving}>
        <Input size="md" label={t('settings.mcp.form.name')} value={name} maxLength={80} onChange={event => setName(event.target.value)} />
        <Input
          size="md" label={t('settings.mcp.form.url')} value={endpoint} type="url" spellCheck={false}
          placeholder={t('settings.mcp.form.urlPlaceholder')} onChange={event => setEndpoint(event.target.value)}
          error={name && endpoint && !definition ? t('connectors.custom.invalid') : undefined}
        />
        <SelectField<CustomConnector['transport']>
          size="md" label={t('settings.mcp.form.transport')} value={transport} onChange={setTransport}
          options={[{ value: 'http', label: t('settings.mcp.transport.http') }, { value: 'sse', label: 'SSE' }]}
        />
        <ConnectorAuthSelect value={authMode} onChange={setAuthMode} />
        {failed && <p role="alert" className="text-sm text-[var(--color-error)]">{t('connectors.loadFailed')}</p>}
      </fieldset>
    </Modal>
  )
}
