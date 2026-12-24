import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'
import { startMockLlmServer, type MockLlmServer } from '../../scripts/quality-gate/mock-llm/server.js'

test('CLI draft controls see the live turn, never execute tools or write history and cancel independently', async () => {
  const home = await mkdtemp(join(tmpdir(), 'cli-draft-'))
  const target = join(home, 'fixture.txt')
  let server: MockLlmServer | undefined
  try {
    await Bun.write(target, 'original')
    const started = Promise.withResolvers<void>()
    server = startMockLlmServer(request => {
      const last = JSON.stringify(request.messages?.at(-1))
      if (last.includes('attempt-write')) {
        return {
          kind: 'message', stopReason: 'tool_use',
          content: [{ type: 'tool_use', id: 'edit1', name: 'Edit', input: { file_path: target, old_string: 'original', new_string: 'forbidden' } }],
        }
      }
      const slow = last.includes('slow-draft')
      if (slow) started.resolve()
      return {
        kind: 'message', stopReason: 'end_turn', chunkDelayMs: slow ? 250 : 0,
        content: [{ type: 'text', text: last.includes('user_draft')
          ? 'Optimized prompt: Fix refresh in @auth.ts and add tests.'
          : 'Last turn examined the refresh handler in auth.ts.' }],
      }
    })
    const env = createSandboxedTestEnvironment(home, {
      NODE_ENV: 'production', CI: '1', CC_HAHA_SKIP_DOTENV: '1', CLAUDE_CODE_EAGER_FLUSH: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0', DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1',
      ANTHROPIC_API_KEY: 'fixture', ANTHROPIC_BASE_URL: server.url, ANTHROPIC_MODEL: 'claude-sonnet-4-5',
      CLAUDE_CODE_MAX_RETRIES: '0', CLAUDE_STREAM_TRANSIENT_RETRY_MAX: '0', CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
    })
    const cli = Bun.spawn([
      resolve('bin/claude-haha'), '--bare', '--print', '--verbose', '--input-format', 'stream-json',
      '--output-format', 'stream-json', '--tools', 'Edit', '--system-prompt', 'fixture shared prefix',
    ], { cwd: home, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    const timeout = setTimeout(() => cli.kill(), 22_000)
    const errors = new Response(cli.stderr).text()
    const lines = createInterface({ input: Readable.from(cli.stdout) })[Symbol.asyncIterator]()
    async function send(message: object) {
      cli.stdin.write(JSON.stringify(message) + '\n')
      await cli.stdin.flush()
    }
    async function read() {
      const line = await lines.next()
      if (line.done) throw new Error('CLI closed before replying: ' + (await errors).slice(-500))
      return JSON.parse(line.value)
    }
    async function control(prompt: string | null, id: string = crypto.randomUUID()) {
      const request_id = crypto.randomUUID()
      const request = prompt === null
        ? { subtype: 'cancel_optimize_prompt', request_id: id }
        : { subtype: 'optimize_prompt', request_id: id, prompt }
      await send({ type: 'control_request', request_id, request })
      return request_id
    }
    async function responses(...ids: string[]) {
      const received = new Map()
      while (received.size < ids.length) {
        const message = await read()
        expect(['result', 'assistant', 'user']).not.toContain(message.type)
        if (message.type === 'control_response') {
          expect(ids).toContain(message.response.request_id)
          received.set(message.response.request_id, message.response)
        }
      }
      return ids.map(id => received.get(id))
    }
    try {
      await send({ type: 'user', uuid: crypto.randomUUID(), session_id: '', parent_tool_use_id: null,
        message: { role: 'user', content: 'Inspect the login module' } })
      let seed = await read()
      while (seed.type !== 'result') seed = await read()
      expect(seed.is_error).toBe(false)
      const files = async () => {
        const root = env.CLAUDE_CONFIG_DIR!
        const snapshots: Record<string, string> = {}
        for await (const name of new Bun.Glob('projects/**/*.jsonl').scan(root)) {
          snapshots[name] = await Bun.file(join(root, name)).text()
        }
        return snapshots
      }
      const before = await files()
      expect(JSON.stringify(before)).toContain('Inspect the login module')
      const id = crypto.randomUUID()
      const [ok] = await responses(await control('/clear improve it', id))
      expect(ok).toMatchObject({ subtype: 'success', response: { optimizedPrompt: 'Fix refresh in @auth.ts and add tests.' } })
      const wire = server.requests[1]!.body
      expect(JSON.stringify(wire.system)).toContain('fixture shared prefix')
      expect(JSON.stringify(wire.tools)).toContain('Edit')
      expect(wire.tools).toEqual(server.requests[0]!.body.tools)
      expect(JSON.stringify(wire.messages)).toContain('Last turn examined')
      expect(JSON.stringify(wire.messages)).toContain('/clear improve it')
      expect((await responses(await control('duplicate', id)))[0].subtype).toBe('error')
      const tombstone = crypto.randomUUID()
      expect((await responses(await control(null, tombstone)))[0].response.cancelled).toBe(false)
      expect((await responses(await control('cancelled earlier', tombstone)))[0].subtype).toBe('error')
      const [failed] = await responses(await control('attempt-write'))
      expect(failed.subtype).toBe('error')
      expect(failed.error).toContain('Edit')
      expect(await Bun.file(target).text()).toBe('original')
      const slowId = crypto.randomUUID()
      const slow = await control('slow-draft', slowId)
      await Promise.race([started.promise, cli.exited.then(() => { throw new Error('CLI stopped') })])
      const concurrent = await control('competing draft')
      const cancel = await control(null, slowId)
      const [stopped, busy, cancelled] = await responses(slow, concurrent, cancel)
      expect(stopped.subtype).toBe('error')
      expect(busy.subtype).toBe('error')
      expect(cancelled.response.cancelled).toBe(true)
      expect((await responses(await control('new draft')))[0].subtype).toBe('success')
      expect(server.requests).toHaveLength(5)
      expect(await files()).toEqual(before)
    } finally {
      cli.stdin.end()
      if (cli.exitCode === null) cli.kill()
      await cli.exited
      clearTimeout(timeout)
      await errors
    }
  } finally {
    await server?.stop()
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)
