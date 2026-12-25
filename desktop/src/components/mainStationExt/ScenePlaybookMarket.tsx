import { useCallback, useEffect, useMemo, useState } from 'react'
import { LayoutTemplate } from 'lucide-react'
import { mainStationExtApi, type HomeScene, type PlaybookItem } from '@/api/mainStationExt'
import { ApiError } from '@/api/client'
import { useTranslation } from '@/i18n'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useTabStore } from '@/stores/tabStore'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { LoadingState } from '@/components/ui/LoadingState'
import { SearchField } from '@/components/ui/SearchField'
import { cx } from '@/lib/cx'
import { EXTENSION_PAGE_COLUMN } from '@/components/market/pageLayout'

export function ScenePlaybookMarket() {
  const t = useTranslation()
  const locale = useSettingsStore(state => state.locale)
  const addToast = useUIStore(state => state.addToast)
  const seedSceneDraft = useUIStore(state => state.seedSceneDraft)
  const [scenes, setScenes] = useState<HomeScene[]>([])
  const [playbooks, setPlaybooks] = useState<PlaybookItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [preparingId, setPreparingId] = useState<number | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [sceneResult, playbookResult] = await Promise.all([
        mainStationExtApi.listHomeScenes(),
        mainStationExtApi.listPlaybooks(),
      ])
      setScenes(sceneResult.scenes ?? [])
      setPlaybooks(playbookResult.items ?? [])
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || (err.body as { error?: string })?.error === 'MAIN_STATION_AUTH_REQUIRED')) {
        setError(t('mainStationExt.authRequired'))
      } else {
        setError(t('mainStationExt.loadFailed'))
      }
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => { void load() }, [load])

  const filteredPlaybooks = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return playbooks
    return playbooks.filter(item =>
      [item.title, item.titleEn, item.description, item.descriptionEn]
        .some(value => value?.toLowerCase().includes(needle)))
  }, [playbooks, query])

  const filteredScenes = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return scenes
    return scenes.filter(scene =>
      [scene.name, scene.nameEn, ...scene.prompts.map(p => `${p.title} ${p.prompt}`)]
        .some(value => value?.toLowerCase().includes(needle)))
  }, [scenes, query])

  const openDraft = (text: string) => {
    seedSceneDraft(text)
    useSessionStore.getState().setActiveSession(null)
    useTabStore.getState().setActiveTab(null)
    addToast({ type: 'info', message: t('mainStationExt.draftReady') })
  }

  const handlePlaybookCopy = async (item: PlaybookItem) => {
    setPreparingId(item.id)
    try {
      const prepared = await mainStationExtApi.preparePlaybook(item.id)
      openDraft(prepared.prompt)
    } catch {
      addToast({ type: 'error', message: t('mainStationExt.prepareFailed') })
    } finally {
      setPreparingId(null)
    }
  }

  const isZh = locale === 'zh' || locale === 'zh-TW'

  return (
    <div className={cx(EXTENSION_PAGE_COLUMN, 'flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto py-5')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-[13px] leading-5 text-[var(--color-text-tertiary)]">{t('mainStationExt.scenesSubtitle')}</p>
        <SearchField
          label={t('mainStationExt.searchScenes')}
          clearLabel={t('mainStationExt.clearSearch')}
          clearable
          value={query}
          onChange={setQuery}
          placeholder={t('mainStationExt.searchScenesPlaceholder')}
          containerClassName="w-72"
        />
      </div>
      {loading ? <LoadingState label={t('mainStationExt.loadingScenes')} variant="block" /> : null}
      {!loading && error ? (
        <EmptyState title={error} action={{ label: t('mainStationExt.retry'), onClick: () => void load(), variant: 'secondary' }} />
      ) : null}
      {!loading && !error ? (
        <>
          <section aria-label={t('mainStationExt.scenesSection')}>
            <h2 className="mb-3 text-lg font-semibold text-[var(--color-text-primary)]">{t('mainStationExt.scenesSection')}</h2>
            {filteredScenes.length === 0 ? (
              <EmptyState title={t('mainStationExt.noScenes')} variant="inline" />
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredScenes.map(scene => (
                  <Card key={scene.slug} padding="md" radius="lg">
                    <h3 className="text-[15px] font-semibold text-[var(--color-text-primary)]">
                      {isZh ? scene.name : scene.nameEn || scene.name}
                    </h3>
                    <div className="mt-2 flex flex-col gap-2">
                      {scene.prompts.slice(0, 5).map((prompt, index) => (
                        <div key={`${scene.slug}-${index}`} className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] bg-[var(--color-surface-container-low)] px-3 py-2">
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-medium text-[var(--color-text-primary)]">
                              {(isZh ? prompt.title : prompt.titleEn || prompt.title) || prompt.prompt.slice(0, 24)}
                            </p>
                            <p className="line-clamp-2 text-xs leading-5 text-[var(--color-text-secondary)]">
                              {isZh ? prompt.prompt : prompt.promptEn || prompt.prompt}
                            </p>
                          </div>
                          <Button size="sm" variant="tonal-outline" onClick={() => openDraft(isZh ? prompt.prompt : prompt.promptEn || prompt.prompt)}>
                            {t('mainStationExt.usePrompt')}
                          </Button>
                        </div>
                      ))}
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </section>

          <section aria-label={t('mainStationExt.playbooksSection')}>
            <h2 className="mb-3 text-lg font-semibold text-[var(--color-text-primary)]">{t('mainStationExt.playbooksSection')}</h2>
            {filteredPlaybooks.length === 0 ? (
              <EmptyState title={t('mainStationExt.noPlaybooks')} variant="inline" />
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {filteredPlaybooks.map(item => (
                  <Card key={item.id} padding="md" radius="lg" className="flex flex-col justify-between gap-3">
                    <div>
                      <h3 className="text-[15px] font-semibold text-[var(--color-text-primary)]">
                        {isZh ? item.title : item.titleEn || item.title}
                      </h3>
                      <p className="mt-1.5 line-clamp-3 text-[13px] leading-5 text-[var(--color-text-secondary)]">
                        {isZh ? item.description : item.descriptionEn || item.description}
                      </p>
                      {item.experts.length > 0 ? (
                        <p className="mt-2 text-xs text-[var(--color-text-tertiary)]">
                          {item.experts.map(expert => isZh ? expert.name : expert.nameEn || expert.name).join('、')}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<LayoutTemplate size={14} strokeWidth={1.75} aria-hidden="true" />}
                        loading={preparingId === item.id}
                        onClick={() => void handlePlaybookCopy(item)}
                      >
                        {t('mainStationExt.makeSimilar')}
                      </Button>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  )
}
