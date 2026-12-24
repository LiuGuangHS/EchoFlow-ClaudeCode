// @vitest-environment node
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AntigravityCli } from './antigravityCli'
import { antigravityBridge, antigravityCommandEnv } from './antigravityNetwork'

it('keeps explicit per-protocol proxies ahead of implicit system resolution', () => {
  const env = { all_proxy: 'socks5h://127.0.0.1:1080', HTTPS_PROXY: 'http://127.0.0.1:3128' }
  expect(antigravityBridge(env, async () => 'DIRECT')).toBeUndefined()
  expect(antigravityCommandEnv(env)).toMatchObject({
    HTTP_PROXY: 'socks5://127.0.0.1:1080', http_proxy: 'socks5://127.0.0.1:1080',
    HTTPS_PROXY: env.HTTPS_PROXY, https_proxy: env.HTTPS_PROXY,
  })
  expect(env.all_proxy).toBe('socks5h://127.0.0.1:1080')
})

it('rejects an invalid or failed desktop bridge instead of sending requests directly', () => {
  expect(() => antigravityCommandEnv({ ECHOFLOW_SYSTEM_PROXY_ERROR: 'failed' })).toThrow()
  for (const bridge of ['http://proxy.invalid:81', 'http://127.0.0.1:80/path', 'http://test@127.0.0.1:8123']) {
    expect(() => antigravityCommandEnv({ ECHOFLOW_SYSTEM_PROXY_URL: bridge })).toThrow()
  }
})

// Exercise a real child using the managed bridge after the browser has opened.
// The remote hostname is carried inside SOCKS and must never be resolved here.
const executable = String.raw`#!/usr/bin/env node
const net = require('node:net')
const fs = require('node:fs')
const readline = require('node:readline')
const lines = readline.createInterface({ input: process.stdin })
if (process.argv[3] === '--login') {
  console.log('https://accounts.google.com/o/oauth2/auth?redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=test')
  lines.once('line', () => {
    const url = new URL(process.env.HTTPS_PROXY)
    if (url.hostname !== '127.0.0.1') process.exit(1)
    fs.writeFileSync(__dirname + '/port', url.port)
    const socket = net.connect(Number(url.port), url.hostname)
    socket.write('CONNECT agy.invalid:443 HTTP/1.1\r\nHost: agy.invalid:443\r\n\r\n')
    let received = ''
    socket.on('data', bytes => {
      received += bytes.toString()
      if (received.endsWith('\r\n\r\n') && received.startsWith('HTTP/1.1 200')) socket.write('echo-test')
      if (received.endsWith('echo-test')) process.exit(0)
    })
  })
} else {
  lines.on('line', line => {
    const { id, method } = JSON.parse(line)
    const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} } : { sessionId: 'fixture' }
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
}
`

it.skipIf(process.platform === 'win32').each(['complete', 'fragmented'])('tunnels login through a %s SOCKS5 reply and closes the bridge after verification', async framing => {
  const directory = mkdtempSync(join(tmpdir(), 'agy-route-'))
  const binary = join(directory, 'agy')
  const sockets = new Set<Socket>()
  const packets: Buffer[] = []
  const proxy = createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.once('data', greeting => {
      packets.push(Buffer.from(greeting))
      socket.write(Buffer.from([5, 0]))
      socket.once('data', request => {
        packets.push(Buffer.from(request))
        const reply = Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 1, 187])
        if (framing === 'fragmented') {
          socket.write(reply.subarray(0, 4))
          setTimeout(() => socket.write(reply.subarray(4)), 20)
        } else {
          socket.write(reply)
        }
        socket.pipe(socket)
      })
    })
  })
  const resolve = vi.fn(async () => {
    const address = proxy.address()
    if (!address || typeof address === 'string') throw new Error('Missing proxy address')
    return 'SOCKS5 127.0.0.1:' + address.port
  })
  const cli = new AntigravityCli({
    appVersion: '0.9.0', env: { HOME: directory, PATH: process.env.PATH }, timeoutMs: 2000,
    resolveSystemProxy: resolve, resolveExecutable: () => binary, openExternal: vi.fn(async () => {}),
    fetchManifest: vi.fn(),
  })
  try {
    writeFileSync(binary, executable, { mode: 0o700 })
    proxy.listen(0, '127.0.0.1')
    await once(proxy, 'listening')
    const attemptId = 'tunnel'
    expect(await cli.run({ action: 'login', attemptId })).toMatchObject({ state: 'awaiting-code' })
    expect(await cli.run({ action: 'submit', attemptId, code: '4/fixture' })).toMatchObject({ state: 'signed-in' })
    expect(resolve).toHaveBeenCalledWith('https://agy.invalid/')
    expect(packets[0]).toEqual(Buffer.from([5, 1, 0]))
    expect(packets[1]).toEqual(Buffer.concat([Buffer.from([5, 1, 0, 3, 11]), Buffer.from('agy.invalid'), Buffer.from([1, 187])]))
    const socket = connect(Number(readFileSync(join(directory, 'port'), 'utf8')), '127.0.0.1')
    try {
      await expect(once(socket, 'connect')).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    } finally {
      socket.destroy()
    }
  } finally {
    cli.dispose()
    for (const socket of sockets) socket.destroy()
    proxy.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
