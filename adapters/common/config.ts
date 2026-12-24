/**
 * Adapter 配置加载
 *
 * 优先级：环境变量 > <selected root>/adapters.json > 默认值
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { getEchoFlowConfigDir } from '../../src/utils/echoFlowConfigRoot.js'
import { relocateManagedStoragePath, resolveManagedStoragePath } from '../../src/utils/managedStoragePath.js'

export type PairedUser = {
  userId: string | number
  displayName: string
  pairedAt: number
}

export type PairingState = {
  code: string | null
  expiresAt: number | null
  createdAt: number | null
}

export type TelegramConfig = {
  botToken: string
  allowedUsers: number[]
  pairedUsers: PairedUser[]
  defaultWorkDir: string
  allowedProjectRoots: string[]
}

export type FeishuConfig = {
  appId: string
  appSecret: string
  encryptKey: string
  verificationToken: string
  /** `lark` for international tenants, whose APIs live on open.larksuite.com. */
  domain: 'feishu' | 'lark'
  allowedUsers: string[]
  pairedUsers: PairedUser[]
  defaultWorkDir: string
  streamingCard: boolean
  allowedProjectRoots: string[]
}

export type WechatConfig = {
  accountId: string
  botToken: string
  baseUrl: string
  userId: string
  allowedUsers: string[]
  pairedUsers: PairedUser[]
  defaultWorkDir: string
  allowedProjectRoots: string[]
}

export type DingtalkConfig = {
  clientId: string
  clientSecret: string
  allowedUsers: string[]
  pairedUsers: PairedUser[]
  defaultWorkDir: string
  endpoint: string
  permissionCardTemplateId: string
  allowedProjectRoots: string[]
}

export type WhatsAppConfig = {
  accountJid: string
  authDir: string
  allowedUsers: string[]
  pairedUsers: PairedUser[]
  defaultWorkDir: string
  allowedProjectRoots: string[]
}

/** Enterprise WeChat (企业微信) AI bot — QR-provisioned botId/secret over the
 *  官方 WebSocket 长连接 (`@wecom/aibot-node-sdk`). */
export type WecomConfig = {
  botId: string
  secret: string
  allowedUsers: string[]
  pairedUsers: PairedUser[]
  defaultWorkDir: string
  allowedProjectRoots: string[]
}

/** QQ Open Platform bot — QR-provisioned appId/appSecret over the WS gateway. */
export type QQConfig = {
  appId: string
  appSecret: string
  allowedUsers: string[]
  pairedUsers: PairedUser[]
  defaultWorkDir: string
  allowedProjectRoots: string[]
}

/** Slack app in Socket Mode — `xoxb-` bot token plus `xapp-` app-level token. */
export type SlackConfig = {
  botToken: string
  appToken: string
  allowedUsers: string[]
  pairedUsers: PairedUser[]
  defaultWorkDir: string
  allowedProjectRoots: string[]
}

export type AdapterConfig = {
  serverUrl: string
  defaultProjectDir: string
  pairing: PairingState
  allowedProjectRoots: string[]
  telegram: TelegramConfig
  feishu: FeishuConfig
  wechat: WechatConfig
  dingtalk: DingtalkConfig
  whatsapp: WhatsAppConfig
  wecom: WecomConfig
  qq: QQConfig
  slack: SlackConfig
}

export type AdapterPlatformConfig =
  | TelegramConfig
  | FeishuConfig
  | WechatConfig
  | DingtalkConfig
  | WhatsAppConfig
  | WecomConfig
  | QQConfig
  | SlackConfig

