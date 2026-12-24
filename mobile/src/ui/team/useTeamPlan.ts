import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { Platform } from 'react-native'
import { getRandomValues, randomUUID } from 'expo-crypto'
import { randomRequestId } from '../../core/requestId'
import type { ApiClient } from '../../core/client'
import type { TeamPlanAction, TeamPlanEdit } from '../../core/teamPlan'
import { TeamPlanSync, type TeamPlanSnapshot } from '../../core/teamPlanSync'

const EMPTY: TeamPlanSnapshot = { plan: null, pending: null, error: '' }
// The browser's own crypto: on a plain-http H5 page it has getRandomValues but no randomUUID.
const newRequestId = () =>
  randomRequestId(Platform.OS === 'web' ? globalThis.crypto : { randomUUID, getRandomValues })
const idle = () => () => {}

/**
 * 会话的团队方案（逻辑见 core/teamPlanSync）。电脑推 `team_plan_updated` / `team_deleted`
 * （signal 变化）、连接恢复、回合起止时重新读取。
 */
export function useTeamPlan({
  client,
  sessionId,
  ready,
  signal,
  turnActive,
  inspecting,
}: {
  client: ApiClient | null
  sessionId: string
  ready: boolean
  signal?: string
  turnActive: boolean
  inspecting?: boolean
}) {
  const sync = useMemo(() => (client ? new TeamPlanSync(client, sessionId, newRequestId) : null), [client, sessionId])
  const snapshot = useSyncExternalStore(sync?.subscribe ?? idle, () => sync?.snapshot ?? EMPTY)
  useEffect(() => {
    if (!sync || !ready) return
    const controller = new AbortController()
    void sync.load(controller.signal)
    return () => controller.abort()
  }, [sync, ready, signal, turnActive, inspecting])
  return {
    ...snapshot,
    edit: (edit: TeamPlanEdit) => ready && sync?.snapshot === snapshot ? sync.edit(edit) : Promise.resolve(false),
    act: (action: TeamPlanAction, feedback?: string) =>
      ready && sync?.snapshot === snapshot ? sync.act(action, feedback) : Promise.resolve(false),
    controlTeam: (action: 'pause' | 'resume', sessions?: string[]) =>
      ready && sync ? sync.control(action, snapshot, sessions) : Promise.resolve(false),
    reload: () => sync?.load(),
  }
}
export type TeamPlanController = ReturnType<typeof useTeamPlan>
