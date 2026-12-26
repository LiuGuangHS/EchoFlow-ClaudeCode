import { sessionService } from './sessionService.js'
import { z } from 'zod/v4'
import { teamPlanRuntimeSchema, type TeamPlanAction, type TeamPlanIdentity, type TeamPlanRecord } from '../../shared/teamPlan.js'
import { approveTeamPlan, findTeamPlanForSession, mutateTeamPlan, mutateTeamPlanWithReceipt, readTeamPlan, replaceTeamPlan, TeamPlanError } from '../../utils/swarm/teamPlanStore.js'
import { resolvePresetProviderRuntime } from '../../utils/swarm/teamPlanPresetRuntime.js'

const identitySchema = z.object({
  sessionId: z.string().min(1), planId: z.string().min(1), incarnationId: z.string().min(1), expectedRevision: z.number().int().positive(),
})
export const teamPlanActionSchema = identitySchema.extend({ requestId: z.string().trim().min(1).max(256), feedback: z.string().optional() })
export const teamRuntimeActionSchema = identitySchema.extend({
  requestId: z.string().trim().min(1).max(256),
  controlRevision: z.number().int().nonnegative(),
  members: z.array(z.object({
    id: z.string().min(1),
    sessionId: z.string().min(1),
    runtime: teamPlanRuntimeSchema.strict().optional(),
  }).strict()).min(1).optional(),
}).strict()
export type TeamRuntimeAction = z.infer<typeof teamRuntimeActionSchema>
export const teamPlanPatchRequestSchema = identitySchema.extend({
  members: z.array(z.object({ id: z.string().min(1), agentType: z.string().min(1).optional(), runtime: teamPlanRuntimeSchema.optional() }).strict()).optional(),
  tasks: z.array(z.object({ id: z.string().min(1), ownerId: z.string().min(1) }).strict()).optional(),
}).strict()

export type TeamPlanRuntimeAdapter = {
  validate(plan: TeamPlanRecord): Promise<TeamPlanRecord>
  launch(plan: TeamPlanRecord): Promise<{ memberIds: Record<string, string> }>
  stop(planId: string): Promise<void>
  isRunning?(planId: string): boolean | Promise<boolean>
  /** Re-own an approved team whose owner was lost; its members restart on demand. */
  rehydrate?(plan: TeamPlanRecord): Promise<boolean>
  /** End the plan's team for good; with `unlessStarted`, only one no member joined. */
  end?(plan: TeamPlanRecord, options?: { unlessStarted?: boolean }): Promise<boolean>
  /** Take back a launch whose owner was lost, if it had not started any member. */
  reclaimUnstarted?(plan: TeamPlanRecord): Promise<boolean>
  notifyLeader?(plan: TeamPlanRecord, kind: TeamPlanLeaderNotice): Promise<void>
}
/** What the lead is told: `removed` is a cancel that also removed a team no member joined. */
export type TeamPlanLeaderNotice = 'approved' | 'returned' | 'cancelled' | 'removed' | 'ended'
const defaultRuntime: TeamPlanRuntimeAdapter = {
  isRunning: async id => (await import('./teamPlanRuntime.js')).isTeamPlanRuntimeActive(id),
  rehydrate: async plan => (await import('./teamPlanRuntime.js')).rehydrateTeamPlanRuntimesForSession(plan.sessionId),
  validate: async plan => (await import('./teamPlanRuntime.js')).validateTeamPlanRuntime(plan),
  launch: async plan => (await import('./teamPlanRuntime.js')).launchTeamPlanRuntime(plan),
  end: async (plan, options) => (await import('./teamPlanRuntime.js')).endTeamOfPlan(plan, options),
  reclaimUnstarted: async plan => (await import('./teamPlanRuntime.js')).reclaimUnstartedLaunch(plan),
  notifyLeader: async (plan, kind) => { await (await import('./teamPlanRuntime.js')).notifyTeamPlanLeader(plan, kind) },
  stop: async id => { await (await import('./teamPlanRuntime.js')).stopTeamPlanRuntime(id) },
}