const platformSettings = {
  telegram: ['botToken'],
  feishu: ['appId', 'appSecret', 'encryptKey', 'verificationToken', 'domain'],
  wechat: ['accountId', 'botToken', 'baseUrl', 'userId'],
  dingtalk: ['clientId', 'clientSecret', 'endpoint', 'permissionCardTemplateId'],
  whatsapp: ['accountJid', 'authDir'],
  wecom: ['botId', 'secret'],
  qq: ['appId', 'appSecret'],
  slack: ['botToken', 'appToken'],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Check persisted fields before moving the original bytes. Readers still tolerate missing files. */
export function validateStoredAdapterConfig(value: unknown): { whatsappAuthDir?: string; whatsappAccountJid?: string } {
  const invalid = () => new Error('Invalid IM adapter configuration')
  const string = (value: unknown) => typeof value === 'string' && !value.includes('\0')
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
  const user = (value: unknown) => string(value) || number(value)
  const array = (value: unknown, test: (item: unknown) => boolean) => value === undefined || (Array.isArray(value) && value.every(test))
  const strings = (record: Record<string, unknown>, keys: string[]) => keys.every(key => record[key] === undefined || string(record[key]))
  if (!isRecord(value) || !strings(value, ['serverUrl', 'defaultProjectDir']) || !array(value.allowedProjectRoots, string)) throw invalid()
  const pairing = value.pairing
  if (pairing != null && (!isRecord(pairing) || (pairing.code != null && !string(pairing.code)) ||
    ['expiresAt', 'createdAt'].some(key => pairing[key] != null && !number(pairing[key])))) throw invalid()
  for (const [name, fields] of Object.entries(platformSettings)) {
    const settings = value[name]
    if (settings === undefined) continue
    if (!isRecord(settings) || !strings(settings, [...fields, 'defaultWorkDir']) ||
      !array(settings.allowedProjectRoots, string) || !array(settings.allowedUsers, user) ||
      !array(settings.pairedUsers, item => isRecord(item) && user(item.userId) && string(item.displayName) && number(item.pairedAt))) throw invalid()
    if (name === 'feishu' && ((settings.streamingCard !== undefined && typeof settings.streamingCard !== 'boolean') ||
      (settings.domain !== undefined && !['feishu', 'lark'].includes(settings.domain as string)))) throw invalid()
  }
  const whatsapp = value.whatsapp as { authDir?: string; accountJid?: string } | undefined
  return { whatsappAuthDir: whatsapp?.authDir, whatsappAccountJid: whatsapp?.accountJid }
}

type ConfigSource = {
  configDir?: string
  env?: Readonly<Record<string, string | undefined>>
}

function loadFile(root: string, strict: boolean): Record<string, any> {
  const file = path.join(root, 'adapters.json')
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (!isRecord(value)) throw Error('Invalid adapter configuration')
    if (strict) validateStoredAdapterConfig(value)
    return value
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (strict) throw Error('Failed to read IM adapter configuration')
      console.warn('[Config] Failed to parse adapters.json, using defaults')
    }
    return {}
  }
}

function credential(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.startsWith('****') ? '' : text
}

// An identity selected by the launcher must not inherit another account's secret.
function accountSecret(identity: unknown, storedIdentity: unknown, secret: unknown, storedSecret: unknown): string {
  if (identity && credential(identity) !== credential(storedIdentity)) return credential(secret)
  return credential(secret || storedSecret)
}

export const adapterCredentialFields = {
  telegram: ['botToken'],
  feishu: ['appId', 'appSecret'],
  wechat: ['accountId', 'botToken'],
  dingtalk: ['clientId', 'clientSecret'],
  wecom: ['botId', 'secret'],
  qq: ['appId', 'appSecret'],
  slack: ['botToken', 'appToken'],
} as const

export type AdapterPlatform = keyof typeof platformSettings

