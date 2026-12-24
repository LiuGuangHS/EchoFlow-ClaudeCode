/** Stop waiting even when a provider or a registered callback ignores abort.
 * The operation still receives the same signal and its late rejection is observed. */
export async function awaitHookResult<T>(
  signal: AbortSignal,
  run: () => T | PromiseLike<T>,
): Promise<T> {
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers<never>()
  const onAbort = () => cancelled.reject(signal.reason)
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const work = Promise.resolve().then(() => {
      signal.throwIfAborted()
      return run()
    })
    const result = await Promise.race([work, cancelled.promise])
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
