import { useEffect, useId, useState } from 'react'
import { Check, Palette } from 'lucide-react'
import { resolveThemeColors, themePalettes, type SavedTheme, type ThemeManifest } from '@/api/themes'
import {
  SettingsBlock, SettingsGroup, SettingsPageHeader, SettingsRow, SettingsSection, SettingsSwitchRow,
} from '@/components/settings/SettingsSection'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { SelectField } from '@/components/ui/SelectField'
import { SideChatSurface } from '@/components/sideChat/SideChatSurface'
import { downloadTheme } from '@/features/theme/themePack'
import { useTranslation, type TranslationKey } from '@/i18n'
import { useSideChatStore } from '@/stores/sideChatStore'
import { draftFailure, useThemeStore } from '@/stores/themeStore'
import { useUIStore } from '@/stores/uiStore'
import { THEME_MODES, type ThemeMode } from '@/types/settings'

const paletteLabels: Record<ThemeMode, TranslationKey> = {
  white: 'settings.general.appearance.white',
  paper: 'settings.general.appearance.paper',
  'warm-classic': 'settings.general.appearance.warmClassic',
  celadon: 'settings.general.appearance.celadon',
  dark: 'settings.general.appearance.dark',
  'ink-blue': 'settings.general.appearance.inkBlue',
}

const fields = [
  ['--cc-bg', 'background'], ['--cc-s0', 'sidebar'], ['--cc-t1', 'foreground'],
  ['--cc-t2', 'secondary'], ['--cc-ac', 'accent'],
] as const

type ThemeLabel = typeof fields[number][1] | 'title' | 'new' | 'base' | 'saveApply' | 'copy' | 'restore'
  | 'export' | 'wallpaper' | 'mascot' | 'prompt' | 'hint' | 'invalid' | 'contrast' | 'conflict' | 'redo'
  | 'deleteConfirm' | 'unavailable'
  | 'studio' | 'studioPrompt' | 'studioError'

function themeKey(label: ThemeLabel) {
  return ('settings.themes.' + label) as TranslationKey
}

function FilePicker({ kind, disabled }: { kind?: 'wallpaper' | 'mascot'; disabled: boolean }) {
  const id = useId()
  const t = useTranslation()
  const label = kind ? t(themeKey(kind)) : t('configImport.import')
  const importFile = useThemeStore(state => state.importFile)
  return (
    <>
      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => document.getElementById(id)?.click()}>
        {label}
      </Button>
      <Input
        id={id}
        hidden
        disabled={disabled}
        type="file"
        accept={kind ? 'image/png,image/jpeg,image/webp' : '.json,.zip'}
        aria-label={label}
        onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void importFile(file, kind)
        }}
      />
    </>
  )
}

