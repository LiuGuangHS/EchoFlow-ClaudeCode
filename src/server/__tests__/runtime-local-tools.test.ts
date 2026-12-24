import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startAcpWorkspace } from './acpWorkspace.js'

const capabilities = {
  mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} },
  _meta: { antigravity: { systemPrompt: { append: true } } },
}
const options = { FIXTURE_AGENT_CAPABILITIES: JSON.stringify(capabilities) }
type Lab = Awaited<ReturnType<typeof startAcpWorkspace>>
type Endpoint = { name: string; url: string; headers: { name: string; value: string }[] }
function endpoints(lab: Lab, method = 'new') {
  return lab.calls('session/' + method).at(-1)!.mcpServers as Endpoint[]
}

async function connect(spec: Endpoint) {
  const client = new Client({ name: 'local-test', version: '1' })
  const headers = Object.fromEntries(spec.headers.map(h => [h.name, h.value]))
  await client.connect(new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers } }))
  return {
    call: (name: string, args: object = {}) => client.callTool({ name, arguments: { ...args } }),
    close: () => client.close(),
  }
}

async function writtenSession(lab: Lab, name: string) {
  const { sessionId } = await lab.sessionService.createSession(lab.home)
  const client = await lab.client(sessionId)
  await client.open()
  await client.turn(name)
  return sessionId
}

test('only explicit session references are readable inside the active desktop turn, including after steer, stop and resume', async () => {
  const lab = await startAcpWorkspace(options)
  try {
    const a = await writtenSession(lab, 'first transcript')
    const b = await writtenSession(lab, 'second transcript')
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    let oldUrl: string | undefined
    for (const mode of ['new', 'resume']) {
      await client.open()
      const servers = endpoints(lab, mode)
      expect(servers.map(s => s.name)).toEqual(['echoflow-session-reference'])
      expect(servers[0]!.url).not.toBe(oldUrl)
      oldUrl = servers[0]!.url
      const rpc = await connect(servers[0]!)
      try {
        const read = (sessionId: string) => rpc.call('ReadSession', { sessionId })
        expect((await read(a)).isError).toBeTrue()
        client.events.length = 0
        client.send({ type: 'user_message', content: 'hold-references', sessionReferences: [{ sessionId: a }] })
        await client.wait(frame => frame.type === 'content_delta')
        const prompt = JSON.stringify(lab.calls('session/prompt').at(-1))
        expect(prompt).toContain('ReadSession')
        expect(prompt).not.toContain('first transcript')
        expect(JSON.stringify((await read(a)).content)).toContain('first transcript')
        expect((await read(b)).isError).toBeTrue()
        client.send({ type: 'user_message', content: 'hold-references again', guideId: 'next', sessionReferences: [{ sessionId: b }] })
        await client.wait(frame => frame.type === 'user_message_replay' && frame.guideId === 'next')
        expect((await read(a)).isError).toBeTrue()
        expect(JSON.stringify((await read(b)).content)).toContain('second transcript')
        expect(JSON.stringify((await rpc.call('ListSessions')).content)).not.toContain(a)
        client.send({ type: 'stop_generation' })
        await client.wait(frame => frame.type === 'status' && frame.state === 'idle')
        expect((await read(b)).isError).toBeTrue()
        expect(JSON.stringify(client.events)).not.toContain(servers[0]!.headers[0]!.value)
      } finally {
        await rpc.close()
      }
      await lab.host.closeSession(sessionId, true)
    }
  } finally {
    await lab.close()
  }
}, 20_000)

test('matching approval uses only the injected, active read-only tools, leaving similar names for the user', async () => {
  const lab = await startAcpWorkspace(options)
  try {
    const reference = await writtenSession(lab, 'source')
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    await client.open()
    for (const [name, allowed] of [
      ['mcp__echoflow_session_reference__ReadSession', true],
      ['mcp_echoflow-session-reference-helper_ReadSession', false],
      ['mcp_echoflow-theme-diy_themediy', false],
    ] as const) {
      client.events.length = 0
      client.send({ type: 'user_message', content: 'request-local-tool ' + name, sessionReferences: [{ sessionId: reference }] })
      const result = await client.wait(f => f.type === 'permission_request' || f.type === 'content_delta')
      if (!allowed) {
        if (result.type !== 'permission_request') throw new Error('Missing manual approval')
        client.send({ type: 'permission_response', requestId: result.requestId, allowed: false })
      } else {
        expect(result).toMatchObject({ type: 'content_delta', text: 'allowed once' })
        expect(client.events).toContainEqual(expect.objectContaining({ type: 'tool_use_complete', toolName: 'ReadSession' }))
      }
      await client.wait(f => f.type === 'message_complete')
      expect(JSON.stringify(client.events)).not.toContain('private-input')
    }
  } finally {
    await lab.close()
  }
}, 16_000)

