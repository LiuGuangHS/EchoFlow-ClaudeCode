import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { App } from 'electron'
import type { DesktopLaunchAtLogin } from '../../src/lib/desktopHost/types'

type LoginApp = Pick<App, 'getLoginItemSettings' | 'setLoginItemSettings' | 'isPackaged' | 'getPath'>
export const LOGIN_SWITCH = '--echoflow-login'

export function withoutLoginSwitch(args: string[]) {
  return args.filter(arg => arg !== LOGIN_SWITCH)
}

// macOS 13+ ignores openAsHidden. Keep the window preference separate from
// registration, which the user can also change outside the app.
function readPreference(file: string): boolean | undefined {
  let value: string
  try {
    value = readFileSync(file, 'utf8').trim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  if (value === 'hidden') return true
  if (value === 'visible') return false
  throw new Error('Unsupported login window preference')
}

function writePreference(file: string, hidden: boolean | undefined) {
  if (hidden === undefined) {
    rmSync(file, { force: true })
    return
  }
  mkdirSync(path.dirname(file), { recursive: true })
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temporary, hidden ? 'hidden\n' : 'visible\n', { mode: 0o600, flag: 'wx' })
    renameSync(temporary, file)
  } finally {
    rmSync(temporary, { force: true })
  }
}

export function createLaunchAtLogin(app: LoginApp, platform = process.platform) {
  const windows = platform === 'win32'
  const supported = app.isPackaged && (windows || platform === 'darwin')
  const registration = { path: process.execPath, args: [LOGIN_SWITCH] }
  function inspect() {
    if (!supported) throw new Error('Login items unavailable')
    const file = path.join(app.getPath('userData'), 'login-window')
    const preference = readPreference(file)
    const item = app.getLoginItemSettings(windows ? registration : undefined)
    const legacy = windows && !item.openAtLogin && app.getLoginItemSettings({ path: process.execPath, args: [] }).openAtLogin
    const enabled = windows
      ? (item.openAtLogin || legacy) && item.executableWillLaunchAtLogin !== false
      : item.openAtLogin && item.status !== 'requires-approval'
    const hidden = preference ?? (!windows && !!item.openAsHidden)
    return { file, preference, item, legacy, enabled, hidden }
  }

  function get(): DesktopLaunchAtLogin {
    const { enabled, hidden } = inspect()
    return { enabled, hidden }
  }

  function set(next: DesktopLaunchAtLogin): DesktopLaunchAtLogin {
    const previous = inspect()
    const updatePreference = next.hidden !== previous.hidden
    if (updatePreference) writePreference(previous.file, next.hidden)
    try {
      if (next.enabled !== previous.enabled || previous.legacy) {
        app.setLoginItemSettings(windows
          ? { ...registration, enabled: next.enabled, openAtLogin: next.enabled }
          : { openAtLogin: next.enabled })
      }
      const actual = get()
      if (actual.enabled !== next.enabled || actual.hidden !== next.hidden) {
        throw new Error('Login item change was not accepted')
      }
      return actual
    } catch (error) {
      if (updatePreference) writePreference(previous.file, previous.preference)
      throw error
    }
  }

  function shouldHide(argv: string[], hasTray: boolean): boolean {
    if (!supported || (windows && (!hasTray || !argv.includes(LOGIN_SWITCH)))) return false
    try {
      const { enabled, hidden, item, preference } = inspect()
      if (windows) return enabled && hidden && item.openAtLogin
      return enabled && ((item.wasOpenedAtLogin && hidden) || (preference === undefined && item.wasOpenedAsHidden))
    } catch {
      return false
    }
  }
  return { get, set, shouldHide, supported }
}
