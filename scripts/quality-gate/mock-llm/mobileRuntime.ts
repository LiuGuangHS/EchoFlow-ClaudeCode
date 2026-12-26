/** Entry point exclusively for the Android local test and its Linux smoke binary. */
// Kotlin sets the server cwd, and ConversationService pins CALLER_DIR for the CLI.
import '../../../preload.ts'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { parseLauncherArgs } from '../../../desktop/sidecars/launcherRouting'
import type { MockReply, MockRequest } from './scriptedModel'

const mode = process.argv[2]
const { appRoot, args } = parseLauncherArgs(process.argv.slice(3))
const instanceId = process.env.ECHOFLOW_MOBILE_TEST_INSTANCE
const configDir = join(appRoot, '.claude')
const workDir = join(appRoot, 'project')
const credential = process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN
if (basename(process.execPath) !== 'libagentmates-sidecar.so' || !instanceId ||
    process.env.HOME !== appRoot || process.env.CLAUDE_CONFIG_DIR !== configDir)
  throw new Error('Missing mobile launch context')

Object.assign(process.env, {
  CLAUDE_APP_ROOT: appRoot,
  CALLER_DIR: process.cwd(),
  ECHOFLOW_SKIP_DOTENV: '1',
  ECHOFLOW_LOCAL_SKIP_REMOTE_PREFETCH: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  ECHOFLOW_DISABLE_TERMINAL_SHELL_ENV: '1',
  SERVER_AUTH_REQUIRED: '1',
})
process.argv = [process.argv[0]!, process.argv[1]!, ...args]

if (mode === 'cli') {
  await import('../../../src/entrypoints/cli.tsx')
} else if (mode === 'server') {
  const ready = join(appRoot, 'ready.json')
  if (!credential || credential.length < 32 || process.env.ECHOFLOW_MOBILE_READY_PATH !== ready ||
      process.cwd() !== appRoot || args.join(' ') !== '--host 127.0.0.1 --port 0 --auth-required')
    throw new Error('Invalid mobile server launch context')

  // Both mkdir calls must be fresh. Never bootstrap an existing profile.
  mkdirSync(configDir, { mode: 0o700 })
  mkdirSync(workDir, { mode: 0o700 })
  const { ensureEchoFlowConfigRoot } = await import('../../../src/utils/echoFlowConfigRoot')
  await ensureEchoFlowConfigRoot(configDir)
  const { startServer } = await import('../../../src/server/index.ts')
  const { startMockLlmServer } = await import('./server')
  const fixture = startMockLlmServer(writeOnce(workDir))
  const server = startServer(0, '127.0.0.1')
  // The Kotlin parent holds the pipe open. Also shut down the CLI on process death.
  process.stdin.once('end', () => process.kill(process.pid, 'SIGTERM'))
  process.stdin.resume()
  try {
    const response = await fetch('http://127.0.0.1:' + server.port + '/api/providers', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify({
        presetId: 'custom', name: 'Loopback fixture', apiFormat: 'anthropic',
        apiKey: 'mock-key-for-local-research', baseUrl: fixture.url,
        models: { main: 'mock-model', haiku: 'mock-model', sonnet: 'mock-model', opus: 'mock-model' },
      }),
    })
    if (!response.ok) throw new Error('Mock provider registration failed: ' + response.status)
    const body = await response.json() as { provider?: { id?: string }; id?: string }
    const providerId = body.provider?.id ?? body.id
    if (!providerId) throw new Error('Missing mock provider ID')
    const receipt = { protocol: 1, instanceId, port: server.port, workDir, providerId }
    writeFileSync(ready + '.tmp', JSON.stringify(receipt), { mode: 0o600, flag: 'wx' })
    renameSync(ready + '.tmp', ready)
  } catch (error) {
    await fixture.stop()
    throw error
  }
} else {
  throw new Error('Expected server or cli')
}

function writeOnce(project: string) {
  let requested = false
  return (request: MockRequest): MockReply => {
    const last = request.messages?.at(-1)?.content
    const result = Array.isArray(last) && last.find(block => block.type === 'tool_result')
    if (!requested && !result && request.tools?.some(tool => tool.name === 'Write')) {
      requested = true
      return {
        kind: 'message', stopReason: 'tool_use',
        content: [{
          type: 'tool_use', id: 'toolu_mobile_test', name: 'Write',
          input: {
            file_path: join(project, 'tasks.md'),
            content: '# 待办清单\n\n- [ ] 确认本机运行\n',
          },
        }],
      }
    }
    const text = result ? (result.is_error ? '已拒绝写入。' : '已写入 tasks.md。') : '本机写入测试'
    return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text }] }
  }
}
