import { expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRuntimeHost } from '../runtime/controlPlane.js'
import { createAntigravityDriver } from '../runtime/dshDriver.js'
import type { RuntimeInstallation } from '../runtime/contract.js'
import { createBrowserMcpBridge } from './browserMcpBridge.js'

it('rebuilds the Browser MCP spec on ACP session/resume using the new connection handshake', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'browser-acp-'))
  const log = join(cwd, 'fixture-calls')
  const installation: RuntimeInstallation = {
    engineId: 'antigravity', driverId: 'antigravity-acp', installationId: 'fixture-browser',
    executablePath: join(import.meta.dir, '../runtime/__fixtures__/fixtureAcpAgent.ts'),
    version: null, distribution: 'custom', location: { kind: 'local' },
  }
  const host = createRuntimeHost()
  host.registerDriver(createAntigravityDriver({
    resolveCommand: executable => [process.execPath, executable.executablePath, 'acp', '--stdio'],
  }))
  const input = { sessionId: 'product', installationId: installation.installationId, cwd }
  let nativeSessionId: string | undefined
  let previous = ''
  try {
    for (const http of [true, false]) {
      const env = {
        FIXTURE_CALLS_MARKER: log,
        FIXTURE_AGENT_CAPABILITIES: JSON.stringify({ mcpCapabilities: { http }, sessionCapabilities: { resume: {}, close: {} } }),
      }
      const { connection, runId } = await host.connect({ installation, cwd, env })
      const bridge = await createBrowserMcpBridge({ hostId: 'local', sessionId: input.sessionId, drivers: {} })
      try {
        const spec = bridge.specFor(connection.capabilities, {
          command: process.execPath, args: [join(import.meta.dir, '../../tools/WebBrowserTool/browserMcpStdio.ts')],
        })
        expect(spec.kind).toEqual(http ? 'http' : 'stdio')
        const mcpServers = [spec]
        const session = nativeSessionId
          ? await host.resumeSession({ ...input, nativeSessionId, mcpServers })
          : await host.openSession({ ...input, mcpServers })
        const method = nativeSessionId ? 'session/resume' : 'session/new'
        const record = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
          .find(call => call.method === method)
        const sent = record.params.mcpServers[0]
        expect(sent.name).toBe('echoflow-browser')
        const capability = http ? sent.headers[0].value : sent.env.find((e: { name: string }) => e.name === 'ECHOFLOW_BROWSER_MCP_AUTH').value
        expect(capability === bridge.spec.headers.Authorization && capability !== previous).toBe(true)
        previous = capability
        if (nativeSessionId) expect(session.nativeSessionId).toBe(nativeSessionId)
        nativeSessionId = session.nativeSessionId
        await host.closeSession(input.sessionId)
        await host.closeIdleConnection(installation.installationId, runId)
      } finally {
        await bridge.dispose()
      }
    }
  } finally {
    await host.close()
    rmSync(cwd, { recursive: true, force: true })
  }
})