/** Read-only discovery for a launcher inspecting a specific storage binding. */
export function getConfiguredAdapterPlatforms(options: ConfigSource = {}): AdapterPlatform[] {
  const root = getEchoFlowConfigDir({ env: options.configDir ? { CLAUDE_CONFIG_DIR: options.configDir } : options.env })
  const env = options.env ?? process.env
  const file = loadFile(root, true)
  const config = resolveConfig(file, env, root)
  return (Object.keys(platformSettings) as AdapterPlatform[]).filter(platform => {
    if (platform !== 'whatsapp') {
      const values = config[platform] as unknown as Record<string, string>
      return adapterCredentialFields[platform].every(key => Boolean(values[key]))
    }
    const selected = env.WHATSAPP_AUTH_DIR?.trim() || file.whatsapp?.authDir || ''
    const directory = relocateManagedStoragePath(resolveWhatsAppAuthPath(selected, root), 'whatsapp.authDir', root)
    if (!isPathWithinRoots(directory, [root])) return false
    try {
      const credentials = path.join(directory, 'creds.json')
      return isPathWithinRoots(fs.realpathSync(directory), [fs.realpathSync(root)]) &&
        fs.lstatSync(credentials).isFile()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  })
}

export function loadConfig(): AdapterConfig {
  const root = getEchoFlowConfigDir()
  return resolveConfig(loadFile(root, false), process.env, root)
}

function resolveConfig(file: Record<string, any>, env: Readonly<Record<string, string | undefined>>, root: string): AdapterConfig {
  const tg = file.telegram ?? {}
  const fs_ = file.feishu ?? {}
  const wc = file.wechat ?? {}
  const dt = file.dingtalk ?? {}
  const wa = file.whatsapp ?? {}
  const wecom = file.wecom ?? {}
  const qq = file.qq ?? {}
  const slack = file.slack ?? {}
  const pairing = file.pairing ?? {}
  const fallbackWorkDir = resolveUserDefaultWorkDir()
  const whatsappAuthDir = env.WHATSAPP_AUTH_DIR?.trim() || wa.authDir || defaultWhatsAppAuthDir(root)

  return {
    serverUrl: env.ADAPTER_SERVER_URL || file.serverUrl || 'ws://127.0.0.1:3456',
    defaultProjectDir: file.defaultProjectDir || '',
    pairing: {
      code: pairing.code ?? null,
      expiresAt: pairing.expiresAt ?? null,
      createdAt: pairing.createdAt ?? null,
    },
    // File scope only. ADAPTER_ALLOWED_PROJECT_ROOTS is applied by
    // resolveAllowedProjectRoots so this field keeps one meaning.
    allowedProjectRoots: readProjectRoots(file.allowedProjectRoots),
    telegram: {
      botToken: credential(env.TELEGRAM_BOT_TOKEN || tg.botToken),
      allowedUsers: tg.allowedUsers ?? [],
      pairedUsers: tg.pairedUsers ?? [],
      defaultWorkDir: tg.defaultWorkDir || fallbackWorkDir,
      allowedProjectRoots: readProjectRoots(tg.allowedProjectRoots),
    },
    feishu: {
      appId: credential(env.FEISHU_APP_ID || fs_.appId),
      appSecret: accountSecret(env.FEISHU_APP_ID, fs_.appId, env.FEISHU_APP_SECRET, fs_.appSecret),
      encryptKey: env.FEISHU_ENCRYPT_KEY || fs_.encryptKey || '',
      verificationToken: env.FEISHU_VERIFICATION_TOKEN || fs_.verificationToken || '',
      domain: (env.FEISHU_DOMAIN || fs_.domain) === 'lark' ? 'lark' : 'feishu',
      allowedUsers: fs_.allowedUsers ?? [],
      pairedUsers: fs_.pairedUsers ?? [],
      defaultWorkDir: fs_.defaultWorkDir || fallbackWorkDir,
      streamingCard: fs_.streamingCard ?? false,
      allowedProjectRoots: readProjectRoots(fs_.allowedProjectRoots),
    },
    wechat: {
      accountId: credential(env.WECHAT_ACCOUNT_ID || wc.accountId),
      botToken: accountSecret(env.WECHAT_ACCOUNT_ID, wc.accountId, env.WECHAT_BOT_TOKEN, wc.botToken),
      baseUrl: env.WECHAT_BASE_URL || wc.baseUrl || 'https://ilinkai.weixin.qq.com',
      userId: env.WECHAT_USER_ID || wc.userId || '',
      allowedUsers: wc.allowedUsers ?? [],
      pairedUsers: wc.pairedUsers ?? [],
      defaultWorkDir: wc.defaultWorkDir || fallbackWorkDir,
      allowedProjectRoots: readProjectRoots(wc.allowedProjectRoots),
    },
    dingtalk: {
      clientId: credential(env.DINGTALK_CLIENT_ID || dt.clientId),
      clientSecret: accountSecret(env.DINGTALK_CLIENT_ID, dt.clientId, env.DINGTALK_CLIENT_SECRET, dt.clientSecret),
      allowedUsers: dt.allowedUsers ?? [],
      pairedUsers: dt.pairedUsers ?? [],
      defaultWorkDir: dt.defaultWorkDir || fallbackWorkDir,
      endpoint: env.DINGTALK_STREAM_ENDPOINT || dt.endpoint || 'https://api.dingtalk.com',
      permissionCardTemplateId: env.DINGTALK_PERMISSION_CARD_TEMPLATE_ID || dt.permissionCardTemplateId || '',
      allowedProjectRoots: readProjectRoots(dt.allowedProjectRoots),
    },
    whatsapp: {
      accountJid: env.WHATSAPP_ACCOUNT_JID || wa.accountJid || '',
      get authDir() {
        return resolveManagedStoragePath(resolveWhatsAppAuthPath(whatsappAuthDir), 'WHATSAPP_AUTH_DIR / whatsapp.authDir')
      },
      allowedUsers: wa.allowedUsers ?? [],
      pairedUsers: wa.pairedUsers ?? [],
      defaultWorkDir: wa.defaultWorkDir || fallbackWorkDir,
      allowedProjectRoots: readProjectRoots(wa.allowedProjectRoots),
    },
    wecom: {
      botId: credential(env.WECOM_BOT_ID || wecom.botId),
      secret: accountSecret(env.WECOM_BOT_ID, wecom.botId, env.WECOM_BOT_SECRET, wecom.secret),
      allowedUsers: wecom.allowedUsers ?? [],
      pairedUsers: wecom.pairedUsers ?? [],
      defaultWorkDir: wecom.defaultWorkDir || fallbackWorkDir,
      allowedProjectRoots: readProjectRoots(wecom.allowedProjectRoots),
    },
    qq: {
      appId: credential(env.QQ_APP_ID || qq.appId),
      appSecret: accountSecret(env.QQ_APP_ID, qq.appId, env.QQ_APP_SECRET, qq.appSecret),
      allowedUsers: qq.allowedUsers ?? [],
      pairedUsers: qq.pairedUsers ?? [],
      defaultWorkDir: qq.defaultWorkDir || fallbackWorkDir,
      allowedProjectRoots: readProjectRoots(qq.allowedProjectRoots),
    },
    slack: {
      botToken: credential(env.SLACK_BOT_TOKEN || slack.botToken),
      appToken: accountSecret(env.SLACK_BOT_TOKEN, slack.botToken, env.SLACK_APP_TOKEN, slack.appToken),
      allowedUsers: slack.allowedUsers ?? [],
      pairedUsers: slack.pairedUsers ?? [],
      defaultWorkDir: slack.defaultWorkDir || fallbackWorkDir,
      allowedProjectRoots: readProjectRoots(slack.allowedProjectRoots),
    },
  }
}

export function getConfiguredWorkDir(config: AdapterConfig, platformConfig: AdapterPlatformConfig): string {
  return config.defaultProjectDir || platformConfig.defaultWorkDir
}

/**
 * Resolve the directories an IM adapter is allowed to reach.
 *
 * This is deliberately NOT derived from `defaultWorkDir` (#1191). That field is
 * documented as the *default* work dir for new IM sessions, not a boundary, and
 * using it as the sole allowed root broke both directions:
 *
 *   - configured → /projects listed only that one project, and picking any other
 *     recent project by name or path failed;
 *   - blank      → it falls back to PWD/cwd(), which for a Finder-launched .app
 *     is "/", so the boundary silently allowed the entire filesystem.
 *
 * Precedence: ADAPTER_ALLOWED_PROJECT_ROOTS > platform-specific roots > global
 * roots > default (home ∪ default work dir). The pairing gate is the primary
 * authorization control; these roots are defense-in-depth, so a misconfigured
 * value falls back to the default with a warning instead of bricking the bot.
 *
 * Explicitly configured roots are honoured verbatim — if someone types "/" they
 * own the machine and mean it. The *default* branch refuses to inherit such a
 * root, because that is how the boundary silently became vacuous before.
 */
export function resolveAllowedProjectRoots(
  config: AdapterConfig,
  platformConfig: AdapterPlatformConfig,
): string[] {
  // Env wins over both file scopes, matching how every other field in this
  // module resolves.
  const configured = readEnvProjectRoots()
    ?? (platformConfig.allowedProjectRoots.length > 0
      ? platformConfig.allowedProjectRoots
      : config.allowedProjectRoots)

  if (configured.length > 0) {
    const candidates = configured.map(resolveExistingDirectory)
    // Count the misses before dedup — duplicates are not missing directories.
    const missing = candidates.filter((value) => !value).length
    const resolved = dedupePaths(candidates)
    if (resolved.length > 0) {
      if (missing > 0) {
        console.warn(
          missing === 1
            ? '[Config] Ignoring 1 allowedProjectRoots entry that does not exist'
            : `[Config] Ignoring ${missing} allowedProjectRoots entries that do not exist`,
        )
      }
      return resolved
    }
    console.warn(
      '[Config] None of the configured allowedProjectRoots exist; ' +
      'falling back to the default roots (home directory + default project dir)',
    )
  }

  const home = resolveExistingDirectory(os.homedir())
  const defaults = dedupePaths([
    home,
    // Only inherit the default work dir as a boundary when it is a real project
    // directory. "/" and "/Users" reach every project on the machine, so taking
    // them from the PWD/cwd() fallback would make the boundary meaningless.
    usableAsBoundary(resolveExistingDirectory(getConfiguredWorkDir(config, platformConfig))),
  ])
  if (defaults.length > 0) return defaults
  // Only reachable if the home directory itself does not resolve. The adapter
  // client drops unresolvable roots, so this is a best effort, not a guarantee.
  return [os.homedir()]
}

/**
 * Directories the IM boundary must never inherit implicitly: a filesystem root,
 * or any strict ancestor of the home directory (`/`, `/Users`, `/home`).
 */
function usableAsBoundary(dir: string | null): string | null {
  if (!dir) return null
  if (path.parse(dir).root === dir) return null
  return isStrictAncestor(dir, os.homedir()) ? null : dir
}

function isStrictAncestor(candidate: string, target: string): boolean {
  const relative = path.relative(candidate, target)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/**
 * The work dir a new IM session starts in, paired with the boundary it must sit
 * inside. Resolving them together is the point: the two are configured
 * separately, and a default project outside the allowed roots would otherwise
 * make every `/new` (and every first message in a fresh chat) fail the client's
 * own boundary check.
 */
export function resolveAdapterWorkspace(
  config: AdapterConfig,
  platformConfig: AdapterPlatformConfig,
): { defaultWorkDir: string; allowedProjectRoots: string[] } {
  const allowedProjectRoots = resolveAllowedProjectRoots(config, platformConfig)
  const configured = resolveExistingDirectory(getConfiguredWorkDir(config, platformConfig))

  if (configured && isPathWithinRoots(configured, allowedProjectRoots)) {
    return { defaultWorkDir: configured, allowedProjectRoots }
  }

  const fallback = allowedProjectRoots[0] ?? os.homedir()
  if (configured) {
    console.warn(
      `[Config] Default project ${configured} is outside the allowed project roots; ` +
      `new sessions will start in ${fallback}`,
    )
  }
  return { defaultWorkDir: fallback, allowedProjectRoots }
}

function isPathWithinRoots(target: string, roots: string[]): boolean {
  return roots.some((root) => {
    const relative = path.relative(root, target)
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
  })
}

function readProjectRoots(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
}

function readEnvProjectRoots(): string[] | null {
  const raw = process.env.ADAPTER_ALLOWED_PROJECT_ROOTS?.trim()
  if (!raw) return null
  const roots = readProjectRoots(raw.split(path.delimiter))
  // A delimiter-only value (an unset "$A:$B" in a launcher script) must not read
  // as "the env configured an empty boundary" and discard the file config.
  return roots.length > 0 ? roots : null
}

function dedupePaths(values: (string | null)[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    if (!value || seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

function resolveUserDefaultWorkDir(): string {
  const candidates = [
    process.env.ADAPTER_DEFAULT_PROJECT_DIR,
    process.env.CLAUDE_ADAPTER_DEFAULT_WORK_DIR,
    process.env.PWD,
    process.cwd(),
  ]

  for (const candidate of candidates) {
    // A GUI-launched sidecar inherits cwd "/" (Electron passes no cwd), which is
    // useless as a place to start a session and unusable as a boundary.
    const resolved = usableAsBoundary(resolveExistingDirectory(candidate))
    if (resolved) return resolved
  }

  return resolveExistingDirectory(os.homedir()) ?? os.homedir()
}

function resolveExistingDirectory(value: string | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null

  const expanded = trimmed === '~'
    ? os.homedir()
    : trimmed.startsWith('~/')
      ? path.join(os.homedir(), trimmed.slice(2))
      : trimmed

  // Relative entries would resolve against the sidecar's cwd ("/" for a packaged
  // app), making the boundary depend on how the app was launched.
  if (!path.isAbsolute(expanded)) return null

  try {
    const realPath = fs.realpathSync(expanded)
    return fs.statSync(realPath).isDirectory() ? realPath : null
  } catch {
    return null
  }
}

function defaultWhatsAppAuthDir(root = getEchoFlowConfigDir()): string {
  return path.join(root, 'whatsapp-auth', 'default')
}

export function resolveWhatsAppAuthPath(value: string, root?: string): string {
  const trimmed = value.trim()
  if (!trimmed) return defaultWhatsAppAuthDir(root)
  const expanded = trimmed === '~'
    ? os.homedir()
    : trimmed.startsWith('~/')
      ? path.join(os.homedir(), trimmed.slice(2))
      : trimmed
  return path.resolve(expanded)
}
