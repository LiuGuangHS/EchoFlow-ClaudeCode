// Kotlin sets the server cwd, and ConversationService pins CALLER_DIR for the CLI.
import '../preload.ts'
import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { parseLauncherArgs } from '../desktop/sidecars/launcherRouting'

const mode = process.argv[2]
const { appRoot, args } = parseLauncherArgs(process.argv.slice(3))
const instanceId = process.env.ECHOFLOW_MOBILE_INSTANCE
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
  await import('../src/entrypoints/cli.tsx')
} else if (mode === 'server') {
  const temp = join(appRoot, 'run-' + instanceId)
  const ready = join(temp, 'ready.json')
  if (!credential || credential.length < 32 || process.env.ECHOFLOW_MOBILE_READY_PATH !== ready ||
      process.cwd() !== appRoot || process.env.TMPDIR !== temp || realpathSync(temp) !== temp ||
      args.join(' ') !== '--host 127.0.0.1 --port 0 --auth-required')
    throw new Error('Invalid mobile server launch context')

  for (const dir of [configDir, workDir]) {
    mkdirSync(dir, { mode: 0o700, recursive: true })
    if (realpathSync(dir) !== dir) throw new Error('Invalid private directory')
  }
  const { ensureEchoFlowConfigRoot } = await import('../src/utils/echoFlowConfigRoot')
  await ensureEchoFlowConfigRoot(configDir)
  const { startServer } = await import('../src/server/index.ts')
  const server = startServer(0, '127.0.0.1')
  // The native parent owns stdin. Its death also shuts down the CLI.
  process.stdin.once('end', () => process.kill(process.pid, 'SIGTERM'))
  process.stdin.resume()
  const receipt = { protocol: 2, instanceId, port: server.port, workDir }
  writeFileSync(ready + '.tmp', JSON.stringify(receipt), { mode: 0o600, flag: 'wx' })
  renameSync(ready + '.tmp', ready)
} else {
  throw new Error('Expected server or cli')
}
