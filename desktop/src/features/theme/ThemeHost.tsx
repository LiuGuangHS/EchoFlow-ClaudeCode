import { useEffect, useRef, useState } from 'react'
import { getBaseUrl } from '@/api/client'
import { initializeDesktopServerUrl, whenDesktopServerReady } from '@/lib/desktopRuntime'
import { ThemeRuntime } from './ThemeRuntime'

export function ThemeHost({ standalone = false }: { standalone?: boolean }) {
  const generation = useRef(0)
  const [connection, setConnection] = useState<{ hostId: string; connectionId: number; standalone: boolean } | null>(null)
  useEffect(() => {
    let stopped = false
    let address: string | undefined
    let timer: number | undefined
    function sync(reconnected = false) {
      const current = getBaseUrl()
      if (stopped || (!reconnected && current === address)) return
      address = current
      const url = new URL(current)
      const hostId = url.origin + url.pathname.replace(/\/$/, '')
      setConnection({ hostId, connectionId: ++generation.current, standalone })
    }
    const checkAddress = () => sync()
    const reconnect = () => sync(true)
    async function start() {
      // The workspace shell performs bootstrap. A standalone trace has no shell.
      if (standalone) {
        // Skip a discarded StrictMode mount before it starts network work.
        await Promise.resolve()
        if (stopped) return
        await initializeDesktopServerUrl()
      } else await whenDesktopServerReady()
      if (stopped) return
      sync()
      window.addEventListener('focus', checkAddress)
      window.addEventListener('online', reconnect)
      // The existing API client can replace its base URL on GET recovery
      // without a render or a host notification. This only reads local state.
      timer = window.setInterval(checkAddress, 1000)
    }
    void start().catch(() => {
      if (!stopped) setConnection(null)
    })
    return () => {
      stopped = true
      window.clearInterval(timer)
      window.removeEventListener('focus', checkAddress)
      window.removeEventListener('online', reconnect)
    }
  }, [standalone])
  const active = connection?.standalone === standalone ? connection : null
  return <ThemeRuntime hostId={active?.hostId ?? null} connectionId={active?.connectionId ?? null} />
}