test('the local theme studio gets an independent ephemeral session, previews in that window, saves once and releases its workspace', async () => {
  const lab = await startAcpWorkspace(options)
  const route = 'theme-studio/side-chats'
  try {
    const body = { sideChatId: crypto.randomUUID() }
    const [first, second] = await Promise.all([lab.api(route, body), lab.api(route, body)])
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const side = await first.json() as { sessionId: string; workDir: string }
    expect(await second.json()).toEqual(side)
    expect(existsSync(side.workDir)).toBeTrue()
    expect(lab.calls('session/new')).toHaveLength(1)
    const servers = endpoints(lab)
    expect(servers.map(spec => spec.name)).toEqual(['echoflow-theme-diy'])
    const client = await lab.client(side.sessionId)
    const rpc = await connect(servers[0]!)
    try {
      const call = (action: string, fields?: object) => rpc.call('ThemeDiy', { action, ...fields })
      expect((await call('inspect')).isError).toBeTrue()
      client.events.length = 0
      client.send({ type: 'user_message', content: 'hold-references' })
      await client.wait(frame => frame.type === 'content_delta')
      const draft = { name: 'Quiet sea', baseGround: 'dark', base: 'ink-blue', tokens: { '--cc-t1': '#FAFAFA' } }
      const preview = await call('preview', draft)
      expect(preview.isError).toBeFalsy()
      expect(await client.wait(frame => frame.type === 'theme_preview')).toMatchObject({ draft })
      expect((await call('save')).isError).toBeFalsy()
      await client.wait(frame => frame.type === 'theme_preview' && frame.draft === null)
      expect((await call('save')).isError).toBeTrue()
      const { ThemeService } = await import('../services/themeService.js')
      expect(await ThemeService.read()).toMatchObject({ activeId: null, themes: [{ manifest: draft }] })
      client.send({ type: 'stop_generation' })
      await client.wait(frame => frame.type === 'status' && frame.state === 'idle')
      expect((await call('inspect')).isError).toBeTrue()
    } finally {
      await rpc.close()
    }
    expect((await lab.api(route + '/' + side.sessionId, undefined, 'DELETE')).status).toBe(200)
    expect(existsSync(side.workDir)).toBeFalse()
    expect(lab.host.hasSession(side.sessionId)).toBeFalse()
    expect((await lab.api(route, body)).status).toBe(409)
    const reopened = await lab.api(route, {})
    const next = await reopened.json() as { sessionId: string; workDir: string }
    await lab.host.closeSession(next.sessionId, true)
    expect(existsSync(next.workDir)).toBeFalse()
  } finally {
    await lab.close()
  }
}, 20_000)

test('unsupported HTTP MCP rejects the studio and preserves bounded inline excerpts for ordinary prompts', async () => {
  const lab = await startAcpWorkspace()
  try {
    expect((await lab.api('theme-studio/side-chats', {})).status).toBe(409)
    expect(lab.calls('session/new')).toHaveLength(0)
    const reference = await writtenSession(lab, 'inline reference')
    const { sessionId } = await lab.sessionService.createSession(lab.home)
    const client = await lab.client(sessionId)
    await client.open()
    expect(endpoints(lab)).toEqual([])
    client.send({ type: 'user_message', content: 'describe', sessionReferences: [{ sessionId: reference }] })
    await client.wait(frame => frame.type === 'message_complete')
    const prompt = JSON.stringify(lab.calls('session/prompt').at(-1))
    expect(prompt).toContain('inline reference')
    expect(prompt).not.toContain('Call ReadSession')
  } finally {
    await lab.close()
  }
}, 15_000)
