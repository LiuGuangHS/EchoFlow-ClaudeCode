import { useSettingsStore } from '@/stores/settingsStore'
import { useThemeStore } from '@/stores/themeStore'
import { useUIStore } from '@/stores/uiStore'
import type { ThemeMode } from '@/types/settings'

export function useTheme() {
  const theme = useUIStore(state => state.theme)
  const custom = useThemeStore(state => state.preview || !!state.snapshot?.activeId)
  const customName = useThemeStore(state => state.preview ? state.draft?.name
    : state.snapshot?.themes.find(entry => entry.id === state.snapshot?.activeId)?.manifest.name)
  const pending = useThemeStore(state => state.saving)

  async function manual(select: () => void) {
    const state = useThemeStore.getState()
    if (state.saving) return
    if (state.hostId && (state.preview || !state.snapshot || state.snapshot.activeId)) {
      if (!await state.apply(null)) return
      const current = useThemeStore.getState()
      if (current.hostId !== state.hostId || current.connectionId !== state.connectionId) return
    }
    select()
  }

  function setTheme(value: ThemeMode, follow?: boolean) {
    return manual(() => {
      const settings = useSettingsStore.getState()
      if (follow === undefined) void settings.setTheme(value)
      else void settings.setTheme(value, follow)
    })
  }

  return {
    theme, custom, customName, pending, setTheme,
    setFollowSystemTheme: (value: boolean) => manual(() => useUIStore.getState().setFollowSystemTheme(value)),
  }
}