function ThemeEditor({ draft }: { draft: ThemeManifest }) {
  const t = useTranslation()
  const [prompt, setPrompt] = useState('')
  const store = useThemeStore()
  const { saving, patch, save, targetId, preview, setPreview, history, future } = store
  const invalid = draftFailure(draft)
  const colors = invalid ? { ...themePalettes[draft.base], ...draft.tokens } : resolveThemeColors(draft)
  const expired = !!targetId && store.editRevision !== store.snapshot?.revision
  const issue = invalid ?? store.error ?? (expired ? 'conflict' : null)
  const canSave = !saving && !invalid && !expired

  return (
    <SettingsGroup>
      <SettingsSwitchRow title={t('workspace.preview')} checked={preview} onChange={setPreview} disabled={!!invalid} />
      <SettingsBlock className="grid gap-3 sm:grid-cols-2">
        <Input
          label={t('settings.mcp.form.name')}
          value={draft.name}
          maxLength={100}
          onChange={event => patch({ name: event.currentTarget.value })}
        />
        <SelectField
          label={t(themeKey('base'))}
          options={THEME_MODES.map(value => ({ value, label: t(paletteLabels[value]) }))}
          value={draft.base}
          onChange={base => patch({ base })}
        />
      </SettingsBlock>
      <SettingsBlock className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {fields.map(([token, label]) => (
          <Input
            key={token}
            type="color"
            label={t(themeKey(label))}
            value={colors[token]}
            hint={colors[token]}
            className="cursor-pointer"
            onChange={event => patch({ tokens: { [token]: event.currentTarget.value } })}
          />
        ))}
      </SettingsBlock>
      <SettingsBlock>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={event => {
            event.preventDefault()
            if (store.prompt(prompt)) setPrompt('')
          }}
        >
          <Input
            label={t(themeKey('prompt'))}
            containerClassName="min-w-0 flex-1"
            value={prompt}
            placeholder={t(themeKey('hint'))}
            maxLength={512}
            onChange={event => setPrompt(event.currentTarget.value)}
          />
          <Button type="submit" size="md" variant="secondary" disabled={!prompt.trim()}>
            {t('settings.plugins.apply')}
          </Button>
        </form>
      </SettingsBlock>
      <SettingsBlock className="flex flex-wrap gap-4">
        {(['wallpaper', 'mascot'] as const).map(kind => {
          const source = kind === 'wallpaper' ? draft.visuals?.wallpaper?.source : draft.visuals?.mascot?.assetId
          return (
            <div key={kind} className="flex flex-wrap items-center gap-2">
              {source && <img src={source} alt="" className="h-9 w-12 rounded-[var(--radius-sm)] object-contain" />}
              <FilePicker kind={kind} disabled={saving} />
              {source && (
                <Button
                  variant="danger-ghost"
                  size="sm"
                  aria-label={t('common.delete') + ' ' + t(themeKey(kind))}
                  onClick={() => patch({ visuals: { ...draft.visuals, [kind]: undefined } })}
                >
                  {t('common.delete')}
                </Button>
              )}
            </div>
          )
        })}
      </SettingsBlock>
      <SettingsBlock>
        {issue && <p role="alert" className="mb-3 text-sm text-[var(--color-on-error-container)]">{t(themeKey(issue))}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={!canSave} onClick={() => void save(true)}>{t(themeKey('saveApply'))}</Button>
          <Button variant="secondary" disabled={!canSave} onClick={() => void save(false)}>{t('common.save')}</Button>
          {targetId && (
            <Button variant="secondary" disabled={saving || !!invalid} onClick={() => void save(false, true)}>
              {t(themeKey('copy'))}
            </Button>
          )}
          <Button variant="ghost" disabled={history.length === 0} onClick={store.undo}>{t('common.undo')}</Button>
          <Button variant="ghost" disabled={future.length === 0} onClick={store.redo}>{t(themeKey('redo'))}</Button>
          <Button variant="ghost" onClick={store.cancel}>{t('common.cancel')}</Button>
        </div>
      </SettingsBlock>
    </SettingsGroup>
  )
}

function ThemeLibrary() {
  const t = useTranslation()
  const { snapshot, start, edit, apply, remove, refresh, error, loading, saving } = useThemeStore()
  const base = useUIStore(state => state.theme)
  const [pending, setPending] = useState<{ entry: SavedTheme; revision: number }>()
  const [exportFailed, setExportFailed] = useState(false)
  const [studioChatId, setStudioChatId] = useState<string>()
  const [studioBusy, setStudioBusy] = useState(false)
  const [studioError, setStudioError] = useState(false)
  const issue = exportFailed ? 'unavailable' : error
  return (
    <SettingsGroup>
      <SettingsBlock className="flex flex-wrap items-center gap-2">
        <Button disabled={!snapshot || saving} onClick={() => start(base, t(themeKey('new')))}>
          {t(themeKey('new'))}
        </Button>
        <Button
          variant="secondary"
          disabled={saving || studioBusy}
          onClick={async () => {
            setStudioError(false)
            setStudioBusy(true)
            try {
              const id = await useSideChatStore.getState().open('theme-studio')
              setStudioChatId(id)
            } catch {
              setStudioError(true)
            } finally {
              setStudioBusy(false)
            }
          }}
        >
          <Palette size={14} aria-hidden="true" />
          {t(themeKey('studio'))}
        </Button>
        <FilePicker disabled={!snapshot || saving} />
        {snapshot?.activeId && (
          <Button variant="ghost" size="sm" disabled={saving} onClick={() => void apply(null)}>
            {t(themeKey('restore'))}
          </Button>
        )}
        {loading && !snapshot && <span role="status">{t('common.loading')}</span>}
        {studioError && <span role="alert" className="text-sm text-[var(--color-on-error-container)]">{t(themeKey('studioError'))}</span>}
        {issue && (
          <>
            <span role="alert" className="text-sm text-[var(--color-on-error-container)]">{t(themeKey(issue))}</span>
            <Button size="sm" variant="secondary" disabled={loading} onClick={() => {
              setExportFailed(false)
              void refresh()
            }}>
              {t('common.retry')}
            </Button>
          </>
        )}
      </SettingsBlock>
      {snapshot?.themes.map(entry => {
        const { id, manifest } = entry
        const selected = snapshot.activeId === id
        const colors = resolveThemeColors(manifest)
        return (
          <SettingsRow
            key={id}
            layout="stack"
            title={(
              <span className="flex min-w-0 items-center gap-2">
                <span className="flex shrink-0 overflow-hidden rounded-[var(--radius-sm)] border border-[var(--color-border)]" aria-hidden="true">
                  {[colors['--cc-bg'], colors['--cc-s0'], colors['--cc-t1'], colors['--cc-ac']].map((color, index) => (
                    <span key={index} className="h-5 w-4" style={{ backgroundColor: color }} />
                  ))}
                </span>
                <span className="break-all">{manifest.name}</span>
              </span>
            )}
          >
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label={manifest.name}>
              <Button
                size="sm"
                variant={selected ? 'tonal' : 'secondary'}
                aria-pressed={selected}
                disabled={saving || selected}
                onClick={() => void apply(id)}
              >
                {selected && <Check size={14} aria-hidden="true" />}
                {t('settings.plugins.apply')}
              </Button>
              <Button size="sm" variant="ghost" disabled={saving} onClick={() => edit(id)}>{t('settings.memory.edit')}</Button>
              <Button size="sm" variant="ghost" onClick={() => {
                try { downloadTheme(manifest) } catch { setExportFailed(true) }
              }}>
                {t(themeKey('export'))}
              </Button>
              <Button size="sm" variant="danger-ghost" disabled={saving} onClick={() => setPending({ entry, revision: snapshot.revision })}>
                {t('common.delete')}
              </Button>
            </div>
          </SettingsRow>
        )
      })}
      {pending && (
        <ConfirmDialog
          open
          title={t('common.delete')}
          body={t(themeKey('deleteConfirm'), { name: pending.entry.manifest.name })}
          confirmLabel={t('common.delete')}
          cancelLabel={t('common.cancel')}
          loading={saving}
          onClose={() => setPending(undefined)}
          onConfirm={async () => {
            await remove(pending.entry.id, pending.revision)
            setPending(undefined)
          }}
        />
      )}
      <Modal
        open={!!studioChatId}
        onClose={() => {
          const closing = studioChatId
          setStudioChatId(undefined)
          if (closing) void useSideChatStore.getState().close(closing)
        }}
        title={t(themeKey('studio'))}
        width={860}
        typography="interface"
      >
        {studioChatId && (
          <div className="flex h-[70vh] min-h-0 flex-col gap-3">
            <p className="text-sm text-[var(--color-text-secondary)]">{t(themeKey('studioPrompt'))}</p>
            <div className="min-h-0 flex-1 overflow-hidden rounded-[var(--radius-md)] border border-[var(--color-border)]">
              <SideChatSurface parentSessionId="theme-studio" sideChatId={studioChatId} />
            </div>
          </div>
        )}
      </Modal>
    </SettingsGroup>
  )
}

export function ThemeSettings({ embedded = false }: { embedded?: boolean }) {
  const t = useTranslation()
  const { draft, hostId, connectionId, leaveSettings } = useThemeStore()
  useEffect(() => leaveSettings, [leaveSettings])
  const title = t(themeKey('title'))
  const content = draft ? <ThemeEditor draft={draft} /> : <ThemeLibrary key={JSON.stringify([hostId, connectionId])} />
  if (embedded) return <SettingsSection title={title}>{content}</SettingsSection>
  return (
    <>
      <SettingsPageHeader title={title} />
      {content}
    </>
  )
}
