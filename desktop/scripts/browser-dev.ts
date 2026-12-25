import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopRoot, '..')
const serverHost = process.env.ECHOFLOW_BROWSER_SERVER_HOST || '127.0.0.1'
const serverPort = Number.parseInt(process.env.ECHOFLOW_BROWSER_SERVER_PORT || '3456', 10)
const rendererHost = process.env.ECHOFLOW_BROWSER_RENDERER_HOST || '127.0.0.1'
const rendererPort = Number.parseInt(process.env.ECHOFLOW_BROWSER_RENDERER_PORT || '1420', 10)
const serverUrl = `http://${serverHost}:${serverPort}`
const rendererUrl = `http://${rendererHost}:${rendererPort}`

function serverCommand() {
  const envPath = path.join(repoRoot, '.env')
  const envArgs = existsSync(envPath) ? [`--env-file=${envPath}`] : ['--no-env-file']
  return [
    ...envArgs,
    'run',
    path.join(repoRoot, 'src/server/index.ts'),
    '--host', serverHost,
    '--port', String(serverPort),
  ]
}

function stopProcess(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.killed) return
  child.kill('SIGTERM')
}

async function waitForServer() {
  const deadline = Date.now() + 30_000
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${serverUrl}/health`, { cache: 'no-store' })
      if (response.ok) return
      lastError = new Error(`healthcheck returned ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await Bun.sleep(250)
  }
  throw new Error(`Timed out waiting for local server at ${serverUrl}/health: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

async function closeVite(server: ViteDevServer | undefined) {
  await server?.close().catch(() => undefined)
}

async function main() {
  let backend: ChildProcess | undefined
  let vite: ViteDevServer | undefined
  let stopping = false
  const stop = async (exitCode?: number) => {
    if (stopping) return
    stopping = true
    await closeVite(vite)
    stopProcess(backend)
    if (exitCode !== undefined) process.exitCode = exitCode
  }

  process.on('SIGINT', () => { void stop(130) })
  process.on('SIGTERM', () => { void stop(143) })

  backend = spawn(process.execPath, serverCommand(), {
    cwd: repoRoot,
    env: { ...process.env, SERVER_HOST: serverHost, SERVER_PORT: String(serverPort) },
    stdio: 'inherit',
    windowsHide: true,
  })
  const backendFailure = new Promise<never>((_, reject) => {
    backend?.once('error', reject)
    backend?.once('exit', code => {
      if (!stopping && code !== 0) reject(new Error(`Local server exited with code ${code ?? 'unknown'}`))
    })
  })

  try {
    await Promise.race([waitForServer(), backendFailure])
    process.env.VITE_DESKTOP_SERVER_URL = serverUrl
    vite = await createServer({
      root: desktopRoot,
      configFile: path.join(desktopRoot, 'vite.config.ts'),
      server: { host: rendererHost, port: rendererPort, strictPort: true },
    })
    await vite.listen()
    vite.printUrls()
    await new Promise<void>(resolve => {
      backend?.once('exit', () => resolve())
    })
  } catch (error) {
    await stop(1)
    throw error
  } finally {
    await stop()
  }
}

if (import.meta.main) await main()
