import { expect, test } from 'bun:test'
import { createHistoryCache } from './historyCache'

const page = (id: string) => ({ messages: [{ id, type: 'user' as const, content: id, timestamp: '' }] })

test('forgetting or reopening a conversation rejects its former writer', () => {
  const cache = createHistoryCache()
  const old = cache.store('h', 's')
  old.write(page('first'))
  const active = cache.store('h', 's')
  expect(active.read()).toEqual(page('first'))
  active.write(page('latest'))
  old.write(page('stale'))
  expect(active.read()).toEqual(page('latest'))
  cache.forget('h', 's')
  active.write(page('late'))
  expect(cache.store('h', 's').read()).toBeUndefined()
})

test('host removal and memory pressure release recoverable histories only', () => {
  const cache = createHistoryCache(2)
  const a = cache.store('a', 'same')
  const b = cache.store('b', 'same')
  a.write(page('a'))
  b.write(page('b'))
  cache.forgetHost('a')
  a.write(page('late'))
  expect(a.read()).toBeUndefined()
  expect(b.read()).toEqual(page('b'))
  cache.clear()
  expect(b.read()).toBeUndefined()
  b.write(page('restored'))
  expect(b.read()).toEqual(page('restored'))
})
