import {
  createContext,
  useContext,
  useEffect,
  useState,
  type PropsWithChildren,
} from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { AppState, Platform } from 'react-native'
import { screenAwake, requestNativeLock, requestScreenLock } from '../core/screenAwake'
import {
  migratePreferences,
  PreferencesRepository,
  type Preferences,
  type PreferencesPatch,
} from './preferences'

const repository = new PreferencesRepository(AsyncStorage)
const Context = createContext<{
  preferences: Preferences
  ready: boolean
  error: string
  awakeIssue: string
  update(patch: PreferencesPatch): Promise<void>
} | null>(null)
export function PreferencesProvider({ children }: PropsWithChildren) {
  const [preferences, setPreferences] = useState(() => migratePreferences(null))
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [awakeIssue, setAwakeIssue] = useState('')
  useEffect(() => {
    if (!ready || !preferences.keepAwake) return
    const web = Platform.OS === 'web'
    const update = screenAwake(web ? requestScreenLock : requestNativeLock, setAwakeIssue)
    if (web) {
      const sync = () => update(document.visibilityState === 'visible')
      const hide = () => update(false)
      document.addEventListener('visibilitychange', sync)
      window.addEventListener('pagehide', hide)
      window.addEventListener('pageshow', sync)
      sync()
      return () => {
        document.removeEventListener('visibilitychange', sync)
        window.removeEventListener('pagehide', hide)
        window.removeEventListener('pageshow', sync)
        hide()
      }
    }
    const listener = AppState.addEventListener('change', state => update(state === 'active'))
    update(AppState.currentState === 'active')
    return () => {
      listener.remove()
      update(false)
    }
  }, [ready, preferences.keepAwake])
  useEffect(() => {
    repository
      .load()
      .then((value) => {
        setPreferences(value)
        setReady(true)
      })
      .catch((e) => setError(e.message))
  }, [])
  return (
    <Context.Provider
      value={{
        preferences,
        ready,
        error,
        awakeIssue: preferences.keepAwake ? awakeIssue : '',
        update: async (patch) => {
          if (!ready || error) throw new Error(error || '手机设置尚未读取完成')
          setPreferences(await repository.update(patch))
        },
      }}
    >
      {children}
    </Context.Provider>
  )
}
export function usePreferences() {
  const value = useContext(Context)
  if (!value) throw new Error('PreferencesProvider is missing')
  return value
}
