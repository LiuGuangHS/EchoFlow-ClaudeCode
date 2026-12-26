import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import { buildClaudeCliArgs, resolveClaudeCliLauncher } from '../utils/desktopBundledCli.js'
import { RemoteIO } from './remoteIO.js'
import * as transports from './transports/transportUtils.js'
import { WebSocketTransport } from './transports/WebSocketTransport.js'

const sidecar = join(import.meta.dir, 'libagentmates-sidecar.so')
const sessionId = crypto.randomUUID()
const token = crypto.randomUUID()
const sdk = `ws://127.0.0.1:42315/sdk/${sessionId}?token=${token}`
const fixture = {
  ECHOFLOW_MOBILE_TEST_INSTANCE: crypto.randomUUID(),
  ECHOFLOW_LOCAL_ACCESS_TOKEN: 'mobile-process',
  ECHOFLOW_DESKTOP_SERVER_URL: 'http://127.0.0.1:42315',
  ECHOFLOW_SESSION_ID: sessionId,
  ECHOFLOW_SESSION_COLLABORATION_TOKEN: token,
  CLAUDE_CODE_SESSION_ACCESS_TOKEN: 'ordinary-ingress',
  CLAUDE_CODE_USE_CCR_V2: '0',
  CLAUDE_CODE_POST_FOR_SESSION_INGRESS_V2: '0',
  https_proxy: 'http://127.0.0.1:9',
  no_proxy: '127.0.0.1',
}
const original = { ...process.env }
const execPath = process.execPath
const embedded = Bun.embeddedFiles

beforeEach(() => {
  Object.assign(process.env, fixture)
  process.execPath = sidecar
  Object.assign(Bun, { embeddedFiles: [new Blob(['compiled fixture'])] })
})

afterEach(() => {
  process.execPath = execPath
  Object.assign(Bun, { embeddedFiles: embedded })
  for (const key of Object.keys(fixture)) {
    if (original[key] === undefined) delete process.env[key]
    else process.env[key] = original[key]
  }
})

test('only the running compiled mobile sidecar with a valid instance can relaunch itself', () => {
  expect(buildClaudeCliArgs(resolveClaudeCliLauncher()!, ['--print'], '/app')).toEqual([
    sidecar, 'cli', '--app-root', '/app', '--print',
  ])
  process.execPath = sidecar + '.bak'
  expect(resolveClaudeCliLauncher()).toBeNull()
  expect(resolveClaudeCliLauncher({ execPath: sidecar })).toBeNull()
  process.execPath = sidecar
  Object.assign(Bun, { embeddedFiles: [] })
  expect(resolveClaudeCliLauncher()).toBeNull()
  Object.assign(Bun, { embeddedFiles: [new Blob(['fixture'])] })
  process.env.ECHOFLOW_MOBILE_TEST_INSTANCE = 'invalid'
  expect(resolveClaudeCliLauncher()).toBeNull()
  delete process.env.ECHOFLOW_MOBILE_TEST_INSTANCE
  expect(resolveClaudeCliLauncher()).toBeNull()
})

test('desktop launcher and plain binaries keep their arguments with a mobile environment variable', () => {
  process.execPath = join(import.meta.dir, 'agentmates-sidecar-linux')
  expect(buildClaudeCliArgs(resolveClaudeCliLauncher()!, ['--print'], '/app')).toEqual([
    process.execPath, 'cli', '--app-root', '/app', '--print',
  ])
  expect(buildClaudeCliArgs(resolveClaudeCliLauncher({ cliPath: 'other' })!, ['--print'], '/app'))
    .toEqual(['other', '--print'])
})

test('RemoteIO authenticates the assigned mobile SDK on connect and reconnect only', () => {
  const transport = spyOn(transports, 'getTransportForUrl')
  const connect = spyOn(WebSocketTransport.prototype, 'connect').mockResolvedValue(undefined)
  try {
    for (const mobile of [true, false]) {
      process.execPath = mobile ? sidecar : execPath
      const io = new RemoteIO(sdk)
      try {
        const [, headers, , refresh] = transport.mock.calls.at(-1)!
        const expected = mobile ? 'Bearer mobile-process' : 'Bearer ordinary-ingress'
        expect(headers?.Authorization).toBe(expected)
        expect(refresh?.().Authorization).toBe(expected)
      } finally {
        io.close()
      }
    }
  } finally {
    connect.mockRestore()
    transport.mockRestore()
  }
})

test('mobile RemoteIO rejects foreign and ambiguous SDK targets before connecting', () => {
  const transport = spyOn(transports, 'getTransportForUrl').mockImplementation(() => {
    throw new Error('Unexpected transport')
  })
  try {
    for (const target of [
      sdk.replace('127.0.0.1', 'other.invalid'), sdk.replace('127.0.0.1', 'localhost'),
      sdk.replace('42315', '42316'), sdk.replace('ws:', 'wss:'), sdk.replace('127.', 'user@127.'),
      sdk.replace('/sdk/', '/extra/../sdk/'), sdk.replace(sessionId, 'other'), sdk.replace(token, 'other'),
      sdk + '&token=duplicate', sdk + '#fragment', sdk.split('?')[0]!,
    ]) {
      expect(() => new RemoteIO(target)).toThrow('Invalid mobile SDK connection')
    }
    process.env.ECHOFLOW_DESKTOP_SERVER_URL = 'http://other.invalid:42315'
    expect(() => new RemoteIO(sdk.replace('127.0.0.1', 'other.invalid'))).toThrow('Invalid mobile SDK connection')
    for (const override of [
      { no_proxy: 'example.invalid' }, { CLAUDE_CODE_USE_CCR_V2: '1' },
      { CLAUDE_CODE_POST_FOR_SESSION_INGRESS_V2: '1' }, { ECHOFLOW_LOCAL_ACCESS_TOKEN: '' },
    ]) {
      Object.assign(process.env, fixture, override)
      expect(() => new RemoteIO(sdk)).toThrow('Invalid mobile SDK connection')
    }
    expect(transport).not.toHaveBeenCalled()
  } finally {
    transport.mockRestore()
  }
})
