import { ApiError, type ApiClient } from './client'
import {
  actOnTeamPlan,
  actionKey,
  editTeamPlan,
  loadTeamView,
  canPauseTeam,
  controlTeam,
  resumableMember,
  teamControlView,
  type TeamView,
  newerTeamPlan,
  teamPlanErrorText,
  type TeamPlanAction,
  type TeamPlanEdit,
  type TeamPlanRecord,
} from './teamPlan'

export type TeamPlanPending = 'edit' | TeamPlanAction | 'pause' | 'resume'
export type TeamPlanSnapshot = TeamView & {
  pending: TeamPlanPending | null
  error: string
}

/**
 * 方案在电脑上已经变了（别处改过、已开始启动）或已经没了（团队被删）：
 * 手里这份不能再用，要重新读取。
 */
const isStale = (error: unknown) => error instanceof ApiError && (error.status === 409 || error.status === 404)
const samePlan = (a: TeamPlanRecord, b: TeamPlanRecord | null) =>
  a.planId === b?.planId && a.sessionId === b.sessionId && a.teamName === b.teamName && a.incarnationId === b.incarnationId

/**
 * 一个会话的团队方案：读取、修改和操作都经过这里。改动直接保存到电脑，
 * 手机上没有“未保存”的草稿；失败时保留原方案并给出原因。
 */
export class TeamPlanSync {
  #snapshot: TeamPlanSnapshot = { plan: null, pending: null, error: '' }
  #listeners = new Set<() => void>()
  #loads = 0
  // 同一版本上的同一操作重试时沿用 requestId，电脑按幂等处理，不会启动两次。
  #requestIds = new Map<string, string>()

  constructor(
    private readonly client: Pick<ApiClient, 'get' | 'patch' | 'post'>,
    private readonly sessionId: string,
    private readonly newRequestId: () => string
  ) {}

  get snapshot() {
    return this.#snapshot
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  #set(patch: Partial<TeamPlanSnapshot>) {
    this.#snapshot = { ...this.#snapshot, ...patch }
    for (const listener of this.#listeners) listener()
  }

  #accept(view: TeamView) {
    const current = this.#snapshot.plan
    if (view.plan !== null && view.plan?.sessionId !== this.sessionId) return
    const plan = newerTeamPlan(current, view.plan)
    if (plan !== view.plan) return
    const control = teamControlView(view)
    const oldControl = this.#snapshot.control
    if (plan && samePlan(plan, current) && control && oldControl && control.revision < oldControl.revision) return
    if (plan === current && oldControl === control) return
    // 换了方案或状态，之前那次操作的报错已经不适用。
    const moved = !plan || !samePlan(plan, current) || plan.state !== current?.state || control?.revision !== oldControl?.revision
    if (moved || plan?.revision !== current?.revision) this.#requestIds.clear()
    this.#set({ plan, control, ...(moved ? { error: '' } : {}) })
  }

  /** 只采用最后发起的那次读取：先发后到的旧结果（包括团队已删前的方案）不能盖住新的。 */
  async load(signal?: AbortSignal) {
    const load = ++this.#loads
    try {
      const next = await loadTeamView(this.client, this.sessionId, signal)
      if (load === this.#loads && !signal?.aborted) this.#accept(next)
    } catch (error) {
      if (load === this.#loads && !signal?.aborted && error instanceof ApiError && error.status === 404 &&
          error.code === 'NOT_FOUND') this.#accept({ plan: null })
      // 读不到就保留上一次的结果，不打扰聊天；下一次信号或重连会再读。
    }
  }

  async #run(kind: TeamPlanPending, task: (plan: TeamPlanRecord) => Promise<TeamView>) {
    const plan = this.#snapshot.plan
    if (!plan || this.#snapshot.pending) return false
    this.#set({ pending: kind, error: '' })
    try {
      const next = await task(plan)
      if (!samePlan(plan, this.#snapshot.plan) || !samePlan(plan, next.plan)) return false
      this.#loads++
      this.#accept(next)
      return true
    } catch (error) {
      if (!samePlan(plan, this.#snapshot.plan)) return false
      const control = kind === 'pause' || kind === 'resume'
      this.#set({ error: control && error instanceof ApiError && [403, 404, 405].includes(error.status)
        ? '这台电脑尚未允许通过当前连接控制团队。' : teamPlanErrorText(error) })
      if (isStale(error)) void this.load()
      return false
    } finally {
      this.#set({ pending: null })
    }
  }

  edit(edit: TeamPlanEdit) {
    return this.#run('edit', async plan => ({ plan: await editTeamPlan(this.client, plan, edit) }))
  }

  act(action: TeamPlanAction, feedback?: string) {
    return this.#run(action, async (plan) => {
      const key = JSON.stringify([actionKey(plan, action), feedback])
      const requestId = this.#requestIds.get(key) ?? this.newRequestId()
      this.#requestIds.set(key, requestId)
      const next = await actOnTeamPlan(this.client, plan, action, requestId, feedback)
      this.#requestIds.delete(key)
      return { plan: next }
    })
  }

  async control(action: 'pause' | 'resume', snapshot: TeamPlanSnapshot, sessions: string[] = []) {
    const { plan, control } = snapshot
    if (snapshot !== this.#snapshot || plan?.state !== 'running' || !control ||
        control.state === 'pausing' || control.state === 'resuming') return false
    const members = control.members.filter(member => resumableMember(member) && sessions.includes(member.sessionId))
      .map(({ id, sessionId }) => ({ id, sessionId }))
    if (action === 'pause' ? !canPauseTeam(control) || sessions.length : !members.length || sessions.length !== members.length)
      return false
    return this.#run(action, async current => {
      const key = JSON.stringify([plan.incarnationId, plan.planId, plan.revision, control.revision, action, members])
      const requestId = this.#requestIds.get(key) ?? this.newRequestId()
      this.#requestIds.set(key, requestId)
      const result = await controlTeam(this.client, current, control, action, requestId, members)
      if (result.plan?.state === 'running' && !teamControlView(result)) throw new Error('电脑尚未确认成员状态，请刷新后核对。')
      this.#requestIds.delete(key)
      return result
    })
  }
}
