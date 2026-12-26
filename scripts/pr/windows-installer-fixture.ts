import { rmSync } from 'node:fs'

export function removeWindowsInstallerFixture(root: string, remove = rmSync, retries = 60): void {
  for (let attempt = 0; ; attempt++) {
    try {
      remove(root, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt >= retries || !['EPERM', 'EBUSY', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      Bun.sleepSync(250)
    }
  }
}
