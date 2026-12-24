import { create } from 'zustand'

type WorkbenchPreferences = {
  sidebarPosition: 'left' | 'right'
  activityDisplay: 'compact' | 'detailed'
  completionSound: boolean
}

const keys = {
  sidebarPosition: 'echoflow-sidebar-position',
  activityDisplay: 'echoflow-activity-display',
  completionSound: 'echoflow-completion-sound',
}

function read(key: keyof WorkbenchPreferences) {
  try {
    return localStorage.getItem(keys[key])
  } catch {
    return null
  }
}

function load(): WorkbenchPreferences {
  return {
    sidebarPosition: read('sidebarPosition') === 'right' ? 'right' : 'left',
    activityDisplay: read('activityDisplay') === 'detailed' ? 'detailed' : 'compact',
    completionSound: read('completionSound') === 'true',
  }
}

export const useWorkbenchPreferences = create<WorkbenchPreferences>(() => load())

export function setWorkbenchPreference<K extends keyof WorkbenchPreferences>(key: K, value: WorkbenchPreferences[K]) {
  useWorkbenchPreferences.setState({ [key]: value })
  try {
    localStorage.setItem(keys[key], String(value))
  } catch {
    // A browser can deny storage while allowing a per-window preference.
  }
}

export function watchWorkbenchPreferences() {
  const sync = (event: StorageEvent) => {
    if (event.key === null || Object.values(keys).includes(event.key)) useWorkbenchPreferences.setState(load())
  }
  window.addEventListener('storage', sync)
  return () => window.removeEventListener('storage', sync)
}