/** Only trusted HTTP/UI actions call approve; model tools import the draft store only. */
export class TeamPlanService {
  private launches = new Map<string, Promise<void>>()
  /** Approvals whose plan may already read `launching` before its launch is registered. */
  private approving = new Set<string>()
  constructor(private runtime: TeamPlanRuntimeAdapter = defaultRuntime) {}
  hasActiveOperations(): boolean { return this.approving.size > 0 || this.launches.size > 0 }
  async getForSession(sessionId: string): Promise<TeamPlanRecord | null> {
    const plan = await findTeamPlanForSession(sessionId)
    // A server restart lost ownership of an unfinished launch. Never silently replay it.
    if (plan?.state === 'launching' && !this.launches.has(plan.planId) && !this.approving.has(plan.planId)) {
      // One that had started no member failed like any launch: the user can
      // approve it again. Otherwise work may have started.
      if (await this.runtime.reclaimUnstarted?.(plan)) {
        return mutateTeamPlan(plan.teamName, { ...plan, expectedRevision: plan.revision }, current => ({ ...current, state: 'launch_failed', launch: { ...current.launch, status: 'failed', error: 'Team startup stopped before any member started, because the app or its server stopped. Review the plan to start it again.' } }))
      }
      return mutateTeamPlan(plan.teamName, { ...plan, expectedRevision: plan.revision }, current => ({ ...current, state: 'interrupted', launch: { ...current.launch, status: 'failed', error: 'Launch ownership was lost. Work may have started and will not be replayed.' } }))
    }
    if (plan?.state === 'running' && this.runtime.isRunning && !await this.runtime.isRunning(plan.planId)) {
      // A server or app restart lost the in-memory owner, not the team: members
      // keep their transcripts and resume when messaged.
      if (this.runtime.rehydrate && await this.runtime.rehydrate(plan) && await this.runtime.isRunning(plan.planId)) return plan
      return mutateTeamPlan(plan.teamName, { ...plan, expectedRevision: plan.revision }, current => ({ ...current, state: 'interrupted', launch: { ...current.launch, status: 'failed', error: 'The worker runtime was interrupted. Started work will not be replayed.' } }))
    }
    return plan
  }
  async update(teamName: string, identity: TeamPlanIdentity, patch: { members?: Array<{ id: string; agentType?: string; runtime?: TeamPlanRecord['leaderRuntime'] }>; tasks?: Array<{ id: string; ownerId: string }> }): Promise<TeamPlanRecord> {
    const current = await readTeamPlan(teamName)
    if (!current) throw new TeamPlanError('Plan not found', 404)
    if ((await sessionService.getSessionLaunchInfo(current.sessionId))?.agentProfile === 'lean') throw new TeamPlanError('Agent teams are unavailable in lean sessions', 400)
    for (const member of patch.members ?? []) if (!current.members.some(item => item.id === member.id)) throw new TeamPlanError('Unknown member', 400)
    for (const task of patch.tasks ?? []) if (!current.tasks.some(item => item.id === task.id)) throw new TeamPlanError('Unknown task', 400)
    const members = current.members.map(member => {
      const edit = patch.members?.find(item => item.id === member.id)
      if (!edit) return member
      const agentType = edit.agentType ?? member.agentType
      const snapshot = current.agentCatalog?.[agentType]
      if (!snapshot) throw new TeamPlanError('Agent preset is unavailable', 400)
      const presetChanged = agentType !== member.agentType
      const inheritedModel = member.runtime.providerId === current.leaderRuntime.providerId
        ? current.leaderRuntime.modelId : member.runtime.modelId
      const presetModel = snapshot.model && snapshot.model !== 'inherit' ? snapshot.model : inheritedModel
      const suggestedRuntime = resolvePresetProviderRuntime(snapshot)
        ?? { providerId: member.runtime.providerId, modelId: presetModel, ...(snapshot.effortLevel ? { effortLevel: snapshot.effortLevel } : {}) }
      return { ...member, agentType, agentSnapshot: structuredClone(snapshot),
        ...(presetChanged ? { suggestedRuntime } : {}),
        ...(presetChanged && !edit.runtime && member.runtimeSource !== 'human' ? { runtime: suggestedRuntime } : {}),
        ...(edit.runtime ? { runtime: edit.runtime, runtimeSource: 'human' } : {}),
      }
    })
    const tasks = current.tasks.map(task => ({ ...task, ...patch.tasks?.find(item => item.id === task.id) }))
    return replaceTeamPlan(teamName, identity, { members, tasks }, { preserveReview: true })
  }
  private start(plan: TeamPlanRecord): void {
    let launched = false
    const operation = this.runtime.launch(plan).then(async result => {
      launched = true
      const current = await readTeamPlan(plan.teamName)
      if (!current || current.planId !== plan.planId || current.state !== 'launching') return
      await mutateTeamPlan(plan.teamName, { ...current, expectedRevision: current.revision }, item => ({ ...item, state: 'running', launch: { ...item.launch, status: 'running', memberIds: result.memberIds } }))
    }).catch(async error => {
      await this.runtime.stop(plan.planId).catch(() => {})
      const current = await readTeamPlan(plan.teamName)
      if (!current || current.planId !== plan.planId || current.state !== 'launching') return
      const started = launched || (error && typeof error === 'object' && error.executionStarted === true)
      await mutateTeamPlan(plan.teamName, { ...current, expectedRevision: current.revision }, item => ({
        ...item, state: started ? 'interrupted' : 'launch_failed',
        launch: { ...item.launch, status: 'failed', error: error instanceof Error ? error.message : String(error) },
      }))
    }).finally(() => { this.launches.delete(plan.planId) })
    this.launches.set(plan.planId, operation)
    void operation.catch(() => {})
  }
  async control(teamName: string, kind: 'pause' | 'resume', action: TeamRuntimeAction) {
    if ((kind === 'resume') !== !!action.members) throw new TeamPlanError('Select members only when continuing a team', 400)
    const runtime = await import('./teamPlanRuntime.js')
    return runtime.controlTeamRuntime(teamName, kind, action)
  }
  async approve(teamName: string, action: TeamPlanAction, options: { startLeader?: (sessionId: string) => Promise<void> } = {}): Promise<TeamPlanRecord> {
    const parsedAction = teamPlanActionSchema.safeParse(action)
    if (!parsedAction.success) throw new TeamPlanError('Invalid team plan action', 400)
    const normalizedAction = parsedAction.data
    const current = await readTeamPlan(teamName)
    if (!current) throw new TeamPlanError('Plan not found', 404)
    if ((await sessionService.getSessionLaunchInfo(current.sessionId))?.agentProfile === 'lean') throw new TeamPlanError('Agent teams are unavailable in lean sessions', 400)
    // Idempotent replay still goes through store identity/incarnation checks.
    let validated = current
    if (current.approvedSnapshot?.requestId !== normalizedAction.requestId) {
      if (current.planId !== normalizedAction.planId || current.sessionId !== normalizedAction.sessionId || current.incarnationId !== normalizedAction.incarnationId || current.revision !== normalizedAction.expectedRevision) throw new TeamPlanError('Plan changed; refresh before continuing')
      try { validated = await this.runtime.validate(current) }
      catch (error) { throw new TeamPlanError(error instanceof Error ? error.message : 'Team configuration is unavailable', 400) }
      // The launch needs a connected lead. After an app restart the lead's
      // process is gone until something starts it, and approving a reviewed
      // plan is that something: refusing left the plan unlaunchable.
      if (current.state === 'review_pending' && options.startLeader) {
        try { await options.startLeader(current.sessionId) }
        catch (error) { throw new TeamPlanError(`Team leader could not start: ${error instanceof Error ? error.message : String(error)}`) }
      }
    }
    // The approval commits `launching` before this call can register the
    // launch; a plan read in between must not take it for an orphaned launch.
    this.approving.add(current.planId)
    try {
      const result = await approveTeamPlan(teamName, normalizedAction, normalizedAction.requestId, validated)
      if (result.committed) this.start(result.plan)
      return result.plan
    } finally {
      this.approving.delete(current.planId)
    }
  }
  /**
   * `cancel` ends a team no member joined (a plan under review, or a launch that
   * failed before any member started) together with its plan; `end` ends an
   * interrupted team whose members did start. Either leaves nothing behind that
   * would still read as a team in progress.
   */
  async action(teamName: string, kind: 'return' | 'cancel' | 'retry' | 'end', action: TeamPlanAction): Promise<TeamPlanRecord> {
    const request = { requestId: action.requestId, operation: kind, feedback: action.feedback }
    if (kind === 'retry') {
      const result = await mutateTeamPlanWithReceipt(teamName, action, current => {
        if (current.state !== 'launch_failed') throw new TeamPlanError('Only failed launches can retry')
        return { ...current, state: 'review_pending', approvedSnapshot: undefined, launch: undefined }
      }, request)
      return result.plan
    }
    const result = await mutateTeamPlanWithReceipt(teamName, action, current => {
      if (kind === 'return' && current.state !== 'draft' && current.state !== 'review_pending') throw new TeamPlanError('Only a pending plan can return to planning')
      if (kind === 'cancel' && current.state === 'running') throw new TeamPlanError('Use the running team stop control')
      if (kind === 'end' && current.state !== 'interrupted') throw new TeamPlanError('Only an interrupted team can be ended')
      return { ...current, state: kind === 'return' ? 'draft' : 'cancelled', feedback: action.feedback }
    }, request)
    if (!result.committed) return result.plan
    const plan = result.plan
    let notice: TeamPlanLeaderNotice = kind === 'return' ? 'returned' : 'cancelled'
    if (kind === 'cancel') {
      await this.runtime.stop(plan.planId)
      if (await this.runtime.end?.(plan, { unlessStarted: true })) notice = 'removed'
    }
    if (kind === 'end') {
      await this.runtime.end?.(plan)
      notice = 'ended'
    }
    try {
      await this.runtime.notifyLeader?.(plan, notice)
    } catch (error) {
      // The control transition already committed. Preserve the delivery failure
      // on the durable draft instead of inviting a duplicate control action; a
      // removed team has no record left to keep it on.
      if (notice === 'removed' || notice === 'ended') return plan
      return mutateTeamPlan(teamName, { ...plan, expectedRevision: plan.revision }, current => ({ ...current, controlDeliveryError: error instanceof Error ? error.message : String(error) }))
    }
    return plan
  }
}
export const teamPlanService = new TeamPlanService()
