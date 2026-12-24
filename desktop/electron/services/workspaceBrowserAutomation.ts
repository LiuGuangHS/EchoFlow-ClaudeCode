import { randomUUID } from 'node:crypto'
import type { BrowserOwner } from '../../../src/server/services/browserPage'
import type {
  WorkspaceBrowserAutomationEvent, WorkspaceBrowserAutomationReply, WorkspaceBrowserRegistration,
} from '../../src/lib/workspace/browserGuestContract'
import type { ElectronWorkspaceBrowserService, WorkspaceBrowserParentWindowLike } from './workspaceBrowser'
import type { WorkspaceBrowserDriver } from './workspaceBrowserChannel'

type Guest = { registration: WorkspaceBrowserRegistration; destroy(): void }
type Allocation = {
  open: Extract<WorkspaceBrowserAutomationEvent, { type: 'open' }>
  sent: boolean
  guest?: Guest
  finish(ok: boolean): boolean
}

/** One main window. The renderer can only answer a specific request for a new blank guest. */
export class WorkspaceBrowserAutomation {
  private ready = false
  private readonly pending = new Map<string, Allocation>()

  constructor(
    private readonly parent: WorkspaceBrowserParentWindowLike,
    private readonly service: ElectronWorkspaceBrowserService,
    private readonly serverUrl: () => string | null,
    private readonly send: (event: WorkspaceBrowserAutomationEvent) => void,
    private readonly availability: (ready: boolean) => void,
  ) {}

  get available() { return this.ready }

  readonly driver: WorkspaceBrowserDriver = async (owner, signal, changed) => {
    let guest: Guest | undefined
    const close = () => {
      if (!guest) return
      const { registration, destroy } = guest
      guest = undefined
      this.notify({ type: 'close', registration })
      destroy()
    }
    const open = async () => {
      guest = await this.allocate(owner, signal)
      return guest.registration
    }
    try {
      const page = await this.service.automationDriver(this.parent, open, close)(owner, signal, changed)
      return {
        ...page,
        control: action => {
          if (guest) this.notify({ type: 'control', registration: guest.registration, action })
        },
      }
    } catch (error) {
      close()
      throw error
    }
  }

  private allocate(owner: BrowserOwner, signal: AbortSignal) {
    signal.throwIfAborted()
    const serverUrl = this.serverUrl()
    if (!serverUrl) throw new Error('Workspace browser host unavailable')
    const requestId = randomUUID()
    return new Promise<Guest>((resolve, reject) => {
      const cancel = () => allocation.finish(false)
      const timer = setTimeout(cancel, 22_000)
      const allocation: Allocation = {
        open: { type: 'open', requestId, owner, serverUrl },
        sent: false,
        finish: ok => {
          if (!this.pending.delete(requestId)) return false
          signal.removeEventListener('abort', cancel)
          clearTimeout(timer)
          if (ok && allocation.guest && this.serverUrl() === serverUrl) {
            resolve(allocation.guest)
            return true
          }
          if (allocation.sent) this.notify({ type: 'cancel', requestId })
          reject(new Error('Workspace browser allocation cancelled'))
          allocation.guest?.destroy()
          return false
        },
      }
      this.pending.set(requestId, allocation)
      signal.addEventListener('abort', cancel, { once: true })
      if (this.ready) this.dispatch(allocation)
    })
  }

  private notify(event: WorkspaceBrowserAutomationEvent) {
    try {
      this.send(event)
      return true
    } catch {
      return false
    }
  }

  private dispatch(allocation: Allocation) {
    if (allocation.sent) return
    allocation.sent = true
    if (this.serverUrl() !== allocation.open.serverUrl || !this.notify(allocation.open)) allocation.finish(false)
  }

  reply(message: WorkspaceBrowserAutomationReply): boolean {
    if (message.type === 'detached') {
      this.reset()
      return true
    }
    if (message.type === 'ready') {
      this.ready = true
      this.availability(true)
      for (const allocation of this.pending.values()) this.dispatch(allocation)
      return true
    }
    const allocation = this.pending.get(message.requestId)
    if (!allocation?.sent) return false
    if (message.type === 'complete') return allocation.finish(message.ok)
    if (allocation.guest) return false
    if (this.serverUrl() !== allocation.open.serverUrl) return allocation.finish(false)
    try {
      const destroy = this.service.createAutomationGuest(this.parent, message.guest)
      allocation.guest = { registration: { ...message.guest, owner: allocation.open.owner }, destroy }
      return true
    } catch {
      return allocation.finish(false)
    }
  }

  reset() {
    if (this.ready) this.availability(false)
    this.ready = false
    for (const allocation of this.pending.values()) allocation.finish(false)
  }
}
