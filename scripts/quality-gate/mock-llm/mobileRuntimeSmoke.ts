#!/usr/bin/env bun
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { ApiClient } from '../../../mobile/src/core/client'
import { startLocalRuntimeTest, type LocalRuntimeConnection } from '../../../mobile/src/core/localRuntimeTest'
import type { SocketLike } from '../../../mobile/src/core/sessionTransport'
import { buildMobileRuntime } from '../../build-mobile-runtime'
import { createQualityGateSandbox, realUserConfigDir } from '../sandbox'

const BunSocket = WebSocket as typeof WebSocket & { new(url: string, options: Bun.WebSocketOptions): SocketLike }

async function scenario(binary: string, root: string, action: 'allow' | 'deny' | 'cancel') {
  const instanceId = crypto.randomUUID()
  const credential = crypto.randomUUID()
  const ready = join(root, 'ready.json')
  const workDir = join(root, 'project')
  const file = join(workDir, 'tasks.md')
  mkdirSync(join(root, 'tmp'), { recursive: true })
  const child = Bun.spawn([
    binary, 'server', '--app-root', root, '--host', '127.0.0.1', '--port', '0', '--auth-required',
  ], {
    cwd: root,
    env: {
      HOME: root, CLAUDE_CONFIG_DIR: join(root, '.claude'), TMPDIR: join(root, 'tmp'),
      PATH: join(root, 'tmp'), ECHOFLOW_LOCAL_ACCESS_TOKEN: credential,
      ECHOFLOW_MOBILE_TEST_INSTANCE: instanceId, ECHOFLOW_MOBILE_READY_PATH: ready,
    },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })
  const logs = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  let test: ReturnType<typeof startLocalRuntimeTest> | undefined
  let cli: string | undefined
  let failed = true
  const deadline = Date.now() + 45_000
  try {
    while (!existsSync(ready)) {
      assert.equal(child.exitCode, null, 'server exited before readiness')
      assert.ok(Date.now() < deadline, 'readiness timeout')
      await Bun.sleep(40)
    }
    const receipt = readFileSync(ready, 'utf8')
    assert.ok(!receipt.includes(credential))
    const connection: LocalRuntimeConnection & { protocol: number } = { ...JSON.parse(receipt), credential }
    assert.equal(connection.protocol, 1)
    assert.equal(connection.instanceId, instanceId)
    assert.equal(connection.workDir, workDir)
    assert.ok(connection.providerId)
    const host = {
      id: 'local-' + instanceId, auth: 'lan' as const, name: '此手机',
      url: 'http://127.0.0.1:' + connection.port,
    }
    const client = new ApiClient(host, credential, { localInstanceId: instanceId })
    for (const route of ['/api/status', '/api/mobile-test/result', '/api/sessions']) {
      const response = await fetch(host.url + route, { redirect: 'error' })
      assert.ok([401, 403].includes(response.status), route + ' unauthenticated: ' + response.status)
    }
    await assert.rejects(new ApiClient(host, crypto.randomUUID(), { localInstanceId: instanceId }).verify(), { status: 401 })
    await assert.rejects(new ApiClient(host, credential, { localInstanceId: crypto.randomUUID() }).verify(), { code: 'LOCAL_INSTANCE_MISMATCH' })
    const outcome = Promise.withResolvers<void>()
    let sawApproval = false
    let lastPhase = 'starting'
    test = startLocalRuntimeTest(connection, {
      client, random: crypto,
      socketFactory: ({ url, headers }) => new BunSocket(url, { headers }),
      onState(state) {
        lastPhase = state.phase
        if (state.phase === 'failed') outcome.reject(new Error(state.error + ' ' + (state.chat?.error ?? '')))
        if (state.phase === 'approval' && !sawApproval) {
          sawApproval = true
          queueMicrotask(() => {
            try {
              assert.ok(!existsSync(file), 'file exists before approval')
              const children = readFileSync(`/proc/${child.pid}/task/${child.pid}/children`, 'utf8')
              cli = children.trim().split(/\s+/).find(pid => {
                try {
                  return readlinkSync('/proc/' + pid + '/exe') === binary
                } catch {
                  return false
                }
              })
              assert.ok(cli, 'missing CLI child running the same executable')
              if (action === 'cancel') return outcome.resolve()
              assert.ok(test?.decide(action))
              assert.equal(test?.decide(action), false, 'duplicate approval accepted')
            } catch (error) {
              outcome.reject(error)
            }
          })
        }
        if (state.phase === 'done') {
          const expected = action === 'allow' ? '已写入 tasks.md。' : '已拒绝写入。'
          if (state.chat?.items.some(item => item.type === 'assistant' && item.text.includes(expected)))
            outcome.resolve()
          else outcome.reject(new Error('Missing assistant reply after the tool result'))
        }
      },
    })
    const timeout = setTimeout(() => outcome.reject(new Error('Timed out in ' + lastPhase)), deadline - Date.now())
    try {
      await outcome.promise
    } finally {
      clearTimeout(timeout)
    }
    assert.ok(sawApproval)
    assert.equal((await client.listSessions()).sessions.length, 1)
    failed = false
  } finally {
    test?.dispose()
    if (child.exitCode === null) child.stdin.end()
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000)
    await child.exited
    clearTimeout(timer)
    if (failed || child.exitCode !== 0)
      console.error((await logs).join('\n').replaceAll(credential, '[redacted]').slice(-1500))
  }
  assert.equal(child.exitCode, 0, 'server failed to exit on stdin EOF')
  assert.ok(cli && !existsSync('/proc/' + cli), 'CLI survived server shutdown')
  if (action === 'allow') assert.equal(readFileSync(file, 'utf8'), '# 待办清单\n\n- [ ] 确认本机运行\n')
  else assert.equal(existsSync(file), false)
  console.log('PASS mobile runtime Linux x64:', action, 'and clean EOF shutdown')
}

const sandbox = createQualityGateSandbox({
  label: 'mobile-runtime', seedProviders: false,
  sourceConfigDir: realUserConfigDir(), source: { PATH: process.env.PATH, NODE_ENV: 'test' },
})
try {
  const dir = join(sandbox.home, 'core')
  await buildMobileRuntime('--linux-smoke', dir)
  const binary = join(dir, 'libagentmates-sidecar.so')
  for (const action of ['allow', 'deny', 'cancel'] as const)
    await scenario(binary, join(sandbox.home, action), action)
} finally {
  const changes = sandbox.detectUserStateMutations()
  sandbox.cleanup()
  assert.deepEqual(changes, [])
}
