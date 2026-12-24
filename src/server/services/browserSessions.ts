import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { z } from 'zod/v4'
import { ApiError } from '../middleware/errorHandler.js'
import type { McpServerSpec, RuntimeCapabilities, RuntimeSession } from '../runtime/contract.js'
import { isInBundledMode } from '../../utils/bundledMode.js'
import { ManagedSettingsService } from './managedSettingsService.js'
import { createBrowserMcpBridge } from './browserMcpBridge.js'
import { getBuiltinBrowserDriver, isBuiltinBrowserAvailable, notifyBrowserControl } from './browserHostChannel.js'
import { createSystemBrowserDriver, findSystemBrowser } from './systemBrowser.js'
import type { BrowserActivity, BrowserOptions, BrowserStatus, BrowserSummary } from './browserUseService.js'

const preferences = z.object({
  schemaVersion: z.literal(1).optional(),
  enabled: z.boolean().default(false),
  driver: z.enum(['builtin', 'system']).default('builtin'),
  revision: z.number().int().nonnegative().default(0),
}).passthrough()
const update = z.strictObject({
  enabled: z.boolean(),
  driver: z.enum(['builtin', 'system']),
  revision: z.number().int().nonnegative(),
  confirmed: z.boolean().optional(),
})

type Preferences = z.infer<typeof preferences>
type BrowserBridge = Awaited<ReturnType<typeof createBrowserMcpBridge>>
type BrowserOwner = RuntimeSession | AbortSignal
type Binding = {
  owner: BrowserOwner
  bridge: BrowserBridge
  pending: Set<string>
  detach?: () => void
}

function readPreferences(settings: Record<string, unknown>): Preferences {
  const parsed = preferences.safeParse(settings.browserUse === undefined ? {} : settings.browserUse)
  if (!parsed.success) throw ApiError.conflict('Unsupported browser settings')
  return parsed.data
}

function launcher() {
  const bundled = isInBundledMode() || /^file:\/\/\/(\$bunfs|[a-z]:\/(?:~|%7e)BUN)\//i.test(import.meta.url)
  return {
    command: process.execPath,
    args: bundled ? ['--browser-mcp'] : [
      '--no-env-file', fileURLToPath(new URL('../../tools/WebBrowserTool/browserMcpStdio.ts', import.meta.url)),
    ],
  }
}

/** A single listener owns both the local desktop and its paired viewers. */
export class BrowserSessions {
  private readonly settings = new ManagedSettingsService()
  private readonly bindings = new Map<string, Binding>()
  private readonly mounting = new Map<string, { owner: AbortSignal; ready: Promise<void> }>()
  private readonly ports = new Set<number>()
  private readonly lifetime = new AbortController()
  private readonly history: BrowserActivity[] = []
  private historyBytes = 0
  private config?: Preferences
  private readonly headless = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY

  constructor(
    private readonly publish: (sessionId: string, activities: BrowserSummary[]) => void,
    private readonly drivers: BrowserOptions['drivers'] = {},
  ) {}

  get signal() { return this.lifetime.signal }

  protectPort(port: number) {
    this.ports.add(port)
  }

  private async preferences() {
    if (!this.config) {
      const saved = readPreferences(await this.settings.readSettings())
      this.config ??= saved
    }
    return this.config
  }

  private async grant() {
    // A future or unreadable preference must keep browser access off without
    // preventing a normal chat. The settings endpoint reports the read error.
    const preferences = await this.preferences().catch(() => undefined)
    return preferences?.enabled && !this.signal.aborted ? preferences : undefined
  }

  private available() {
    return {
      builtin: Boolean(this.drivers.builtin) || isBuiltinBrowserAvailable(),
      system: Boolean(this.drivers.system || findSystemBrowser()),
    }
  }

  async status(): Promise<BrowserStatus> {
    const { driver, revision, enabled } = await this.preferences()
    return { driver, revision, enabled, available: this.available(), headless: this.headless }
  }

