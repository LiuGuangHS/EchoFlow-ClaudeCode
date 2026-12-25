/**
 * Registers EchoFlow AgentMates as an agent in magpie via magpie's official
 * agent-plugin mechanism (`*.agent.js` installed with `magpie plugin add`).
 *
 * Why a plugin rather than editing magpie's files:
 * - magpie only knows a row's name/icon from a built-in adapter or an agent
 *   plugin. An id such as `agentmates` sent with `Bearer magpie-agentmates` is
 *   otherwise an unknown client (raw id, generic cube icon, no Agents page row).
 * - Once the plugin is installed (not necessarily connected in Agents), magpie's
 *   `agent.Looks()` and `usage.PluginAgents` resolve `agentmates` to our full
 *   brand name and logo on the Routing stage, Usage page and Sessions pages.
 * - `agentKey("agentmates")` is `magpie-agentmates` by default, which is the
 *   exact token EchoFlow AgentMates already sends (`MAGPIE_CLIENT_KEY`).
 *
 * The plugin writes fixed keys under `env.*` of our own internal settings.json
 * (never fixed array indices), and magpie stashes and restores their prior
 * values on Disconnect.
 */

import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { getEchoFlowInternalDir } from '../../utils/echoFlowConfigRoot.js'
import { PRODUCT_NAME, PRODUCT_IDENTITY } from '../../utils/productIdentity.generated.js'
import { MAGPIE_AGENT_LOGO_PNG_BASE64 } from './magpieAgentIcon.js'

const execFileAsync = promisify(execFile)

export const MAGPIE_AGENT_PLUGIN_ID = 'agentmates'
const PLUGIN_FILENAME = 'echoflow-agentmates.agent.js'
const SUCCESS_TTL_MS = 60 * 60 * 1000
const FAILURE_RETRY_MS = 5 * 60 * 1000
const INSTALL_TIMEOUT_MS = 20_000

let lastInstallAt = 0
let lastInstallOk = false
let inFlight: Promise<boolean> | null = null

export type MagpieAgentPluginDeps = {
  exists?: (file: string) => boolean
  execFile?: (command: string, args: string[], timeoutMs: number) => Promise<unknown>
  now?: () => number
  env?: Readonly<Record<string, string | undefined>>
  platform?: NodeJS.Platform
  homeDir?: string
  pluginDir?: string
  configPath?: string
}

export function buildMagpieAgentPluginSource(configPath: string): string {
  const iconUri = `data:image/png;base64,${MAGPIE_AGENT_LOGO_PNG_BASE64}`
  return [
    'export const agent = {',
    `  id: ${JSON.stringify(MAGPIE_AGENT_PLUGIN_ID)},`,
    `  name: ${JSON.stringify(PRODUCT_NAME)},`,
    `  bin: ${JSON.stringify(PRODUCT_IDENTITY.cliCommand)},`,
    `  config: ${JSON.stringify(configPath)},`,
    '  format: "json",',
    '  model: "env.ANTHROPIC_MODEL",',
    `  icon: ${JSON.stringify(iconUri)},`,
    '  ua: ["echoflow", "echoflow-agentmates"],',
    '  notice: "Start a new EchoFlow AgentMates session for model changes to apply.",',
    `  website: ${JSON.stringify(PRODUCT_IDENTITY.docsUrl)},`,
    '};',
    '',
    'export function connect({ gateway }) {',
    '  return {',
    '    "env.ANTHROPIC_BASE_URL": gateway.url,',
    '    "env.ANTHROPIC_AUTH_TOKEN": gateway.key,',
    '  };',
    '}',
    '',
  ].join('\n')
}

export function findMagpieCli(options: {
  env?: Readonly<Record<string, string | undefined>>
  platform?: NodeJS.Platform
  homeDir?: string
  exists?: (file: string) => boolean
} = {}): string | null {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const home = options.homeDir ?? homedir()
  const exists = options.exists ?? existsSync
  const p = platform === 'win32' ? path.win32 : path.posix
  const candidates: string[] = []

  if (env.MAGPIE_CLI) candidates.push(env.MAGPIE_CLI)
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local')
    candidates.push(
      p.join(localAppData, 'Programs', 'magpie', 'magpie.com'),
      p.join(localAppData, 'Programs', 'magpie', 'magpie.exe'),
    )
  } else {
    candidates.push(
      p.join(home, '.local', 'bin', 'magpie'),
      '/usr/local/bin/magpie',
      '/opt/homebrew/bin/magpie',
    )
  }
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate
  }
  return 'magpie'
}

async function defaultExecFile(command: string, args: string[], timeoutMs: number): Promise<unknown> {
  return execFileAsync(command, args, { timeout: timeoutMs, windowsHide: true })
}

export async function ensureMagpieAgentPlugin(deps: MagpieAgentPluginDeps = {}): Promise<boolean> {
  const now = deps.now ?? Date.now
  const t = now()
  if (inFlight) return inFlight
  if (lastInstallAt > 0) {
    const ttl = lastInstallOk ? SUCCESS_TTL_MS : FAILURE_RETRY_MS
    if (t - lastInstallAt < ttl) return lastInstallOk
  }

  inFlight = (async () => {
    try {
      const dir = deps.pluginDir ?? path.join(getEchoFlowInternalDir(), 'integrations', 'magpie')
      const file = path.join(dir, PLUGIN_FILENAME)
      const configPath = deps.configPath ?? path.join(getEchoFlowInternalDir(), 'settings.json')
      const source = buildMagpieAgentPluginSource(configPath)
      mkdirSync(dir, { recursive: true })
      if (!existsSync(file) || readFileSync(file, 'utf8') !== source) {
        writeFileSync(file, source, { mode: 0o600 })
      }

      const cli = findMagpieCli(deps)
      if (!cli) return false
      const run = deps.execFile ?? defaultExecFile
      await run(cli, ['plugin', 'add', file], INSTALL_TIMEOUT_MS)
      lastInstallAt = now()
      lastInstallOk = true
      return true
    } catch {
      lastInstallAt = now()
      lastInstallOk = false
      return false
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

/** Test-only reset of the process-local throttle. */
export function resetMagpieAgentPluginCache(): void {
  lastInstallAt = 0
  lastInstallOk = false
  inFlight = null
}
