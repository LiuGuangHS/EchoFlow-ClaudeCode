/** Only these fields are shared by paired desktops. Local runtime authority is never negotiated. */
export const REMOTE_HOST_PROTOCOL = 1
export const REMOTE_HOST_HEADER = 'X-EchoFlow-Host'
export const REMOTE_PROTOCOL_HEADER = 'X-EchoFlow-Protocol'

/** Device lifetimes can exceed the maximum delay of a Node timer. */
export function watchRemoteExpiry(expiresAt: number, expire: () => void) {
  let timer: ReturnType<typeof setTimeout>
  const schedule = () => {
    timer = setTimeout(() => {
      if (Date.now() >= expiresAt) expire()
      else schedule()
    }, Math.max(0, Math.min(expiresAt - Date.now(), 2_147_483_647)))
    timer.unref?.()
  }
  schedule()
  return () => clearTimeout(timer)
}

export type RemoteHostGrant = 'login' | 'im' | 'extensions'
export type RemoteLoginProvider = 'claude' | 'openai' | 'grok' | 'deepseek'
export type RemoteHostHello = {
  protocol: typeof REMOTE_HOST_PROTOCOL
  hostId: string
  deviceId: string
  expiresAt: number
  version: string
  platform: string
  directory: string
  capabilities: {
    projects: boolean
    git: boolean
    browser: boolean
    settings: boolean
    login: boolean
    im: boolean
    extensions: boolean
    localRuntimeControl: false
  }
  diagnostics: {
    headless: boolean
    systemBrowser: boolean
    chineseFonts: 'available' | 'missing' | 'unknown'
  }
}
export type RemoteSyncEntry = {
  kind: 'settings' | 'provider' | 'skill' | 'mcp'
  name: string
  data: unknown
}
export type RemoteSyncStatus = 'ready' | 'conflict' | 'unsupported' | 'added' | 'failed'
export type RemoteWorkspaceItem = {
  sessionId: string
  title: string
  directory: string
  engine: string | null
  model: string | null
  branch: string | null
  headSha: string | null
  changedFiles: number | null
}
export const REMOTE_IM_PROTOCOL = 'echoflow.remote-im/1'
