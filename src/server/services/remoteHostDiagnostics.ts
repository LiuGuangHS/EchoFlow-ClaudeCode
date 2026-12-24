import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getEchoFlowInternalDir } from '../../utils/echoFlowConfigRoot.js'
import { findSystemBrowser } from './systemBrowser.js'
import type { RemoteHostHello } from './remoteHostProtocol.js'

/** A tunnel URL or a listening port can change independently of the installation. */
export function remoteHostIdentity(directory = getEchoFlowInternalDir()): string {
  const file = join(directory, 'remote-host-id')
  const read = () => {
    const id = readFileSync(file, 'utf8').trim()
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) throw new Error('Invalid host identity')
    return id
  }
  try { return read() } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const id = randomUUID()
  const temporary = file + '.' + id
  writeFileSync(temporary, id, { flag: 'wx', mode: 0o600 })
  try {
    // Publish once. Two listeners starting together must observe the same identity.
    linkSync(temporary, file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  } finally {
    unlinkSync(temporary)
  }
  return read()
}

function chineseFonts() {
  return new Promise<'available' | 'missing' | 'unknown'>(resolve => {
    execFile('fc-list', [':lang=zh', 'family'], { timeout: 2000, maxBuffer: 512 * 1024, windowsHide: true },
      (error, stdout) => resolve(error ? 'unknown' : stdout.trim() ? 'available' : 'missing'))
  })
}

type Diagnostics = RemoteHostHello['diagnostics']
export async function remoteHostDiagnostics(options: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  browser?: () => string | undefined
  fonts?: () => Promise<Diagnostics['chineseFonts']>
} = {}): Promise<Diagnostics> {
  const env = options.env ?? process.env
  const linux = (options.platform ?? process.platform) === 'linux'
  return {
    headless: linux && !env.DISPLAY && !env.WAYLAND_DISPLAY,
    systemBrowser: !!(options.browser ?? findSystemBrowser)(),
    chineseFonts: linux ? await (options.fonts ?? chineseFonts)() : 'unknown',
  }
}
