import { connectionSignal, subscribeConnection } from '@/api/connectionLifetime'
import { getDesktopHost } from '@/lib/desktopHost'
import { useTabStore } from '@/stores/tabStore'
import { onCompletion } from './desktopNotifications'
import { useWorkbenchPreferences } from '@/stores/workbenchPreferences'

let context: AudioContext | undefined
let lastChime = -Infinity

async function readyAudio() {
  if (!context || context.state === 'closed') context = new AudioContext()
  const audio = context
  if (audio.state !== 'running') {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([audio.resume(), new Promise(resolve => { timer = setTimeout(resolve, 600) })])
    } finally {
      clearTimeout(timer)
    }
  }
  return audio.state === 'running' ? audio : null
}

export async function playCompletionSound(preview = false) {
  if (!preview && (!useWorkbenchPreferences.getState().completionSound || performance.now() - lastChime < 1500)) return
  if (!preview) lastChime = performance.now()
  const lifetime = connectionSignal()
  try {
    const audio = await readyAudio()
    if (lifetime.aborted || !audio || (!preview && !useWorkbenchPreferences.getState().completionSound)) return
    for (const [index, frequency] of [659, 880].entries()) {
      const at = audio.currentTime + index * 0.1
      const tone = audio.createOscillator()
      const level = audio.createGain()
      tone.type = 'sine'
      tone.frequency.value = frequency
      level.gain.setValueAtTime(0.0001, at)
      level.gain.exponentialRampToValueAtTime(0.06, at + 0.012)
      level.gain.exponentialRampToValueAtTime(0.0001, at + 0.27)
      tone.connect(level)
      level.connect(audio.destination)
      tone.start(at)
      tone.stop(at + 0.29)
    }
  } catch {
    // Some WebViews disallow playback before a local gesture.
  }
}

export function installCompletionFeedback() {
  const { notifications } = getDesktopHost()
  const unread = new Set<string>()
  let count = -1
  function sync() {
    const { tabs, activeTabId } = useTabStore.getState()
    for (const id of unread) {
      if (!tabs.some(tab => tab.sessionId === id) ||
          (id === activeTabId && document.visibilityState === 'visible' && document.hasFocus())) unread.delete(id)
    }
    if (count !== unread.size) {
      count = unread.size
      void notifications?.setBadgeCount?.(count).catch(() => {})
    }
  }
  function prime() {
    if (useWorkbenchPreferences.getState().completionSound && context?.state !== 'running') void readyAudio().catch(() => {})
  }
  const seen = new Set<string>()
  const unsubscribe = onCompletion((id, key) => {
    if (seen.has(key)) return
    seen.add(key)
    if (seen.size > 1024) seen.delete(seen.values().next().value!)
    unread.add(id)
    void playCompletionSound()
    sync()
  })
  const reset = subscribeConnection(() => {
    unread.clear()
    seen.clear()
    sync()
  })
  const tabs = useTabStore.subscribe(sync)
  window.addEventListener('focus', sync)
  window.addEventListener('pointerdown', prime)
  window.addEventListener('keydown', prime)
  document.addEventListener('visibilitychange', sync)
  sync()
  return () => {
    unsubscribe()
    reset()
    tabs()
    window.removeEventListener('focus', sync)
    window.removeEventListener('pointerdown', prime)
    window.removeEventListener('keydown', prime)
    document.removeEventListener('visibilitychange', sync)
    unread.clear()
    sync()
    void context?.close().catch(() => {})
    context = undefined
    lastChime = -Infinity
  }
}
