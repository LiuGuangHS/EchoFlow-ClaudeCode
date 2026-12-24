/**
 * Lazy accessor for proper-lockfile.
 *
 * proper-lockfile depends on graceful-fs, which monkey-patches every fs
 * method on first require (~8ms). Static imports of proper-lockfile pull this
 * cost into the startup path even when no locking happens (e.g. `--help`).
 *
 * Import this module instead of `proper-lockfile` directly. The underlying
 * package is only loaded the first time a lock function is actually called.
 */

import type { CheckOptions, LockOptions, UnlockOptions } from 'proper-lockfile'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

type Lockfile = typeof import('proper-lockfile')

let _lockfile: Lockfile | undefined

function getLockfile(): Lockfile {
  if (!_lockfile) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    _lockfile = require('proper-lockfile') as Lockfile
  }
  return _lockfile
}

export function lock(
  file: string,
  options?: LockOptions,
): Promise<() => Promise<void>> {
  return getLockfile().lock(file, options)
}

export function lockSync(file: string, options?: LockOptions): () => void {
  return getLockfile().lockSync(file, options)
}

export function unlock(file: string, options?: UnlockOptions): Promise<void> {
  return getLockfile().unlock(file, options)
}

export function check(file: string, options?: CheckOptions): Promise<boolean> {
  return getLockfile().check(file, options)
}

export type LockLease = {
  readonly active: boolean
  assertHeld(): void
}

const currentLease = new AsyncLocalStorage<LockLease>()

/** Check every enclosing writer, including the lifecycle above a list or inbox. */
export function assertHeld(): void {
  currentLease.getStore()?.assertHeld()
}

/** Keep renewal errors on the owning operation instead of throwing from a timer. */
export async function withLease<T>(
  acquire: (onCompromised: (error: Error) => void) => Promise<() => Promise<void>>,
  run: (lease: LockLease) => Promise<T>,
): Promise<T> {
  const inherited = currentLease.getStore()
  // Detached callbacks that start after release must acquire their own lock.
  const parent = inherited?.active ? inherited : undefined
  parent?.assertHeld()
  let failure: Error | undefined
  const release = await acquire(error => { failure ??= error })
  const lease = {
    active: true,
    assertHeld() {
      parent?.assertHeld()
      if (failure) throw failure
      if (!lease.active) throw Object.assign(new Error('Lock lease released'), { code: 'ERELEASED' })
    },
  }
  try {
    lease.assertHeld()
    const result = await currentLease.run(lease, run, lease)
    lease.assertHeld()
    return result
  } finally {
    lease.active = false
    // proper-lockfile invalidates its release closure on compromise. Preserve
    // the renewal diagnostic instead of replacing it with ERELEASED.
    try {
      await release()
    } catch (error) {
      throw failure ?? error
    }
    if (failure) throw failure
  }
}

/** Stage privately, then fence every publication attempt, including Windows retries. */
export async function replaceLockedFile(path: string, content: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  assertHeld()
  try {
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await rm(temporary, { force: true })
    throw error
  }
  try {
    for (let attempt = 0; ; attempt++) {
      assertHeld()
      try {
        await rename(temporary, path)
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (process.platform !== 'win32' || attempt >= 5 ||
          !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error
        await delay(10 * (attempt + 1))
      }
    }
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
  assertHeld()
}
