import { api } from './client'
import type { MemoryFile, MemoryFileDetail, MemoryProject } from '../types/memory'

// Older servers only send updatedAt and bytes.
export type MemoryFileSnapshot = MemoryFileDetail & { revision?: string }

export const memoryApi = {
  listProjects: (cwd?: string) => {
    const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''
    return api.get<{ projects: MemoryProject[] }>(`/api/memory/projects${query}`)
  },

  listFiles: (projectId: string) => {
    const query = new URLSearchParams({ projectId })
    return api.get<{ files: MemoryFile[] }>(`/api/memory/files?${query.toString()}`)
  },

  readFile: (projectId: string, path: string) => {
    const query = new URLSearchParams({ projectId, path })
    return api.get<{ file: MemoryFileSnapshot }>(`/api/memory/file?${query.toString()}`)
  },

  saveFile: (input: {
    projectId: string
    path: string
    content: string
    expectedUpdatedAt?: string
    expectedBytes?: number
    expectedRevision?: string
    createOnly?: boolean
  }) =>
    api.put<{ ok: true; file: Omit<MemoryFileSnapshot, 'content'> }>('/api/memory/file', input),
}
