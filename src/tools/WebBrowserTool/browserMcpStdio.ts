import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

/** ACP agents without MCP HTTP support start this transport in a dedicated child. */
export async function runBrowserMcpStdio() {
  const address = process.env.ECHOFLOW_BROWSER_MCP_URL
  const authorization = process.env.ECHOFLOW_BROWSER_MCP_AUTH
  delete process.env.ECHOFLOW_BROWSER_MCP_URL
  delete process.env.ECHOFLOW_BROWSER_MCP_AUTH
  if (!address || !authorization || !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(address)) {
    throw new Error('Missing local browser bridge')
  }
  const local = new StdioServerTransport()
  const remote = new StreamableHTTPClientTransport(new URL(address), {
    requestInit: { headers: { Authorization: authorization }, redirect: 'error' },
  })
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  const fail = () => {
    process.exitCode = 1
    finish()
  }
  const stop = () => finish()
  local.onmessage = message => { void remote.send(message).catch(fail) }
  remote.onmessage = message => { void local.send(message).catch(fail) }
  remote.onerror = fail
  local.onerror = fail
  process.stdin.once('end', stop)
  process.once('SIGTERM', stop)
  try {
    await remote.start()
    await local.start()
    await done
  } finally {
    process.stdin.removeListener('end', stop)
    process.removeListener('SIGTERM', stop)
    await local.close()
    await remote.terminateSession().catch(() => {})
    await remote.close()
  }
}

if (import.meta.main) await runBrowserMcpStdio()
