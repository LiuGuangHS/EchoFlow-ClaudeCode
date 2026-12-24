import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLaunchAtLogin, LOGIN_SWITCH, withoutLoginSwitch } from './launchAtLogin'

const fixtures: string[] = []
afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture(platform: NodeJS.Platform, packaged = true) {
  const dir = mkdtempSync(path.join(tmpdir(), 'desktop-login-'))
  fixtures.push(dir)
  const state = {
    enabled: false, approved: true, args: [] as string[], login: false, legacyHidden: false,
  }
  const app = {
    isPackaged: packaged,
    getPath: () => dir,
    getLoginItemSettings: vi.fn((query?: Electron.LoginItemSettingsOptions) => ({
      openAtLogin: state.enabled && state.args.join(' ') === (query?.args ?? []).join(' '),
      executableWillLaunchAtLogin: state.enabled && state.approved,
      wasOpenedAtLogin: state.login, openAsHidden: state.legacyHidden, wasOpenedAsHidden: state.legacyHidden && state.login,
    } as Electron.LoginItemSettings)),
    setLoginItemSettings: vi.fn((next: Electron.Settings) => {
      state.enabled = !!next.openAtLogin
      state.args = next.args ?? []
      state.approved = next.enabled ?? true
    }),
  }
  return { service: createLaunchAtLogin(app, platform), app, dir, state }
}

describe('packaged login launch', () => {
  it('distinguishes Windows sign-in from manual starts and restores even after task-manager disable', () => {
    const { service, app, state } = fixture('win32')
    const next = { enabled: true, hidden: true }
    expect(service.set(next)).toEqual(next)
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({
      openAtLogin: true, enabled: true, path: process.execPath, args: [LOGIN_SWITCH],
    })
    expect(service.shouldHide([], true)).toBe(false)
    expect(service.shouldHide([LOGIN_SWITCH], false)).toBe(false)
    expect(service.shouldHide([LOGIN_SWITCH], true)).toBe(true)
    expect(withoutLoginSwitch(['--other', LOGIN_SWITCH, 'abc'])).toEqual(['--other', 'abc'])
    state.approved = false
    expect(service.get()).toEqual({ enabled: false, hidden: true })
    expect(service.shouldHide([LOGIN_SWITCH], true)).toBe(false)
    expect(service.set(next)).toEqual(next)
    expect(service.set({ enabled: false, hidden: true })).toEqual({ enabled: false, hidden: true })
    expect(service.shouldHide([LOGIN_SWITCH], true)).toBe(false)
  })

  it('migrates a normal Windows login item when hiding is enabled', () => {
    const { state, service } = fixture('win32')
    state.enabled = true
    expect(service.get()).toEqual({ enabled: true, hidden: false })
    service.set({ enabled: true, hidden: true })
    expect(state.args).toEqual([LOGIN_SWITCH])
  })

  it('uses macOS login provenance and retains the hidden preference independently of openAsHidden', () => {
    const { app, state, service } = fixture('darwin')
    service.set({ enabled: true, hidden: true })
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true })
    const nextBoot = createLaunchAtLogin(app, 'darwin')
    expect(nextBoot.shouldHide([LOGIN_SWITCH], false)).toBe(false)
    state.login = true
    expect(nextBoot.shouldHide([], false)).toBe(true)
    expect(nextBoot.set({ enabled: true, hidden: false })).toEqual({ enabled: true, hidden: false })
    expect(nextBoot.shouldHide([], false)).toBe(false)
    expect(app.setLoginItemSettings).toHaveBeenCalledOnce()
  })

  it('opens visibly if the preference is unreadable and protects unknown data', () => {
    const { service, dir, state, app } = fixture('darwin')
    state.enabled = true
    state.login = true
    writeFileSync(path.join(dir, 'login-window'), 'future')
    expect(service.shouldHide([], true)).toBe(false)
    expect(() => service.set({ enabled: false, hidden: true })).toThrow()
    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
  })

  it('rolls the hidden setting back if the OS refuses registration', () => {
    const { service, app } = fixture('darwin')
    app.setLoginItemSettings.mockImplementationOnce(() => {})
    expect(() => service.set({ enabled: true, hidden: true })).toThrow()
    expect(service.get()).toEqual({ enabled: false, hidden: false })
  })

  it.each([['linux', true], ['darwin', false], ['win32', false]] as const)('does not register unsupported platforms or development binaries (%s/%s)', (platform, packaged) => {
    const { service, app } = fixture(platform, packaged)
    expect(service.supported).toBe(false)
    expect(service.shouldHide([LOGIN_SWITCH], true)).toBe(false)
    expect(() => service.set({ enabled: true, hidden: true })).toThrow()
    expect(app.getLoginItemSettings).not.toHaveBeenCalled()
    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
  })
})
