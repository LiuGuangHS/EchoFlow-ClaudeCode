import { useCallback, useEffect, useMemo, useState } from 'react'
import { AppState } from 'react-native'
import { router } from 'expo-router'
import type { ApiClient } from '../../core/client'
import { createToolImageLoader, type ToolImageLoader } from '../../core/toolImages'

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
    sessionId: id,
    workDir,
    openFile(path: string) {
      router.push({ pathname: '/file', params: { id, host: client.host.id, path } })
    },
  } : null, [id, client, loader, workDir])
}

/**
 * Loader for child transcripts (subagent / team member runs): resolve the
 * transcript's own workspace once per host/session/member focus, then bind
 * relative images to it. Never reuse the leader's workspace for another cwd.
 */
export function useRunImages(
  client: ApiClient | null,
  id: string,
  member?: { sessionId?: string; cwd?: string } | null,
) {
  const targetSessionId = member?.sessionId || id
  const memberCwd = member?.cwd
  const loader = useMemo(
    () => (client ? createToolImageLoader(client, targetSessionId) : null),
    [client, targetSessionId],
  )
  const [workspace, setWorkspace] = useState<{ key: string; workDir: string } | null>(null)
  const workspaceKey = `${client?.host.id ?? ''}\n${targetSessionId}\n${memberCwd ?? ''}`

  useEffect(() => {
    if (!client) return
    const controller = new AbortController()
    client
      .get<{ workDir?: string | null }>(`/api/sessions/${encodeURIComponent(targetSessionId)}/summary`, {
        signal: controller.signal,
      })
      .then(summary => {
        const dir = summary?.workDir
        if (controller.signal.aborted || !dir) return
        if (memberCwd && dir !== memberCwd) return
        setWorkspace({ key: workspaceKey, workDir: dir })
      })
      .catch(() => {})
    return () => {
      controller.abort()
    }
  }, [client, targetSessionId, memberCwd, workspaceKey])

  useEffect(() => {
    if (!loader) return
    return () => loader.clear()
  }, [loader])

  const workDir = workspace?.key === workspaceKey ? workspace.workDir : undefined
  const load = useCallback(
    (image: Parameters<ToolImageLoader['load']>[0], variant: Parameters<ToolImageLoader['load']>[1]) => {
      if (!loader) return Promise.reject(new Error('图片加载器未就绪'))
      return loader.load(image, variant)
    },
    [loader],
  )

  return useMemo(() => {
    if (!client || !loader || !workDir) return null
    return {
      sessionId: targetSessionId,
      clear: loader.clear,
      peek: loader.peek,
      load,
      workDir,
      openFile(path: string) {
        router.push({ pathname: '/file', params: { id: targetSessionId, host: client.host.id, path } })
      },
    }
  }, [client, loader, load, workDir, targetSessionId])
}
