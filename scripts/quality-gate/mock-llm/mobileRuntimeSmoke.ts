#!/usr/bin/env bun
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { ApiClient } from '../../../mobile/src/core/client'
import { startLocalRuntimeTest, type LocalRuntimeConnection } from './mobileScenario'
import { loadDashboardSnapshot } from '../../../mobile/src/core/dashboardSync'
import { openPhone, savePhoneModel, type LocalProviders } from '../../../mobile/src/core/localRuntime'
import { startMockLlmServer } from './server'
import { writeOnce } from './mobileRuntime'
import { SessionTransport, type SocketLike } from '../../../mobile/src/core/sessionTransport'
import { buildMobileRuntime } from '../../build-mobile-runtime'
import { createQualityGateSandbox, realUserConfigDir } from '../sandbox'

const BunSocket = WebSocket as typeof WebSocket & { new(url: string, options: Bun.WebSocketOptions): SocketLike }

async function continueConversation(client: ApiClient, credential: string, sessionId: string) {
  const prompt = '请把计划改为周六出发 ' + crypto.randomUUID()
  const answer = '已记下新的出发日期。'
  let received = false
  const upstream = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== '/v1/chat/completions' ||
          request.headers.get('Authorization') !== 'Bearer fixture-openai')
        return new Response(null, { status: 400 })
      const body = await request.text()
      if (body.includes(prompt)) received = true
      const data = [{ role: 'assistant', content: answer }, {}].map((delta, index) => 'data: ' + JSON.stringify({
        id: 'chatcmpl-mobile', object: 'chat.completion.chunk', created: 1, model: 'custom-chat',
        choices: [{ index: 0, delta, finish_reason: index ? 'stop' : null }],
      }) + '\n\n').join('')
      return new Response(data + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    },
  })
  const outcome = Promise.withResolvers<void>()
  let configuring = false
  let sent = false
  let baseline = 0
  const channel = new SessionTransport({
    client, credential, sessionId, platform: 'native',
    newStreamId: () => crypto.randomUUID(),
    socketFactory: ({ url, headers }) => new BunSocket(url, { headers }),
    onState(chat) {
      if (chat.error) return outcome.reject(new Error(String(chat.error)))
      if (!configuring || chat.configPending || chat.runtime?.modelId !== 'custom-chat') return
      if (!sent) {
        sent = true
        baseline = chat.usageRevision
        if (!channel.send({ type: 'user_message', content: prompt })) outcome.reject(new Error('Send failed'))
      } else if (chat.usageRevision !== baseline && chat.items.some(item => item.type === 'assistant' && item.text.includes(answer))) {
        outcome.resolve()
      }
    },
    onConnection(state) {
      if (state !== 'ready' || configuring) return
      configuring = true
      if (!channel.send({ type: 'set_runtime_config', providerId, modelId: 'custom-chat' }))
        outcome.reject(new Error('Configuration failed'))
    },
    onError: message => outcome.reject(new Error(String(message))),
  })
  let providerId: string
  const timer = setTimeout(() => outcome.reject(new Error('Resumed chat timed out, sent=' + sent + ', received=' + received)), 30_000)
  try {
    await savePhoneModel(client, {
      apiFormat: 'openai_chat', baseUrl: 'http://127.0.0.1:' + upstream.port + '/v1',
      apiKey: 'fixture-openai', model: 'custom-chat',
    })
    const saved = await client.get<LocalProviders>('/api/providers')
    assert.ok(saved.activeId)
    providerId = saved.activeId
    channel.start()
    await outcome.promise
    assert.ok(received)
    console.log('PASS resumed chat: user text, provider switch and streamed response')
  } finally {
    clearTimeout(timer)
    channel.dispose()
    await upstream.stop(true)
  }
}

async function scenario(binary: string, root: string, action: 'allow' | 'deny' | 'cancel' | 'restart') {
  const instanceId = crypto.randomUUID()
  const credential = crypto.randomUUID()
  const temp = join(root, 'run-' + instanceId)
  const ready = join(temp, 'ready.json')
  const workDir = join(root, 'project')
  const file = join(workDir, 'tasks.md')
  mkdirSync(temp, { recursive: true })
  const child = Bun.spawn([
    binary, 'server', '--app-root', root, '--host', '127.0.0.1', '--port', '0', '--auth-required',
  ], {
    cwd: root,
    env: {
      HOME: root, CLAUDE_CONFIG_DIR: join(root, '.claude'), TMPDIR: temp,
      PATH: temp, ECHOFLOW_LOCAL_ACCESS_TOKEN: credential,
      ECHOFLOW_MOBILE_INSTANCE: instanceId, ECHOFLOW_MOBILE_READY_PATH: ready,
    },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })
  const logs = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  let test: ReturnType<typeof startLocalRuntimeTest> | undefined
  let cli: string | undefined
  const fixture = startMockLlmServer(writeOnce(workDir))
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
    const launch = { ...JSON.parse(receipt), credential }
    assert.equal(launch.protocol, 2)
    assert.equal(launch.instanceId, instanceId)
    assert.equal(launch.workDir, workDir)
    assert.ok(!launch.providerId)
    const phone = await openPhone({
      available: true, start: async () => launch, stop: async () => {},
    }, (host, key, localInstanceId) => new ApiClient(host, key, { localInstanceId }))
    const host = phone.host
    const client = new ApiClient(host, credential, { localInstanceId: instanceId })
    const snapshot = await loadDashboardSnapshot(client, new AbortController().signal)
    if (action === 'restart') {
      assert.ok(phone.configured)
      assert.equal(snapshot.sessions.length, 1)
      const session = snapshot.sessions[0]!
      assert.equal(session.workDir, workDir)
      assert.ok((await client.history(session.id)).messages.length > 0)
      assert.equal(readFileSync(file, 'utf8'), '# 待办清单\n\n- [ ] 确认本机运行\n')
      const fileView = await client.get<{ content: string }>('/api/sessions/' + session.id + '/workspace/file?path=tasks.md')
      assert.ok(fileView.content.includes('确认本机运行'))
      await continueConversation(client, credential, session.id)
      console.log('PASS cold restart: provider, project, conversation and file recovered')
      failed = false
      return
    }
    assert.equal(phone.configured, false)
    assert.equal(snapshot.sessions.length, 0)
    await savePhoneModel(client, {
      apiFormat: 'anthropic', baseUrl: fixture.url, apiKey: 'mock-key-for-local-research', model: 'mock-model',
    })
    const saved = await client.get<LocalProviders>('/api/providers')
    assert.ok(saved.activeId)
    assert.equal(saved.providers.length, 1)
    assert.ok(!JSON.stringify(saved).includes('mock-key-for-local-research'))
    const connection: LocalRuntimeConnection = { ...launch, providerId: saved.activeId }
    const current = await client.get<{ model: { id: string } }>('/api/models/current')
    assert.equal(current.model.id, 'mock-model')
    for (const path of ['/api/models', '/api/effort', '/api/permissions/mode', '/api/sessions/recent-projects'])
      await client.get(path)
    for (const route of ['/api/status', '/api/providers', '/api/sessions']) {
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
      async inspect() {
        const exists = existsSync(file)
        return { exists, matches: exists && readFileSync(file, 'utf8') === '# 待办清单\n\n- [ ] 确认本机运行\n' }
      },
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
    await fixture.stop()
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
  await scenario(binary, join(sandbox.home, 'allow'), 'restart')
} finally {
  const changes = sandbox.detectUserStateMutations()
  sandbox.cleanup()
  assert.deepEqual(changes, [])
}
