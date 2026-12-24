import { useEffect, useMemo } from 'react'
import { AppState } from 'react-native'
import { router } from 'expo-router'
import type { ApiClient } from '../../core/client'
import { createToolImageLoader } from '../../core/toolImages'

/** Share downloads only within the same authenticated connection and transcript. */
export function useSessionImages(client: ApiClient | null, id: string, workDir?: string | null) {
  const loader = useMemo(() => client ? createToolImageLoader(client, id) : null, [client, id])
  useEffect(() => {
    if (!loader) return
    const memory = AppState.addEventListener('memoryWarning', () => loader.clear())
    return () => {
      memory.remove()
      loader.clear()
    }
  }, [loader])
  return useMemo(() => client && loader ? {
    ...loader,
    workDir,
    openFile(path: string) {
      router.push({ pathname: '/file', params: { id, host: client.host.id, path } })
    },
  } : null, [id, client, loader, workDir])
}
