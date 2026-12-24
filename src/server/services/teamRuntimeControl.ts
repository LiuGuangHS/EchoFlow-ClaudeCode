import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import type { TeamFile } from '../../utils/swarm/teamHelpers.js'
import { TeamPlanError } from '../../utils/swarm/teamPlanStore.js'
import { getMailboxMessageIdentity, type TeammateMessage } from '../../utils/teammateMailbox.js'

const controlSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().positive(),
  state: z.enum(['pausing', 'paused', 'resuming', 'partial', 'running']),
  requestId: z.string(),
  fingerprint: z.string(),
}).passthrough()

const memberControlSchema = z.object({
  hold: z.enum(['paused', 'completed', 'waiting_approval', 'start_failed', 'unknown', 'resuming']).optional(),
  approvalIds: z.array(z.string()).optional(),
  startedAt: z.number().optional(),
  finishedAt: z.number().optional(),
  mailDelivery: z.object({
    id: z.string().min(1),
    state: z.enum(['sending', 'accepted']),
    keys: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1),
    brief: z.boolean(),
  }).passthrough().optional(),
}).passthrough()

export type MemberEntry = TeamFile['members'][number] & z.infer<typeof memberControlSchema>
export type RuntimeControl = z.infer<typeof controlSchema>

export function runtimeControl(team: TeamFile) {
  if (!('runtimeControl' in team)) return undefined
  const result = controlSchema.safeParse(team.runtimeControl)
  if (!result.success) throw new TeamPlanError('Unsupported team control state')
  return result.data
}

export function memberControl<T extends object>(entry: T): T & z.infer<typeof memberControlSchema> {
  const result = memberControlSchema.safeParse(entry)
  if (!result.success) throw new TeamPlanError('Unsupported member control state')
  return { ...entry, ...result.data }
}

/** Older envelopes use the entire message as their identity. Keep its digest out of the public view. */
export function receiptKey(message: TeammateMessage): string {
  return createHash('sha256').update(getMailboxMessageIdentity(message)).digest('hex')
}

export function heldState(entry: z.infer<typeof memberControlSchema>) {
  if (entry.approvalIds?.length) return 'waiting_approval'
  if (entry.mailDelivery?.state === 'sending') return 'unknown'
  return entry.hold
}
