import { expect, test } from 'bun:test'
import { createPromptOptimizeControl } from './promptOptimize.js'
import type { CacheSafeParams } from '../utils/forkedAgent.js'

const request = () => ({ subtype: 'optimize_prompt', request_id: crypto.randomUUID(), prompt: 'revise' })

test.each(['cancel', 'timeout', 'close'])('a pending context snapshot can stop before any model request (%s)', async reason => {
  const snapshot = Promise.withResolvers<CacheSafeParams>()
  let reads = 0
  const stream = createPromptOptimizeControl(async () => {
    reads++
    if (reads > 1) throw new Error('second snapshot')
    return snapshot.promise
  }, reason === 'timeout' ? 20 : 1000)
  const first = request()
  const pending = stream.handle(first).catch(error => error)
  const other = request()
  await expect(stream.handle(other)).rejects.toThrow('already running')
  expect(await stream.handle({ subtype: 'cancel_optimize_prompt', request_id: other.request_id })).toEqual({ cancelled: false })
  if (reason === 'cancel') {
    expect(await stream.handle({ subtype: 'cancel_optimize_prompt', request_id: first.request_id })).toEqual({ cancelled: true })
  } else if (reason === 'close') {
    stream.close()
  }
  const expected = { cancel: 'cancelled', timeout: 'timed out', close: 'closed' }[reason]
  expect((await pending).message).toContain(expected)
  snapshot.resolve({} as CacheSafeParams)
  await expect(stream.handle(first)).rejects.toThrow('already handled')
  await expect(stream.handle(other)).rejects.toThrow('already handled')
  expect(reads).toBe(1)
  if (reason !== 'close') await expect(stream.handle(request())).rejects.toThrow('second snapshot')
})
