import { AsyncLocalStorage } from 'node:async_hooks'
import {
  checkComputerUseLock, isLockHeldLocally, releaseComputerUseLock, tryAcquireComputerUseLock,
} from '../../utils/computerUse/computerUseLock.js'
import { getChicagoCoordinateMode } from '../../utils/computerUse/gates.js'
import { DEFAULT_DESKTOP_GRANT_FLAGS } from '../../utils/computerUse/preauthorizedConfig.js'
import { isComputerUseEnabledForDispatch } from '../../utils/computerUse/skillGate.js'
import { bindSessionContext, buildPlatformComputerUseTools } from '../../vendor/computer-use-mcp/mcpServer.js'
import type { ComputerUseHostAdapter } from '../../vendor/computer-use-mcp/types.js'
import type { LocalToolService } from './antigravityLocalMcpBridge.js'

const desktopLock = {
  check: checkComputerUseLock, acquire: tryAcquireComputerUseLock,
  owns: isLockHeldLocally, release: releaseComputerUseLock,
}

export type AntigravityComputerUseOptions = {
  createAdapter?(sessionId: string): ComputerUseHostAdapter
  lock?: typeof desktopLock
  onActivity?(event: { sessionId: string; messageId: string; state: 'active' | 'ended' }): void
}

export const ANTIGRAVITY_COMPUTER_USE_SERVER_NAME = 'echoflow-computer-use'

// Historical ACP labels include the legacy pixel and teaching tools. Dispatch
// is restricted separately to what the current platform actually advertises.
let historicalNames: Set<string> | undefined
export function resolveAntigravityComputerUseToolName(name: unknown) {
  if (typeof name !== 'string') return
  const tool = /^mcp(?:_echoflow[-_]computer[-_]use_|__echoflow[-_]computer[-_]use__)([a-z_]+)$/i.exec(name)?.[1]?.toLowerCase()
  if (!tool || tool === 'js' || tool === 'js_reset' || tool === 'desktop') return tool
  historicalNames ??= new Set(buildPlatformComputerUseTools({
    platform: 'win32', screenshotFiltering: 'none', teachMode: true,
  }, 'pixels').map(item => item.name))
  if (historicalNames.has(tool)) return tool
}

export function isAntigravityComputerUseToolName(name: unknown) {
  return resolveAntigravityComputerUseToolName(name) !== undefined
}

export function buildAntigravityComputerUsePrompt(platform: NodeJS.Platform) {
  const guidance = platform === 'darwin'
    ? 'Use js with await cua.getApp("App Name") for native app interactions, including tasks commonly scripted with osascript.'
    : 'Use desktop({command:"skills",args:["get","desktop"]}) and the platform skill before controlling native apps.'
  return ANTIGRAVITY_COMPUTER_USE_SERVER_NAME + ' provides Computer Use. ' + guidance + ' Observe the app before retrying interrupted actions.'
}

async function platformAdapter(sessionId: string) {
  const { setupComputerUseMCP } = await import('../../utils/computerUse/setup.js')
  if (!setupComputerUseMCP().allowedTools.length) return
  const { createComputerUseHostAdapter } = await import('../../utils/computerUse/hostAdapter.js')
  if (process.platform === 'darwin') {
    return {
      adapter: createComputerUseHostAdapter(),
      async cleanup() {
        const { overlayHide } = await import('../../utils/computerUse/cuHelperDaemon.js')
        await overlayHide()
      },
    }
  }
  const { createAgentDesktopBackend } = await import('../../utils/computerUse/agentDesktopBridge.js')
  const agentDesktop = createAgentDesktopBackend({ getSessionId: () => sessionId })
  return {
    adapter: createComputerUseHostAdapter({ agentDesktop }),
    cleanup: agentDesktop.cleanup,
    close: agentDesktop.shutdown,
  }
}

// The file lock permits reentry by the CLI PID. Several ACP runtimes can share that PID.
let reserved: symbol | undefined
const requests = new AsyncLocalStorage<AbortSignal>()
const busy = 'Another session is using Computer Use.'

export async function createAntigravityComputerUse(
  sessionId: string,
  options: AntigravityComputerUseOptions = {},
): Promise<LocalToolService | undefined> {
  if (!isComputerUseEnabledForDispatch()) return
  const injected = options.createAdapter?.(sessionId)
  const host = injected ? {
    adapter: injected, cleanup: async () => injected.agentDesktop?.cleanup(), close: undefined,
  } : await platformAdapter(sessionId)
  if (!host) return
  const { adapter, cleanup } = host
  const enabled = () => isComputerUseEnabledForDispatch() && !adapter.isDisabled()
  const coordinateMode = getChicagoCoordinateMode()
  const caps = adapter.executor.capabilities
  const tools = buildPlatformComputerUseTools(caps, coordinateMode)
  const lock = injected && options.lock ? options.lock : desktopLock

  return {
    name: ANTIGRAVITY_COMPUTER_USE_SERVER_NAME, tools, enabled, close: host.close,
    instructions: buildAntigravityComputerUsePrompt(caps.platform),
    begin({ messageId, signal }, isCurrent) {
      const turn = Symbol()
      let active = false
      const cancelled = () => signal.aborted || requests.getStore()?.aborted || !isCurrent() || !enabled()

      function announce(state: 'active' | 'ended') {
        try {
          options.onActivity?.({ sessionId, messageId, state })
        } catch {
          // The activity display cannot grant or retain desktop ownership.
        }
      }

      async function release() {
        if (reserved !== turn) return
        try {
          if (lock.owns(turn)) {
            try {
              if (active) await cleanup()
            } finally {
              await lock.release(turn)
            }
          }
        } finally {
          if (active) announce('ended')
          active = false
          reserved = undefined
        }
      }

      async function checkCuLock() {
        const blocked = { holder: 'busy', isSelf: false }
        if (reserved && reserved !== turn) return blocked
        const status = cancelled() ? undefined : await lock.check().catch(() => undefined)
        if (status && !cancelled()) {
          if (status.kind === 'free' && !reserved) return { holder: undefined, isSelf: false }
          if (status.kind === 'held_by_self' && reserved === turn && lock.owns(turn)) {
            if (!active) {
              active = true
              announce('active')
            }
            return { holder: sessionId, isSelf: true }
          }
        }
        // Cancellation or loss of ownership can race the post-acquire verification.
        if (!active && reserved === turn) await release()
        return blocked
      }

      async function acquireCuLock() {
        if (reserved || cancelled()) throw new Error(busy)
        reserved = turn
        try {
          const acquired = await lock.acquire(turn)
          if (acquired.kind !== 'acquired' || !acquired.fresh || !lock.owns(turn) || cancelled()) {
            throw new Error(busy)
          }
        } catch {
          await release()
          throw new Error(busy)
        }
      }

      const dispatch = bindSessionContext(adapter, coordinateMode, {
        getAllowedApps: () => [],
        getUserDeniedBundleIds: () => [],
        getGrantFlags: () => DEFAULT_DESKTOP_GRANT_FLAGS,
        getSelectedDisplayId: () => undefined,
        isAborted: cancelled, checkCuLock, acquireCuLock, formatLockHeldMessage: () => busy,
      })
      return {
        async call(name, args, request) {
          const { screenshot: _snapshot, telemetry: _metrics, ...result } = await requests.run(
            request, () => dispatch(name, args, request),
          )
          return result
        },
        async dispose() {
          try {
            if (caps.platform === 'darwin') await dispatch('js_reset', {})
          } finally {
            await release()
          }
        },
      }
    },
  }
}
