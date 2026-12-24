import type { ChildProcess } from 'node:child_process'
import { REMOTE_IM_PROTOCOL } from '../../../src/server/services/remoteHostProtocol'

/** A sidecar can query or restart its own configured adapters. No commands, arguments or paths cross IPC. */
export class RemoteImHost {
  private adapters = new Map<ChildProcess, string>()
  private detach?: () => void

  constructor(private restart: () => Promise<void>) {}

  track(child: ChildProcess, platform: string) {
    this.adapters.set(child, platform)
    const remove = () => {
      this.adapters.delete(child)
      child.off('exit', remove)
      child.off('error', remove)
    }
    child.once('exit', remove)
    child.once('error', remove)
  }

  attach(child: ChildProcess) {
    this.detach?.()
    const detach = () => {
      child.off('message', receive)
      child.off('exit', detach)
      child.off('error', detach)
      child.off('disconnect', detach)
      if (this.detach === detach) this.detach = undefined
    }
    const receive = async (raw: unknown) => {
      const message = raw as Record<string, unknown> | null
      if (this.detach !== detach || !child.connected || message?.protocol !== REMOTE_IM_PROTOCOL ||
          typeof message.id !== 'string' || !/^[a-f0-9-]{36}$/.test(message.id) ||
          (message.action !== 'restart' && message.action !== 'status')) return
      let running: string[] | undefined
      try {
        if (message.action === 'restart') await this.restart()
        running = [...new Set([...this.adapters].filter(([adapter]) => !adapter.killed).map(([, name]) => name))]
      } catch { /* The server reports an unconfirmed request and never resends it. */ }
      if (this.detach === detach && child.connected) {
        try { child.send({ protocol: REMOTE_IM_PROTOCOL, id: message.id, running }, () => {}) } catch { detach() }
      }
    }
    this.detach = detach
    child.on('message', receive)
    child.once('error', detach)
    child.once('disconnect', detach)
    child.once('exit', detach)
  }

  dispose() {
    this.detach?.()
    this.adapters.clear()
  }
}
