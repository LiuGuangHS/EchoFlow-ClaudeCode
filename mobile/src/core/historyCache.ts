import type { HistoryStore } from './sessionTransport'
import type { HistoryPage } from './types'

/**
 * 最近打开过的几段会话的历史，只存在内存里。返回会话时先显示上次读到的内容
 * （包括往前翻过的页），再由传输层和电脑对齐，不用从最新一页重新翻起。
 */
export function createHistoryCache(limit = 6) {
  const pages = new Map<string, { owner: symbol; page?: HistoryPage }>()
  return {
    store(hostId: string, sessionId: string): HistoryStore {
      const key = `${hostId}\n${sessionId}`
      const owner = Symbol()
      const touch = (page?: HistoryPage) => {
        pages.delete(key)
        pages.set(key, { owner, page })
        for (const oldest of pages.keys()) {
          if (pages.size <= limit) break
          pages.delete(oldest)
        }
      }
      touch(pages.get(key)?.page)
      return {
        read() {
          const current = pages.get(key)
          if (current?.owner !== owner) return
          touch(current.page)
          return current.page
        },
        write(page) {
          if (pages.get(key)?.owner === owner) touch(page)
        },
      }
    },
    clear() {
      for (const entry of pages.values()) entry.page = undefined
    },
    forgetHost(hostId: string) {
      for (const key of pages.keys()) if (key.startsWith(hostId + '\n')) pages.delete(key)
    },
    forget(hostId: string, sessionId: string) {
      pages.delete(`${hostId}\n${sessionId}`)
    },
  }
}

export const sessionHistory = createHistoryCache()