  async configure(input: unknown) {
    const parsed = update.safeParse(input)
    if (!parsed.success) throw ApiError.badRequest('Invalid browser settings')
    const { enabled, driver, revision, confirmed } = parsed.data
    await this.settings.updateSettings(current => {
      this.signal.throwIfAborted()
      const saved = readPreferences(current)
      if (saved.revision !== revision || revision === Number.MAX_SAFE_INTEGER) {
        throw ApiError.conflict('Browser settings changed')
      }
      if (enabled && (!saved.enabled || saved.driver !== driver) && confirmed !== true) {
        throw new ApiError(403, 'Confirm browser control before enabling', 'BROWSER_CONSENT_REQUIRED')
      }
      if (enabled && !this.available()[driver]) throw ApiError.conflict('Selected browser unavailable')
      const browserUse = { ...saved, schemaVersion: 1, enabled, driver, revision: revision + 1 }
      return { settings: { ...current, browserUse }, result: undefined }
    }, (_, next) => {
      const changed = readPreferences(next)
      const reset = !changed.enabled || this.config?.driver !== changed.driver
      this.config = changed
      if (reset) {
        for (const binding of this.bindings.values()) {
          binding.pending.clear()
          binding.bridge.endTurn()
        }
        const sessions = new Set(this.history.map(entry => entry.sessionId))
        this.history.length = 0
        this.historyBytes = 0
        for (const id of sessions) this.publish(id, [])
      }
    })
    return this.status()
  }

  private record(event: BrowserActivity) {
    notifyBrowserControl(event)
    this.history.push(event)
    this.historyBytes += event.image?.length ?? 0
    // Bound memory across all sessions. Replays are never written to the transcript.
    while (this.history.length > 1024 || this.historyBytes > 24 * 1024 * 1024) {
      const expired = this.history.shift()!
      this.historyBytes -= expired.image?.length ?? 0
    }
    if (event.action !== 'frame') this.publish(event.sessionId, this.snapshot(event.sessionId))
  }

  snapshot(sessionId: string): BrowserSummary[] {
    const latest = new Map<string, BrowserSummary>()
    for (const event of this.history) {
      if (event.sessionId !== sessionId) continue
      const key = event.runId + ':' + event.tabId
      const { image: _image, ...metadata } = event
      const previous = latest.get(key)
      latest.delete(key)
      latest.set(key, { ...metadata, origin: metadata.origin ?? previous?.origin })
    }
    return [...latest.values()].slice(-16)
  }

  replay(sessionId: string, runId: string, tabId: string) {
    if (!this.config?.enabled || this.signal.aborted) return []
    const events: BrowserActivity[] = []
    let bytes = 0
    for (let i = this.history.length - 1; i >= 0 && events.length < 256; i--) {
      const event = this.history[i]!
      if (event.sessionId !== sessionId || event.runId !== runId || event.tabId !== tabId) continue
      bytes += event.image?.length ?? 0
      if (bytes > 8_388_608) break
      events.push(event)
    }
    return events.reverse()
  }

  active(sessionId: string) {
    return this.bindings.get(sessionId)?.bridge.active
  }

  forget(sessionId: string) {
    this.end(sessionId, undefined, true)
    for (let i = this.history.length - 1; i >= 0; i--) {
      const event = this.history[i]!
      if (event.sessionId === sessionId) {
        this.historyBytes -= event.image?.length ?? 0
        this.history.splice(i, 1)
      }
    }
    this.publish(sessionId, [])
  }

  private async create(sessionId: string) {
    this.signal.throwIfAborted()
    const bridge = await createBrowserMcpBridge({
      hostId: 'local', sessionId, captureKeyframes: true, blockedPorts: this.ports,
      drivers: {
        builtin: this.drivers.builtin ?? getBuiltinBrowserDriver(),
        system: this.drivers.system ?? createSystemBrowserDriver({ headless: this.headless }),
      },
      onActivity: event => {
        if (!this.signal.aborted && this.config?.enabled) this.record(event)
      },
    })
    const port = Number(new URL(bridge.spec.url).port)
    this.ports.add(port)
    return {
      ...bridge,
      get active() { return bridge.active },
      dispose: async () => {
        try { await bridge.dispose() } finally { this.ports.delete(port) }
      },
    }
  }

  async openRuntime(
    sessionId: string,
    capabilities: RuntimeCapabilities,
    open: (servers?: McpServerSpec[]) => Promise<RuntimeSession>,
    isCurrent: (owner: RuntimeSession) => boolean = () => true,
  ) {
    if (!(await this.grant()) ||
        (capabilities.extensions.mcpHttp.state !== 'native' && capabilities.extensions.mcpStdio.state !== 'native')) {
      return open()
    }
    if (this.bindings.has(sessionId)) throw ApiError.conflict('Browser session already open')
    const bridge = await this.create(sessionId)
    try {
      this.signal.throwIfAborted()
      const owner = await open([bridge.specFor(capabilities, launcher())])
      if (this.signal.aborted || this.bindings.has(sessionId) || !isCurrent(owner)) await bridge.dispose()
      else this.bindings.set(sessionId, { owner, bridge, pending: new Set() })
      return owner
    } catch (error) {
      await bridge.dispose()
      throw error
    }
  }

