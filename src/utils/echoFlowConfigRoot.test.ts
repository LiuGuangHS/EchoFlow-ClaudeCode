import { describe, expect, spyOn, test } from 'bun:test'
import * as os from 'node:os'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PRODUCT_IDENTITY } from './productIdentity.generated'
import { buildEchoFlowOwnershipMarker, ensureEchoFlowConfigRoot, getDefaultEchoFlowConfigDir, getEchoFlowConfigDir, getEchoFlowInternalDir } from './echoFlowConfigRoot'

describe('central product storage identity', () => {
  test.each(['linux', 'darwin'] as const)('keeps a verified 0.7.7 %s root and its extra fields across relaunch', async platform => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'unix-previous-'))
    const home = spyOn(os, 'homedir').mockReturnValue(homeDir)
    const original = process.env.XDG_DATA_HOME
    const env = { XDG_DATA_HOME: path.join(homeDir, 'data') }
    process.env.XDG_DATA_HOME = env.XDG_DATA_HOME
    const directory = platform === 'darwin'
      ? path.join(homeDir, 'Library', 'Application Support', PRODUCT_IDENTITY.storageName)
      : path.join(env.XDG_DATA_HOME, PRODUCT_IDENTITY.configDir)
    const marker = path.join(directory, 'app.json')
    const previous = { owner: PRODUCT_IDENTITY.storageName, appId: 'com.echoflow.code.desktop', schemaVersion: 1, custom: { keep: 1 } }
    const root = () => getDefaultEchoFlowConfigDir({ homeDir, env, platform })
    try {
      mkdirSync(directory, { recursive: true })
      for (const value of [{ ...previous, owner: PRODUCT_IDENTITY.name }, { ...previous, schemaVersion: 2 }, { ...previous, appId: 'other' }]) {
        writeFileSync(marker, JSON.stringify(value))
        await expect(ensureEchoFlowConfigRoot(directory)).rejects.toThrow('foreign')
        expect(readFileSync(marker, 'utf8')).toBe(JSON.stringify(value))
      }
      writeFileSync(marker, JSON.stringify(previous))
      expect(root()).toBe(directory)
      expect(readFileSync(marker, 'utf8')).toBe(JSON.stringify(previous))
      await ensureEchoFlowConfigRoot(directory)
      expect(root()).toBe(directory)
      expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual({ ...buildEchoFlowOwnershipMarker(), custom: previous.custom })
      if (platform === 'darwin') {
        const chromium = path.join(path.dirname(directory), PRODUCT_IDENTITY.name)
        mkdirSync(chromium)
        expect(root()).toBe(directory)
        writeFileSync(path.join(chromium, 'Preferences'), '{}')
        expect(root()).toBe(chromium)
        rmSync(chromium, { recursive: true })
        const empty = path.join(homeDir, 'empty')
        mkdirSync(empty)
        symlinkSync(empty, chromium, process.platform === 'win32' ? 'junction' : 'dir')
        expect(root()).toBe(chromium)
      }
      writeFileSync(path.join(homeDir, 'app.json'), JSON.stringify(previous))
      await expect(ensureEchoFlowConfigRoot(homeDir)).rejects.toThrow('foreign')
    } finally {
      home.mockRestore()
      if (original === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = original
      rmSync(homeDir, { recursive: true, force: true })
    }
  })

  test('selects only the verified v0.7.7 Windows Local root without writing during discovery', async () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'windows-previous-root-'))
    const env = { LOCALAPPDATA: path.join(homeDir, 'Local') }
    const resolveRoot = () => getEchoFlowConfigDir({ platform: 'win32', env, homeDir })
    const current = path.join(env.LOCALAPPDATA, PRODUCT_IDENTITY.name)
    const previous = path.join(env.LOCALAPPDATA, PRODUCT_IDENTITY.storageName)
    const marker = path.join(previous, 'app.json')
    const historical = { owner: PRODUCT_IDENTITY.storageName, appId: 'com.echoflow.code.desktop', schemaVersion: 1 }
    const saved = process.env.LOCALAPPDATA
    process.env.LOCALAPPDATA = env.LOCALAPPDATA
    try {
      mkdirSync(previous, { recursive: true })
      expect(resolveRoot()).toBe(current)
      for (const record of [historical, buildEchoFlowOwnershipMarker()]) {
        const bytes = JSON.stringify(record)
        writeFileSync(marker, bytes)
        expect(resolveRoot()).toBe(previous)
        expect(readFileSync(marker, 'utf8')).toBe(bytes)
      }
      for (const record of [{ ...historical, schemaVersion: 2 }, { ...historical, owner: PRODUCT_IDENTITY.name }, { ...historical, appId: 'other' }]) {
        writeFileSync(marker, JSON.stringify(record))
        expect(resolveRoot()).toBe(current)
        await expect(ensureEchoFlowConfigRoot(previous)).rejects.toThrow('foreign')
      }
      writeFileSync(marker, JSON.stringify({ ...historical, unknown: { retain: true } }))
      await ensureEchoFlowConfigRoot(previous)
      expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual({ ...buildEchoFlowOwnershipMarker(), unknown: { retain: true } })
      linkSync(marker, path.join(homeDir, 'linked-marker'))
      expect(resolveRoot).toThrow(/Linked/)
      unlinkSync(marker)
      unlinkSync(path.join(homeDir, 'linked-marker'))
      rmSync(previous, { recursive: true })
      symlinkSync(homeDir, previous, process.platform === 'win32' ? 'junction' : 'dir')
      expect(resolveRoot).toThrow(/Linked/)
      unlinkSync(previous)
      mkdirSync(previous)
      writeFileSync(marker, JSON.stringify(historical))
      mkdirSync(current)
      writeFileSync(path.join(current, 'app.json'), JSON.stringify(historical))
      expect(resolveRoot()).toBe(current)
      await expect(ensureEchoFlowConfigRoot(current)).rejects.toThrow('foreign')
    } finally {
      if (saved === undefined) delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA = saved
      rmSync(homeDir, { recursive: true, force: true })
    }
  })

  test('derives default platform roots without changing external overrides', () => {
    const homeDir = path.resolve('fixture-home')
    const env = { LOCALAPPDATA: path.join(homeDir, 'Local'), XDG_DATA_HOME: path.join(homeDir, 'data') }
    expect(getDefaultEchoFlowConfigDir({ env, homeDir, platform: 'win32' })).toBe(path.join(env.LOCALAPPDATA, PRODUCT_IDENTITY.name))
    expect(getDefaultEchoFlowConfigDir({ env, homeDir, platform: 'darwin' })).toBe(path.join(homeDir, 'Library', 'Application Support', PRODUCT_IDENTITY.name))
    expect(getDefaultEchoFlowConfigDir({ env, homeDir, platform: 'linux' })).toBe(path.join(env.XDG_DATA_HOME, PRODUCT_IDENTITY.configDir))
    const explicitRoot = path.join(homeDir, 'explicit-root')
    expect(getEchoFlowConfigDir({ env: { CLAUDE_CONFIG_DIR: explicitRoot } })).toBe(explicitRoot)
    const decomposedRoot = path.join(homeDir, 'é-profile')
    expect(getEchoFlowConfigDir({ env: { CLAUDE_CONFIG_DIR: decomposedRoot } })).toBe(decomposedRoot)
    expect(() => getEchoFlowConfigDir({ env: { CLAUDE_CONFIG_DIR: 'relative-root' } })).toThrow('absolute directory')
    expect(getEchoFlowInternalDir('fixture-root')).toBe(path.join('fixture-root', PRODUCT_IDENTITY.configDir))
  })

  test('preserves the existing ownership marker schema and central identity', () => {
    expect(buildEchoFlowOwnershipMarker()).toEqual({
      owner: PRODUCT_IDENTITY.name,
      appId: PRODUCT_IDENTITY.appId,
      schemaVersion: 1,
    })
  })
})
