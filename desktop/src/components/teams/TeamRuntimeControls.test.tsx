import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { teamPlansApi, type TeamRuntimeControl } from '@/api/teamPlans'
import { useTeamPlanStore } from '@/stores/teamPlanStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { TeamRuntimeControls } from './TeamRuntimeControls'
import type { TeamPlanRecord } from '../../../../src/shared/teamPlan'

vi.mock('@/components/controls/ModelSelector', () => ({
  ModelSelector: (props: { ariaLabel: string; onRuntimeSelectionChange: (next: { providerId: string; modelId: string }) => void }) =>
    <button aria-label={props.ariaLabel} onClick={() => props.onRuntimeSelectionChange({ providerId: 'fixture', modelId: 'new' })} />,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useTeamPlanStore.setState({ bySession: {} })
})

it('keeps running controls compact and shows individual durations after partial recovery', async () => {
  useSettingsStore.setState({ locale: 'en' })
  const plan = { sessionId: 'lead', planId: 'p', incarnationId: 'i', revision: 3, state: 'running', members: [], tasks: [] } as unknown as TeamPlanRecord
  const member = { id: 'a', name: 'Tester', sessionId: 's', runtime: { providerId: 'fixture', modelId: 'old' }, requestIds: [] }
  const control: TeamRuntimeControl = { revision: 0, state: 'running', members: [
    { ...member, state: 'running', selectable: false },
  ] }
  const send = vi.spyOn(teamPlansApi, 'control').mockResolvedValue({ plan, control: {
    revision: 1, state: 'partial', members: [
      { ...member, state: 'start_failed', selectable: true, startedAt: 1000, finishedAt: 6000 },
    ],
  } })
  useTeamPlanStore.setState({ bySession: { lead: { plan, control, loading: false, busy: false, error: null, conflict: false } } })
  render(<TeamRuntimeControls sessionId="lead" />)
  expect(screen.queryByRole('checkbox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
  expect(send).toHaveBeenCalledWith(plan, 'pause', 0, expect.any(String), undefined)
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Tester' })).toHaveAccessibleDescription(/Launch failed.*5s/))
})

it('only the selected failed member can change model and start, approval stays with the original request', async () => {
  useSettingsStore.setState({ locale: 'en' })
  const plan = { sessionId: 'lead', planId: 'p', incarnationId: 'i', revision: 3, state: 'running', members: [], tasks: [] } as unknown as TeamPlanRecord
  const runtime = { providerId: 'fixture', modelId: 'old' }
  const control: TeamRuntimeControl = { revision: 1, state: 'paused', members: [
    { id: 'a', name: 'Done', sessionId: 'a1', state: 'completed', runtime, selectable: false, requestIds: [] },
    { id: 'b', name: 'Review', sessionId: 'b1', state: 'waiting_approval', runtime, selectable: false, requestIds: ['req'] },
    { id: 'c', name: 'Build', sessionId: 'c1', state: 'start_failed', runtime, selectable: true, requestIds: [] },
  ] }
  const send = vi.spyOn(teamPlansApi, 'control').mockResolvedValue({ plan, control: { ...control, revision: 2, state: 'partial' } })
  useTeamPlanStore.setState({ bySession: { lead: { plan, control, loading: false, busy: false, error: null, conflict: false } } })
  render(<TeamRuntimeControls sessionId="lead" />)
  expect(screen.getByRole('checkbox', { name: 'Done' })).toBeDisabled()
  expect(screen.getByRole('checkbox', { name: 'Review' })).toHaveAccessibleDescription('Awaiting approval')
  expect(screen.getByRole('checkbox', { name: 'Review' })).toBeDisabled()
  expect(screen.getByRole('button', { name: /Resume/ })).toBeDisabled()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Build' }))
  fireEvent.click(screen.getByRole('button', { name: 'Build · Provider and model' }))
  fireEvent.click(screen.getByRole('button', { name: /Resume/ }))
  expect(send).toHaveBeenCalledWith(plan, 'resume', 1, expect.any(String), [{
    id: 'c', sessionId: 'c1', runtime: { providerId: 'fixture', modelId: 'new' },
  }])
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Build' })).not.toBeChecked())
  expect(control.members[1]?.requestIds).toEqual(['req'])
})
