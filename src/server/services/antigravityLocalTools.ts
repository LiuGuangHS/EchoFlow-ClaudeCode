import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import type { McpServerSpec, RuntimeCapabilities, RuntimeSession } from '../runtime/contract.js'
import { createAntigravityComputerUse, resolveAntigravityComputerUseToolName, type AntigravityComputerUseOptions } from './antigravityComputerUseBridge.js'
import {
  AntigravityLocalMcpBridge, toolError,
  type AntigravityToolContext, type LocalToolScope, type LocalToolService,
} from './antigravityLocalMcpBridge.js'
import { createAntigravityThemeDiy, resolveAntigravityThemeDiyToolName, type AntigravityThemeDiyOptions } from './antigravityThemeDiyBridge.js'
import {
  ANTIGRAVITY_SESSION_REFERENCE_SERVER_NAME, resolveAntigravitySessionReferenceToolName,
  type createAntigravitySessionReferences,
} from './antigravitySessionReferences.js'
import type { SessionReferences } from './sessionReferenceContext.js'

export type { AntigravityToolContext } from './antigravityLocalMcpBridge.js'

export type AntigravityLocalToolsOptions = {
  protectPort?: (port: number) => void | (() => void)
  computerUse?: AntigravityComputerUseOptions
  themeDiy?: AntigravityThemeDiyOptions
  references?: Partial<ReturnType<typeof createAntigravitySessionReferences>> & {
    tools: Tool[]
    call(name: string, args: Record<string, unknown>, context: AntigravityToolContext): Promise<CallToolResult>
  }
}

function sessionReferences(options: NonNullable<AntigravityLocalToolsOptions['references']>): LocalToolService {
  return {
    name: ANTIGRAVITY_SESSION_REFERENCE_SERVER_NAME,
    instructions: options.instructions,
    scopeSignal: options.scopeSignal,
    tools: structuredClone(options.tools.filter(tool => tool.name === 'ReadSession' || tool.name === 'ListSessions')),
    enabled: () => true,
    begin: context => ({
      call: (name, args, signal) => options.call(name, args, { ...context, signal }),
    }),
  }
}

class LocalTurn {
  private readonly scopes = new Map<LocalToolService, {
    scope: LocalToolScope
    pending: Set<Promise<CallToolResult>>
    closing?: Promise<void>
  }>()
  private readonly lifetime = new AbortController()
  private active = false
  private draining?: Promise<void>

  constructor(
    private readonly sessionId: string,
    private readonly messageId: string,
    private readonly parent: AbortSignal,
    private readonly current: () => boolean,
    private readonly previous?: Promise<void>,
  ) {
    parent.addEventListener('abort', this.dispose, { once: true })
  }

  activate() {
    if (!this.lifetime.signal.aborted && this.current()) this.active = true
  }

  get signal() {
    return this.lifetime.signal
  }

  capture(service: LocalToolService): LocalToolScope['call'] | undefined {
    const scopeSignal = service.scopeSignal?.(this.sessionId, this.messageId)
    if (service.scopeSignal && !scopeSignal) return
    const live = () => this.active && !this.signal.aborted && !scopeSignal?.aborted && this.current()
    if (!live()) return
    return async (name, args, request) => {
      // A retiring preview or native cursor must finish before its successor starts.
      await this.previous
      const signal = AbortSignal.any([this.lifetime.signal, request])
      if (!live() || signal.aborted || !service.enabled()) return toolError('Local turn ended or tool disabled')
      let entry = this.scopes.get(service)
      if (entry?.closing) return toolError('MCP session closed')
      if (!entry) {
        const scope = service.begin({
          sessionId: this.sessionId, messageId: this.messageId, signal: this.lifetime.signal,
        }, live)
        entry = { scope, pending: new Set() }
        this.scopes.set(service, entry)
      }
      const result = entry.scope.call(name, args, signal)
      entry.pending.add(result)
      try {
        const response = await result
        if (!live() || signal.aborted) return toolError('Operation interrupted. Check its outcome before retrying.')
        return response
      } finally {
        entry.pending.delete(result)
      }
    }
  }

  disconnect(service: LocalToolService) {
    const entry = this.scopes.get(service)
    if (!entry) return
    entry.closing ??= Promise.allSettled(entry.pending)
      .then(() => entry.scope.dispose?.())
      .finally(() => this.scopes.delete(service))
    return entry.closing
  }

  dispose = (): Promise<void> => {
    if (this.draining) return this.draining
    this.active = false
    this.parent.removeEventListener('abort', this.dispose)
    this.lifetime.abort()
    this.draining = this.drain()
    return this.draining
  }

  private async drain() {
    await Promise.allSettled([this.previous, ...[...this.scopes.keys()].map(service => this.disconnect(service))])
  }
}

type Binding = {
  owner?: RuntimeSession
  services: LocalToolService[]
  isCurrent: (owner: RuntimeSession) => boolean
  turn?: LocalTurn
  closing?: Promise<void>
  close(): Promise<void>
}

/** Only the local AGY host mounts these specs. A handshake never grants a turn. */
export class AntigravityLocalTools {
  private readonly bridge: AntigravityLocalMcpBridge
  private readonly opening = new Set<string>()
  private readonly bindings = new Map<string, Binding>()
  private closed = false

