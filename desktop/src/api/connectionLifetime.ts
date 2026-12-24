// A URL can change back before a slow request resolves. The old lifetime
// stays aborted even if the address and session ID are identical again.
let current = new AbortController()
const listeners = new Set<() => void>()

export function connectionSignal() {
  return current.signal
}

export function endConnection() {
  const previous = current
  current = new AbortController()
  previous.abort()
  for (const listener of listeners) listener()
}

export function subscribeConnection(onChange: () => void) {
  listeners.add(onChange)
  return () => { listeners.delete(onChange) }
}
