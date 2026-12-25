import { useId, useState, type ReactNode } from 'react'

import { useTranslation } from '../../i18n'
import { useSettingsStore } from '../../stores/settingsStore'
import { useUIStore } from '../../stores/uiStore'
import type { AutoQuestionSettings } from '../../../../src/shared/autoQuestionSettings'
import { AUTO_QUESTION_TIMEOUT_OPTIONS } from '../../../../src/shared/autoQuestionSettings'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { SelectField } from '@/components/ui/SelectField'
import { Switch, type SwitchProps } from '@/components/ui/Switch'
import { SettingsBlock, SettingsGroup, SettingsRow, SettingsSection } from '@/components/settings/SettingsSection'

type AutomationSectionProps = Pick<SwitchProps, 'label' | 'checked' | 'onChange' | 'disabled' | 'description'> & {
  title: string
  summary: string
  children?: ReactNode
}

function AutomationSection({ title, summary, children, ...toggle }: AutomationSectionProps) {
  return (
    <SettingsSection title={title} description={summary}>
      <SettingsGroup>
        <SettingsBlock>
          <Switch {...toggle} />
        </SettingsBlock>
        {children}
      </SettingsGroup>
    </SettingsSection>
  )
}

export function AgentAutomationSettings() {
  const t = useTranslation()
  const timeoutId = useId()
  const addToast = useUIStore((state) => state.addToast)
  const workflowKeywordTriggerEnabled = useSettingsStore((state) => state.workflowKeywordTriggerEnabled)
  const setWorkflowKeywordTriggerEnabled = useSettingsStore((state) => state.setWorkflowKeywordTriggerEnabled)
  const agentTeamsEnabled = useSettingsStore((state) => state.agentTeamsEnabled)
  const setAgentTeamsEnabled = useSettingsStore((state) => state.setAgentTeamsEnabled)
  const autoQuestion = useSettingsStore((state) => state.autoQuestion)
  const setAutoQuestion = useSettingsStore((state) => state.setAutoQuestion)
  const autoDreamEnabled = useSettingsStore((state) => state.autoDreamEnabled)
  const setAutoDreamEnabled = useSettingsStore((state) => state.setAutoDreamEnabled)
  const [agentTeamsSaving, setAgentTeamsSaving] = useState(false)
  const [autoDreamConfirmOpen, setAutoDreamConfirmOpen] = useState(false)
  const [autoDreamActionRunning, setAutoDreamActionRunning] = useState(false)

  const handleAgentTeamsChange = async (enabled: boolean) => {
    if (agentTeamsSaving) return
    setAgentTeamsSaving(true)
    try {
      await setAgentTeamsEnabled(enabled)
    } catch {
      addToast({ type: 'error', message: t('settings.general.agentTeamsSaveFailed') })
    } finally {
      setAgentTeamsSaving(false)
    }
  }

  const updateAutoQuestion = (next: AutoQuestionSettings) => {
    void setAutoQuestion(next).catch(() => {
      addToast({ type: 'error', message: t('settings.general.autoQuestionSaveFailed') })
    })
  }

  const handleAutoDreamToggle = (enabled: boolean) => {
    if (enabled) {
      setAutoDreamConfirmOpen(true)
      return
    }
    void setAutoDreamEnabled(false)
  }

  const confirmAutoDreamEnable = async () => {
    setAutoDreamActionRunning(true)
    try {
      await setAutoDreamEnabled(true)
      setAutoDreamConfirmOpen(false)
    } finally {
      setAutoDreamActionRunning(false)
    }
  }

  return (
    <>
      <div className="grid min-w-0 gap-x-6 xl:grid-cols-2">
        <AutomationSection
          title={t('settings.general.workflowKeywordTitle')}
          summary={t('settings.general.workflowKeywordDescription')}
          checked={workflowKeywordTriggerEnabled}
          onChange={(enabled) => void setWorkflowKeywordTriggerEnabled(enabled)}
          label={t('settings.general.workflowKeywordEnabled')}
          description={t('settings.general.workflowKeywordHint')}
        />
        <AutomationSection
          title={t('settings.general.agentTeamsTitle')}
          summary={t('settings.general.agentTeamsDescription')}
          checked={agentTeamsEnabled}
          onChange={(enabled) => void handleAgentTeamsChange(enabled)}
          disabled={agentTeamsSaving}
          label={t('settings.general.agentTeamsEnabled')}
          description={t('settings.general.agentTeamsHint')}
        />
        <AutomationSection
          title={t('settings.general.autoQuestionTitle')}
          summary={t('settings.general.autoQuestionDescription')}
          checked={autoQuestion.enabled}
          onChange={(enabled) => updateAutoQuestion({ ...autoQuestion, enabled })}
          label={t('settings.general.autoQuestionEnabled')}
          description={t('settings.general.autoQuestionHint')}
        >
          {autoQuestion.enabled && (
            <SettingsRow title={t('settings.general.autoQuestionTimeout')} htmlFor={timeoutId}>
              <SelectField
                id={timeoutId}
                labelHidden
                label={t('settings.general.autoQuestionTimeout')}
                value={String(autoQuestion.timeoutMinutes)}
                options={AUTO_QUESTION_TIMEOUT_OPTIONS.map((minutes) => ({
                  value: String(minutes),
                  label: t('settings.general.autoQuestionMinutes', { count: minutes }),
                }))}
                onChange={(value) => updateAutoQuestion({ ...autoQuestion, timeoutMinutes: Number(value) })}
              />
            </SettingsRow>
          )}
        </AutomationSection>
        <AutomationSection
          title={t('settings.general.autoDreamTitle')}
          summary={t('settings.general.autoDreamDescription')}
          checked={autoDreamEnabled}
          onChange={handleAutoDreamToggle}
          label={t('settings.general.autoDreamEnabled')}
          description={autoDreamEnabled
            ? t('settings.general.autoDreamHintOn')
            : t('settings.general.autoDreamHintOff')}
        />
      </div>
      <ConfirmDialog
        open={autoDreamConfirmOpen}
        onClose={() => {
          if (!autoDreamActionRunning) setAutoDreamConfirmOpen(false)
        }}
        onConfirm={() => void confirmAutoDreamEnable()}
        title={t('settings.general.autoDreamConfirmTitle')}
        body={(
          <div className="space-y-2">
            <p>{t('settings.general.autoDreamConfirmKeepRunning')}</p>
            <p>{t('settings.general.autoDreamConfirmTokenCost')}</p>
          </div>
        )}
        confirmLabel={t('settings.general.autoDreamConfirmEnable')}
        cancelLabel={t('common.cancel')}
        confirmVariant="primary"
        loading={autoDreamActionRunning}
      />
    </>
  )
}
