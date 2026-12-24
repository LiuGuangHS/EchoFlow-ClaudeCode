import { api } from './client'
import { parseThemeSnapshot, type ThemeManifest } from '../../../src/server/services/themeSchema'

export * from '../../../src/server/services/themeSchema'

export type ThemeMutation =
  | { action: 'save'; theme: ThemeManifest; apply: boolean; targetId?: string; expectedRevision?: number }
  | { action: 'apply'; id: string | null; expectedRevision: number }
  | { action: 'delete'; id: string; expectedRevision: number }

export const themesApi = {
  async load(signal: AbortSignal) {
    return parseThemeSnapshot(await api.get('/api/themes', { signal }))
  },
  async update({ action, ...body }: ThemeMutation, signal: AbortSignal) {
    return parseThemeSnapshot(await api.post('/api/themes/' + action, body, { signal }))
  },
}
