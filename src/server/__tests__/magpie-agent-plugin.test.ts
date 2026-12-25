import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  buildMagpieAgentPluginSource,
  ensureMagpieAgentPlugin,
  findMagpieCli,
  resetMagpieAgentPluginCache,
} from '../services/magpieAgentPlugin.js'

const tempDirs: string[] = []

afterEach(() => {
  resetMagpieAgentPluginCache()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempConfig(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'magpie-agent-plugin-'))
  tempDirs.push(dir)
  return dir
}

describe('Magpie agent plugin', () => {
  test('declares the full brand name, logo and the fixed env.* settings keys', () => {
    const source = buildMagpieAgentPluginSource('/home/test/.local/share/echoflow-code/settings.json')
    expect(source).toContain('id: "agentmates"')
    expect(source).toContain('name: "EchoFlow AgentMates"')
    expect(source).not.toContain('name: "AgentMates"')
    expect(source).toContain('model: "env.ANTHROPIC_MODEL"')
    expect(source).toContain('"env.ANTHROPIC_BASE_URL": gateway.url')
    expect(source).toContain('"env.ANTHROPIC_AUTH_TOKEN": gateway.key')
    expect(source).toContain('icon: "data:image/png;base64,')
    expect(source).toContain('config: "/home/test/.local/share/echoflow-code/settings.json"')
  })

  test('finds the Windows console CLI and standard POSIX paths', () => {
    const expected = path.win32.join('C:\\Users\\test\\AppData\\Local', 'Programs', 'magpie', 'magpie.com')
    const winFiles = new Set([expected])
    expect(findMagpieCli({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' },
      homeDir: 'C:\\Users\\test',
      exists: (f) => winFiles.has(f),
    })).toBe(expected)

    expect(findMagpieCli({
      platform: 'darwin',
      env: {},
      homeDir: '/Users/test',
      exists: (f) => f === '/Users/test/.local/bin/magpie',
    })).toBe('/Users/test/.local/bin/magpie')
  })

  test('writes the plugin file and registers it once via magpie plugin add', async () => {
    const config = tempConfig()
    const pluginDir = path.join(config, 'integrations', 'magpie')
    const configPath = path.join(config, 'settings.json')
    const calls: Array<{ command: string; args: string[] }> = []
    const deps = {
      pluginDir,
      configPath,
      execFile: async (command: string, args: string[]) => {
        calls.push({ command, args })
        return {}
      },
      now: () => 1_000,
    }

    expect(await ensureMagpieAgentPlugin(deps)).toBe(true)
    const pluginFile = path.join(pluginDir, 'echoflow-agentmates.agent.js')
    expect(existsSync(pluginFile)).toBe(true)
    expect(readFileSync(pluginFile, 'utf8')).toContain('name: "EchoFlow AgentMates"')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.args).toEqual(['plugin', 'add', pluginFile])

    expect(await ensureMagpieAgentPlugin(deps)).toBe(true)
    expect(calls).toHaveLength(1)
  })

  test('never throws or blocks when the magpie CLI is unavailable', async () => {
    tempConfig()
    const ok = await ensureMagpieAgentPlugin({
      execFile: async () => { throw new Error('ENOENT') },
      now: () => 1_000,
    })
    expect(ok).toBe(false)
  })
})
