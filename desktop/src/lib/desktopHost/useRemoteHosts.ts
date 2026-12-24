import { useCallback, useEffect, useRef, useState } from 'react'
import { getDesktopHost } from './index'
import type { RemoteConnection, RemoteError, RemoteHostRequest } from './remoteHosts'

export const remoteErrors = {
  expired: 'remoteHost.expired', offline: 'remoteHost.offline', incompatible: 'remoteHost.incompatible',
  storage: 'remoteHost.storage', loginUnknown: 'echoflowApiOfficialLogin.signInUnknown', failed: 'publicAccess.genericError',
} as const

export function useRemoteHosts() {
  const bridge = getDesktopHost().remoteHosts
  const [connection, setConnection] = useState<RemoteConnection>()
  const [error, setError] = useState<RemoteError>()
  const latest = useRef<RemoteConnection | undefined>(undefined)
  const receive = useCallback((next: RemoteConnection) => {
    const previous = latest.current
    if (previous && (previous.generation > next.generation ||
        (previous.generation === next.generation && previous.revision > next.revision))) return false
    if (previous?.generation !== next.generation) setError(undefined)
    latest.current = next
    setConnection(next)
    return true
  }, [])
  useEffect(() => {
    if (!bridge) return
    let active = true
    const changed = (next: RemoteConnection) => { if (active) receive(next) }
    const subscription = bridge.onChange(changed)
    void subscription.then(async () => {
      if (active) changed((await bridge.request({ action: 'status' })).connection)
    }).catch(() => { if (active && !latest.current) setError('storage') })
    return () => {
      active = false
      void subscription.then(unsubscribe => unsubscribe()).catch(() => {})
    }
  }, [bridge, receive])

  const send = useCallback(async (command: RemoteHostRequest) => {
    if (!bridge) return
    const generation = 'generation' in command ? command.generation : latest.current?.generation
    setError(undefined)
    try {
      const result = await bridge.request(command)
      // IPC returns the latest snapshot even for a rejected command from an older host.
      if (!receive(result.connection) || generation !== result.connection.generation) return
      if (result.error) setError(result.error)
      else return result
    } catch { if (latest.current?.generation === generation) setError('failed') }
  }, [bridge, receive])
  return { bridge, connection, send, error: error ?? connection?.error }
}
