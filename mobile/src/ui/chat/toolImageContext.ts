import { createContext } from 'react'
import type { ToolImageLoader } from '../../core/toolImages'

/** The chat page provides the loader of the host it is connected to. */
export const ToolImageLoaderContext = createContext<(ToolImageLoader & {
  /** 当前会话 id，Markdown 本地图片用它拼出会话级 media-image 地址。 */
  sessionId?: string
  workDir?: string | null
  openFile(path: string): void
}) | null>(null)
