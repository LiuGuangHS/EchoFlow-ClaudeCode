import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { addressNotice, recoverHostAddress } from './hostAddress'
import { HostRepository, type Storage } from './storage'
import { notificationData } from '../core/notifications'
import type { FetchAdapter } from '../core/client'

const host = { id: 'laptop', auth: 'remote' as const, name: 'fixture', url: 'https://old.example.test' }
const now = 1800000000000
const packet = { hostId: host.id, eventType: 'host_address', addressProof: 'A'.repeat(64) }
const signed = { hostId: host.id, url: 'https://new.example.test', issuedAt: now - 100 }
function memory(): Storage {
  const items = new Map<string, string>()
  return {
    getItem: async key => items.get(key) ?? null,
    setItem: async (key, value) => { items.set(key, value) },
    removeItem: async key => { items.delete(key) },
  }
}

test('APNs and Expo address data must carry an opaque proof, never a plain URL', () => {
  expect(addressNotice(notificationData({ identifier: 'one', content: { data: {} },
    trigger: { type: 'push', payload: packet } }))).toEqual({ hostId: host.id, addressProof: packet.addressProof })
  expect(addressNotice({ ...packet, addressProof: signed.url })).toBeUndefined()
  expect(addressNotice({ ...packet, eventType: 'decision' })).toBeUndefined()
})

test('unverified, expired, local, foreign, superseded and cancelled addresses cannot contact a candidate', async () => {
  const repository = new HostRepository(memory(), memory())
  await repository.add(host, 'native_fixture')
  const requests: string[] = []
  const fetch: FetchAdapter = async (url, init) => {
    requests.push(url)
    expect(init.headers.Authorization).toBe('Bearer native_fixture')
    expect(init.headers.Origin).toBe(signed.url)
    expect(init.credentials).toBe('omit')
    expect(init.redirect).toBe('error')
    return { url, ok: true, status: 200, redirected: false, text: async () => '{"authenticated":true}' }
  }
  for (const patch of [{ hostId: 'other' }, { url: 'https://127.0.0.1' }, { url: 'http://other.test' },
    { url: 'https://new.example.test/sessions' }, { issuedAt: now - 310000 }, { issuedAt: now + 31000 }]) {
    await recoverHostAddress(host, packet, repository, fetch, { open: async () => ({ ...signed, ...patch }), now: () => now })
      .catch(() => undefined)
  }
  const valid = { open: async () => signed, now: () => now }
  await recoverHostAddress(host, packet, repository, fetch, { ...valid, signal: AbortSignal.abort() })
  await recoverHostAddress({ ...host, addressUpdatedAt: now }, packet, repository, fetch, valid)
  expect(requests).toEqual([])
  const result = await recoverHostAddress(host, packet, repository, fetch, valid)
  expect(result?.hosts[0]?.url).toBe(signed.url)
  expect(requests).toEqual([signed.url + '/api/public-access/session'])
})

test('a newer signed address supersedes an outstanding probe and an old notification cannot probe again', async () => {
  const repository = new HostRepository(memory(), memory())
  await repository.add(host, 'native_fixture')
  const requests: string[] = []
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const fetch: FetchAdapter = async url => {
    requests.push(url)
    started.resolve()
    if (requests.length === 1) await gate.promise
    return { url, ok: true, redirected: false, status: 200, text: async () => '{"authenticated":true}' }
  }
  const run = (url: string, issuedAt: number) => recoverHostAddress(host, packet, repository, fetch, {
    open: async () => ({ ...signed, url, issuedAt }), now: () => now,
  })
  const first = run('https://first.test', now - 30)
  await started.promise
  const last = run('https://latest.test', now)
  const stale = run('https://older.test', now - 20)
  await Bun.sleep(0)
  const during = [...requests]
  gate.resolve()
  const results = await Promise.all([first, last, stale])
  expect(during).toHaveLength(1)
  expect(results[0]).toBeUndefined()
  expect(results[1]?.hosts[0]?.url).toBe('https://latest.test')
  expect(results[2]).toBeUndefined()
  await run('https://old.test', now - 10)
  expect(requests.map(value => new URL(value).hostname)).toEqual(['first.test', 'latest.test'])
})

test('a revoked, malformed or redirected session never changes the saved computer', async () => {
  const repository = new HostRepository(memory(), memory())
  await repository.add(host, 'native_fixture')
  for (const [redirected, authenticated] of [[false, false], [false, 'false'], [true, true]] as const) {
    await expect(recoverHostAddress(host, packet, repository, async url => ({
      url, redirected, status: 200, ok: true, text: async () => JSON.stringify({ authenticated }),
    }), { open: async () => signed, now: () => now })).rejects.toThrow()
    expect((await repository.load()).hosts).toEqual([host])
  }
})

test('the Expo AES adapter authenticates a Node-produced device envelope and rejects modified bytes or another credential', () => {
  execFileSync(process.execPath, ['--no-env-file', '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { createHash, createCipheriv, randomBytes } from 'node:crypto'
    const sha = value => createHash('sha256').update(value).digest('hex')
    const credential = 'native_fixture'
    const key = Buffer.from(sha('EchoFlow/mobile/host_address/v1:' + sha(credential)), 'hex')
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const address = ${JSON.stringify(signed)}
    const bytes = Buffer.concat([iv, cipher.update(JSON.stringify(address)), cipher.final(), cipher.getAuthTag()])
    mock.module('expo-crypto', () => ({
      CryptoDigestAlgorithm: { SHA256: 'sha256' },
      digestStringAsync: async (_, input) => sha(input),
      AESEncryptionKey: { import: (value, encoding) => crypto.subtle.importKey('raw', Buffer.from(value, encoding), 'AES-GCM', false, ['decrypt']) },
      AESSealedData: { fromCombined: input => Buffer.from(input, 'base64') },
      aesDecryptAsync: async (packet, deviceKey) => new Uint8Array(await crypto.subtle.decrypt({
        name: 'AES-GCM', iv: packet.subarray(0, 12),
      }, deviceKey, packet.subarray(12))),
    }))
    const { openAddressProof } = await import(${JSON.stringify(import.meta.resolve('./hostAddress'))})
    const proof = bytes.toString('base64')
    assert.deepEqual(await openAddressProof(proof, credential), address)
    await assert.rejects(openAddressProof(proof, 'native_other'))
    bytes[12] ^= 1
    await assert.rejects(openAddressProof(bytes.toString('base64'), credential))
  `], { stdio: ['ignore', 'pipe', 'inherit'] })
})
