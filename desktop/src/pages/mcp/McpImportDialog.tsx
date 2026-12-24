import { useEffect, useRef, useState } from 'react'
import { getBaseUrl } from '@/api/client'
import { mcpApi } from '@/api/mcp'
import { DirectoryPicker } from '@/components/composite/DirectoryPicker'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { SelectField } from '@/components/ui/SelectField'
import { useTranslation, type TranslationKey } from '@/i18n'
import { useMcpStore } from '@/stores/mcpStore'
import { useSessionStore } from '@/stores/sessionStore'
import type { McpImportItem, McpWritableScope } from '@/types/mcp'

const scopes: McpWritableScope[] = ['local', 'project', 'user']
const statusKeys: Record<McpImportItem['status'], TranslationKey> = {
  add: 'common.add',
  conflict: 'settings.mcp.import.conflict',
  invalid: 'settings.mcp.import.invalid',
  added: 'configImport.success',
  failed: 'configImport.failed',
}

async function readServers(file: File): Promise<Record<string, unknown>> {
  if (file.size > 1024 * 1024) throw new Error()
  const text = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reader.onabort = () => reject(new Error())
    reader.readAsText(file)
  })
  const servers: unknown = JSON.parse(text)?.mcpServers
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error()
  return servers as Record<string, unknown>
}

type Preview = {
  file: File
  scope: McpWritableScope
  cwd?: string
  host: string
  servers: Record<string, unknown>
  items: McpImportItem[]
}

export function McpImportDialog({ currentWorkDir, onClose }: { currentWorkDir?: string; onClose: () => void }) {
  const t = useTranslation()
  const [scope, setScope] = useState<McpWritableScope>('local')
  const [path, setPath] = useState(currentWorkDir ?? '')
  const cwd = scope === 'user' ? undefined : path
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState<Preview>()
  const [selected, setSelected] = useState(new Set<string>())
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const operation = useRef<AbortController | null>(null)
  const current = preview?.file === file && preview?.scope === scope && preview.cwd === cwd ? preview : undefined

  useEffect(() => {
    setPreview(undefined)
    setError(false)
    setLoading(false)
    if (!file || cwd === '') return
    const host = getBaseUrl()
    let disposed = false
    setLoading(true)
    void readServers(file).then(async servers => {
      if (disposed || getBaseUrl() !== host) return
      const { items } = await mcpApi.importServers('preview', scope, servers, cwd)
      if (disposed || getBaseUrl() !== host) return
      setPreview({ file, scope, cwd, host, servers, items })
      setSelected(new Set(items.filter(item => item.status === 'add').map(item => item.name)))
    }).catch(() => {
      if (!disposed) setError(true)
    }).finally(() => {
      if (!disposed) setLoading(false)
    })
    return () => { disposed = true }
  }, [file, scope, cwd])

  useEffect(() => () => {
    operation.current?.abort()
    operation.current = null
  }, [])

  function close() {
    if (operation.current) operation.current.abort()
    else onClose()
  }

  async function apply() {
    if (!current || operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setSaving(true)
    try {
      for (const item of current.items) {
        if (controller.signal.aborted) break
        if (getBaseUrl() !== current.host) {
          setError(true)
          break
        }
        if (!selected.has(item.name) || item.status !== 'add') continue
        // Cancellation stops the next registration. An accepted write must
        // settle before the list is read back, even when the dialog unmounts.
        let status: McpImportItem['status'] = 'failed'
        try {
          const result = await mcpApi.importServers('apply', scope, { [item.name]: current.servers[item.name] }, cwd)
          const saved = result.items[0]
          if (saved?.name === item.name) status = saved.status
        } catch {
          // A lost response is not permission to repeat a write.
        }
        if (operation.current !== controller) break
        setPreview(previous => previous && ({
          ...previous,
          items: previous.items.map(row => row.name === item.name ? { ...row, status } : row),
        }))
        setSelected(previous => {
          const remaining = new Set(previous)
          remaining.delete(item.name)
          return remaining
        })
      }
    } finally {
      const { sessions, activeSessionId } = useSessionStore.getState()
      const active = sessions.find(session => session.id === activeSessionId)?.workDir
      if (getBaseUrl() === current.host) {
        await useMcpStore.getState().fetchServersForKnownProjects(active ?? undefined, cwd)
      }
      if (operation.current === controller) {
        operation.current = null
        setSaving(false)
        if (controller.signal.aborted) onClose()
      }
    }
  }

  return (
    <Modal open title={t('configImport.title')} onClose={close} typography="interface" footer={(
      <>
        <Button variant="secondary" onClick={close}>{t(saving || selected.size ? 'common.cancel' : 'common.close')}</Button>
        <Button variant="primary" disabled={!current || !selected.size || loading || saving} loading={saving} onClick={apply}>
          {t(saving ? 'configImport.importing' : 'configImport.import')}
        </Button>
      </>
    )}>
      <fieldset disabled={saving} className="space-y-4">
        <SelectField
          label={t('settings.mcp.form.scope')}
          options={scopes.map(value => ({ value, label: t(`settings.mcp.scope.${value}`) }))}
          value={scope}
          onChange={setScope}
          hint={t(`settings.mcp.scopeDesc.${scope}`)}
        />
        {scope !== 'user' && <DirectoryPicker value={path} onChange={setPath} />}
        <Input label="mcp.json" type="file" accept=".json,application/json" onChange={event => setFile(event.target.files?.[0])} />
      </fieldset>
      {error && <p role="alert" className="mt-3 text-sm text-[var(--color-error)]">{t('configImport.failed')}</p>}
      {loading && <p role="status" className="mt-3 text-sm">{t('common.loading')}</p>}
      {current && <div aria-live="polite" className="mt-4 space-y-3 break-all">
        {current.items.map(item => (
          <Checkbox
            key={item.name}
            label={item.name || t('configImport.unknown')}
            description={[item.transport, t(statusKeys[item.status])].filter(Boolean).join(' · ')}
            checked={selected.has(item.name) || item.status === 'added'}
            disabled={saving || item.status !== 'add'}
            onChange={event => {
              const next = new Set(selected)
              if (event.target.checked) next.add(item.name)
              else next.delete(item.name)
              setSelected(next)
            }}
          />
        ))}
      </div>}
    </Modal>
  )
}
