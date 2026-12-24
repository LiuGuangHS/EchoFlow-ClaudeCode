import { randomUUID } from 'node:crypto'
import { REMOTE_IM_PROTOCOL } from './remoteHostProtocol.js'

type Peer = Pick<NodeJS.Process, 'on' | 'off' | 'connected' | 'send'>

/** Only the server child's inherited descriptor reaches the desktop adapter owner. */
export function remoteImRequest(action: 'status' | 'restart', signal: AbortSignal, peer: Peer = process) {
  return new Promise<{ running: string[] }>((resolve, reject) => {
    signal.throwIfAborted()
    if (!peer.connected || !peer.send) throw new Error('IM host unavailable')
    const id = randomUUID()
    const timer = setTimeout(fail, 15_000)
    function release() {
      clearTimeout(timer)
      peer.off('message', receive)
      peer.off('disconnect', fail)
      signal.removeEventListener('abort', fail)
    }
    function fail() {
      release()
      reject(new Error('IM operation unconfirmed'))
    }
    function receive(message: unknown) {
      const reply = message as Record<string, unknown> | null
      if (reply?.protocol !== REMOTE_IM_PROTOCOL || reply.id !== id) return
      if (!Array.isArray(reply.running) || !reply.running.every(item => typeof item === 'string' && /^[a-z]{1,20}$/.test(item))) return fail()
      release()
      resolve({ running: reply.running })
    }
    peer.on('message', receive)
    peer.on('disconnect', fail)
    signal.addEventListener('abort', fail, { once: true })
    try {
      peer.send({ protocol: REMOTE_IM_PROTOCOL, id, action }, error => { if (error) fail() })
    } catch { fail() }
  })
}
