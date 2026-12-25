import { useId } from 'react'
import { FontSizeRow } from './FontSizeRow'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import {
  SettingsBlock,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/SettingsSection'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { useTranslation } from '@/i18n'
import { getChatAppearanceStyle, type ChatAppearance } from '@/lib/chatAppearance'
import { useChatAppearanceStore } from '@/stores/chatAppearanceStore'
import {
  type SelectionMenuPlacement,
  useSelectionMenuPlacementStore,
} from '@/stores/selectionMenuPlacementStore'

export function ChatAppearanceSettings() {
  const t = useTranslation()
  const { appearance, setAppearance, resetAppearance } = useChatAppearanceStore()
  const { placement, setPlacement } = useSelectionMenuPlacementStore()
  const previewId = useId()

  return (
    <SettingsSection
      title={t('settings.chatAppearance.title')}
      description={t('settings.chatAppearance.description')}
      action={(
        <Button size="sm" variant="ghost" onClick={resetAppearance}>
          {t('settings.chatAppearance.reset')}
        </Button>
      )}
    >
      <SettingsGroup>
        <SettingsRow title={t('settings.chatAppearance.font')}>
          <SegmentedControl<ChatAppearance['font']>
            label={t('settings.chatAppearance.font')}
            size="sm"
            className="max-sm:grid max-sm:w-full max-sm:grid-cols-2"
            value={appearance.font}
            onChange={(font) => setAppearance({ font })}
            items={[
              { value: 'system', label: t('settings.chatAppearance.fontSystem') },
              { value: 'sans', label: t('settings.chatAppearance.fontSans') },
              { value: 'serif', label: t('settings.chatAppearance.fontSerif') },
              { value: 'mono', label: t('settings.chatAppearance.fontMono') },
            ]}
          />
        </SettingsRow>
        <FontSizeRow
          title={t('settings.chatAppearance.fontSize')}
          description={t('settings.chatAppearance.hint')}
          min={12}
          max={24}
          value={appearance.fontSize}
          valueText={`${appearance.fontSize}px`}
          onChange={(fontSize) => setAppearance({ fontSize })}
        />
        <SettingsRow title={t('settings.chatAppearance.width')}>
          <SegmentedControl<ChatAppearance['width']>
            label={t('settings.chatAppearance.width')}
            size="sm"
            value={appearance.width}
            onChange={(width) => setAppearance({ width })}
            items={[
              { value: 'standard', label: t('settings.chatAppearance.widthStandard') },
              { value: 'wide', label: t('settings.chatAppearance.widthWide') },
              { value: 'full', label: t('settings.chatAppearance.widthFull') },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          title={t('settings.chatAppearance.selectionMenuPlacement')}
          description={t('settings.chatAppearance.selectionMenuPlacementHint')}
        >
          <SegmentedControl<SelectionMenuPlacement>
            label={t('settings.chatAppearance.selectionMenuPlacement')}
            size="sm"
            value={placement}
            onChange={setPlacement}
            items={[
              { value: 'auto', label: t('settings.chatAppearance.selectionMenuPlacementAuto') },
              { value: 'above', label: t('settings.chatAppearance.selectionMenuPlacementAbove') },
            ]}
          />
        </SettingsRow>
        <SettingsBlock>
          <p id={previewId} className="mb-2 text-xs font-medium text-[var(--color-text-tertiary)]">{t('settings.chatAppearance.preview')}</p>
          <div
            role="region"
            aria-labelledby={previewId}
            className="min-w-0 overflow-hidden rounded-[var(--radius-md)] bg-[var(--color-surface-container)] px-4 py-3"
            style={getChatAppearanceStyle(appearance)}
          >
            <MarkdownRenderer className="chat-reading-markdown" content={t('settings.chatAppearance.previewMarkdown')} />
          </div>
        </SettingsBlock>
      </SettingsGroup>
    </SettingsSection>
  )
}
