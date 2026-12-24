import { connectionSignal } from '../../api/connectionLifetime'

// A reconnected host can reuse all session ids, offsets and trace revisions.
let lifetime = connectionSignal()
let generation = 0
export function trajectoryConnectionId(): number {
  const current = connectionSignal()
  if (lifetime !== current) {
    lifetime = current
    generation++
  }
  return generation
}

type PendingRead<T> = {
  controller: AbortController
  readers: number
  promise: Promise<T>
}

/** Each view owns its subscription. The last reader releases the transport. */
export function createTrajectoryReader<T>() {
  const pending = new Map<string, PendingRead<T>>()
  return {
    async read(key: string, signal: AbortSignal, load: (signal: AbortSignal) => Promise<T>): Promise<T> {
      signal.throwIfAborted()
      let request = pending.get(key)
      if (!request) {
        const controller = new AbortController()
        const promise = load(controller.signal).finally(() => {
          if (pending.get(key)?.controller === controller) pending.delete(key)
        })
        request = { controller, promise, readers: 0 }
        pending.set(key, request)
      }
      const shared = request
      shared.readers++
      const release = () => {
        if (--shared.readers === 0 && pending.get(key) === shared) {
          pending.delete(key)
          shared.controller.abort()
        }
      }
      signal.addEventListener('abort', release, { once: true })
      try {
        const result = await shared.promise
        shared.controller.signal.throwIfAborted()
        signal.throwIfAborted()
        return result
      } finally {
        signal.removeEventListener('abort', release)
        if (!signal.aborted) release()
      }
    },
    clear() {
      for (const request of pending.values()) request.controller.abort()
      pending.clear()
    },
  }
}
