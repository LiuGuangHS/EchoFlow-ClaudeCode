type Release = () => Promise<void>
type Acquire = (onRelease: () => void) => Promise<Release>

/** Each acquisition owns its release, including requests that finish after a lock or a preference change. */
export function screenAwake(acquire: Acquire, report: (issue: string) => void) {
  let current: { release?: Release } | undefined
  return (visible: boolean) => {
    if (!visible) {
      const previous = current
      current = undefined
      void previous?.release?.().catch(() => {})
      return
    }
    if (current) return
    const attempt: { release?: Release } = {}
    current = attempt
    const lost = () => {
      if (attempt !== current) return
      current = undefined
      report('系统已释放屏幕常亮。回到前台时会重新申请。')
    }
    void acquire(lost).then(release => {
      if (current !== attempt) {
        void release().catch(() => {})
        return
      }
      attempt.release = release
      report('')
    }, () => {
      if (current !== attempt) return
      current = undefined
      report('当前设备或浏览器未允许屏幕常亮。')
    })
  }
}

export async function requestScreenLock(onRelease: () => void) {
  const lock = await navigator.wakeLock.request('screen')
  if (lock.released) throw new Error('Wake lock already released')
  lock.addEventListener('release', onRelease)
  return async () => {
    lock.removeEventListener('release', onRelease)
    if (!lock.released) await lock.release()
  }
}

let nextTag = 0
export async function requestNativeLock() {
  const awake = await import('expo-keep-awake')
  if (!await awake.isAvailableAsync()) throw new Error('Keep awake unavailable')
  const tag = 'EchoFlow.screen.' + ++nextTag
  await awake.activateKeepAwakeAsync(tag)
  return () => awake.deactivateKeepAwake(tag)
}