  async prepareClaude(
    sessionId: string, owner: AbortSignal,
    mount: (spec: BrowserBridge['spec'] | undefined) => Promise<void>,
  ) {
    const pending = this.mounting.get(sessionId)
    if (pending) {
      if (pending.owner !== owner) throw ApiError.conflict('Browser owner changed')
      return pending.ready
    }
    const ready = this.mountClaude(sessionId, owner, mount)
    this.mounting.set(sessionId, { owner, ready })
    try {
      await ready
    } finally {
      this.mounting.delete(sessionId)
    }
  }

  private async mountClaude(
    sessionId: string, owner: AbortSignal,
    mount: (spec: BrowserBridge['spec'] | undefined) => Promise<void>,
  ) {
    const grant = await this.grant()
    owner.throwIfAborted()
    this.signal.throwIfAborted()
    const current = this.bindings.get(sessionId)
    if (current && current.owner !== owner) throw ApiError.conflict('Browser owner changed')
    if (!grant) {
      if (current) {
        try { await mount(undefined) } finally { await this.release(sessionId, owner) }
      }
      return
    }
    if (current) return
    const bridge = await this.create(sessionId)
    try {
      owner.throwIfAborted()
      this.signal.throwIfAborted()
      if (grant !== this.config) return await bridge.dispose()
      await mount(bridge.spec)
      owner.throwIfAborted()
      this.signal.throwIfAborted()
      if (grant !== this.config || this.bindings.has(sessionId)) {
        await mount(undefined)
        return await bridge.dispose()
      }
      const dispose = () => { void this.release(sessionId, owner) }
      owner.addEventListener('abort', dispose, { once: true })
      this.bindings.set(sessionId, {
        owner, bridge, pending: new Set(), detach: () => owner.removeEventListener('abort', dispose),
      })
    } catch (error) {
      await bridge.dispose()
      throw error
    }
  }

  submitted(sessionId: string, owner: AbortSignal, messageId: string) {
    const binding = this.bindings.get(sessionId)
    if (!this.config?.enabled || binding?.owner !== owner) return
    if (binding.pending.size >= 64) binding.pending.delete(binding.pending.values().next().value!)
    binding.pending.add(messageId)
  }

  /** Wait for CLI consumption. A queued input must never take ownership of the previous turn. */
  onClaudeInput(sessionId: string, owner: AbortSignal, ids: unknown[]) {
    const binding = this.bindings.get(sessionId)
    if (binding?.owner !== owner) return
    binding.bridge.endTurn()
    let current: string | undefined
    for (const id of ids) {
      if (typeof id === 'string' && binding.pending.delete(id)) current = id
    }
    if (current) this.begin(sessionId, owner, current)
  }

  begin(sessionId: string, owner: BrowserOwner, messageId: string) {
    const binding = this.bindings.get(sessionId)
    const config = this.config
    if (!config?.enabled || binding?.owner !== owner || this.signal.aborted) return
    return binding.bridge.beginTurn({
      turnId: randomUUID(), messageId, signal: this.signal, defaultDriver: config.driver,
      allowed: driver => this.bindings.get(sessionId) === binding &&
        this.config?.enabled === true && this.config.driver === driver,
    })
  }

  end(sessionId: string, owner?: BrowserOwner, cancelPending = false) {
    const binding = this.bindings.get(sessionId)
    if (!binding || (owner && binding.owner !== owner)) return
    if (cancelPending) binding.pending.clear()
    binding.bridge.endTurn()
  }

  async release(sessionId: string, owner: BrowserOwner) {
    const binding = this.bindings.get(sessionId)
    if (binding?.owner !== owner) return
    this.bindings.delete(sessionId)
    binding.detach?.()
    await binding.bridge.dispose()
  }

  async close() {
    this.lifetime.abort()
    await Promise.allSettled([...this.mounting.values()].map(item => item.ready))
    await Promise.all([...this.bindings].map(([id, entry]) => this.release(id, entry.owner)))
    this.history.length = 0
    this.historyBytes = 0
  }
}