  constructor(private readonly options: AntigravityLocalToolsOptions = {}) {
    this.bridge = new AntigravityLocalMcpBridge(options.protectPort)
  }

  private async services(sessionId: string, themeOnly: boolean) {
    const services: LocalToolService[] = []
    const { computerUse, themeDiy, references } = this.options
    const desktop = !themeOnly && await createAntigravityComputerUse(sessionId, computerUse)
    if (desktop) services.push(desktop)
    if (themeDiy) services.push(createAntigravityThemeDiy(sessionId, themeDiy))
    if (references && !themeOnly) services.push(sessionReferences(references))
    return services.filter(service => service.tools.length && service.enabled())
  }

  async openRuntime(
    sessionId: string,
    capabilities: RuntimeCapabilities,
    open: (specs: McpServerSpec[], systemPromptAppend?: string) => Promise<RuntimeSession>,
    isCurrent: (owner: RuntimeSession) => boolean = () => true,
    themeOnly = false,
  ): Promise<RuntimeSession> {
    if (this.closed || !sessionId) throw new Error('Local tools unavailable')
    if (this.opening.has(sessionId)) throw new Error('Local tools already open')
    this.opening.add(sessionId)
    try {
      const previous = this.bindings.get(sessionId)
      if (previous) {
        if (!previous.closing && previous.owner && previous.isCurrent(previous.owner)) {
          throw new Error('Local tools already open')
        }
        await this.retire(sessionId, previous)
        if (this.closed) throw new Error('Local tools closed')
      }
      if (capabilities.extensions.mcpHttp.state !== 'native') return await open([])
      const services = await this.services(sessionId, themeOnly)
      if (this.closed) throw new Error('Local tools closed')
      if (!services.length) return await open([])
      const routes = this.bridge.mount(services, {
        capture: service => binding.turn?.capture(service),
        disconnect: service => binding.turn?.disconnect(service),
      })
      const binding: Binding = {
        isCurrent, services,
        async close() {
          await Promise.allSettled([routes.close(), binding.turn?.dispose()])
          await Promise.allSettled(services.map(service => service.close?.()))
        },
      }
      this.bindings.set(sessionId, binding)
      try {
        const prompt = services.map(service => service.instructions).filter(Boolean).join('\n')
        const owner = await open(routes.specs, prompt || undefined)
        if (this.closed || !isCurrent(owner)) await this.retire(sessionId, binding)
        else binding.owner = owner
        return owner
      } catch (error) {
        await this.retire(sessionId, binding)
        throw error
      }
    } finally {
      this.opening.delete(sessionId)
    }
  }

  prepareInput(sessionId: string, owner: RuntimeSession, text: string, references: SessionReferences, signal: AbortSignal) {
    const binding = this.bindings.get(sessionId)
    const mcpHttp = binding?.owner === owner && binding.isCurrent(owner) &&
      binding.services.some(service => service.name === ANTIGRAVITY_SESSION_REFERENCE_SERVER_NAME)
    return this.options.references?.prepareInput?.({ sessionId, text, references, mcpHttp, signal })
  }

  begin(sessionId: string, owner: RuntimeSession, messageId: string, signal: AbortSignal, references?: SessionReferences) {
    const binding = this.bindings.get(sessionId)
    if (!binding || !owner || binding.owner !== owner || !messageId || signal.aborted) return
    const current = () => !this.closed && !binding.closing && this.bindings.get(sessionId) === binding && binding.isCurrent(owner)
    if (!current()) return
    const turn = new LocalTurn(sessionId, messageId, signal, current, binding.turn?.dispose())
    binding.turn = turn
    const hasReferences = binding.services.some(service => service.name === ANTIGRAVITY_SESSION_REFERENCE_SERVER_NAME)
    const scope = hasReferences && this.options.references?.setScope?.(sessionId, messageId, references, turn.signal)
    return {
      activate: () => turn.activate(),
      dispose: turn.dispose,
      replaceReferences: (next: SessionReferences) => { if (scope) scope.replace(next) },
      resolveTool(name: unknown) {
        const tool = resolveAntigravitySessionReferenceToolName(name) ?? resolveAntigravityThemeDiyToolName(name) ??
          resolveAntigravityComputerUseToolName(name)
        if (!tool) return
        const service = binding.services.find(entry => entry.tools.some(item => item.name === tool))
        if (service?.enabled() && turn.capture(service)) {
          return service.name === 'echoflow-computer-use' ? 'mcp__computer-use__' + tool : tool
        }
      },
    }
  }

  private retire(sessionId: string, binding: Binding) {
    binding.closing ??= binding.close().finally(() => {
      if (this.bindings.get(sessionId) === binding) this.bindings.delete(sessionId)
    })
    return binding.closing
  }

  async release(sessionId: string, owner: RuntimeSession) {
    const binding = this.bindings.get(sessionId)
    if (binding && owner && binding.owner === owner) await this.retire(sessionId, binding)
  }

  async close() {
    this.closed = true
    await Promise.all([...this.bindings].map(([id, binding]) => this.retire(id, binding)))
  }
}
