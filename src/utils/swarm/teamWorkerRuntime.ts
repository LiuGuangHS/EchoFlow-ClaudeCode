import type { EffortValue } from '../effort.js'
import { readLegacyProductEnv } from '../../shared/brandCompatibility.js'

/** An omitted approved worker effort means model default, not the leader's setting. */
export function initialRuntimeEffort(
  readPersisted: () => EffortValue | undefined,
  worker = readLegacyProductEnv('TEAM_WORKER') === '1',
): EffortValue | undefined {
  return worker ? undefined : readPersisted()
}
