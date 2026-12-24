import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'
import { projectTrajectoryRows } from '../server/services/trajectoryProjection.js'
import { createTranscriptTimingAccumulator } from '../utils/usageAccounting.js'

function streamResponse(request: number, path: string) {
  const tool = request === 1
  const interrupted = request === 4
  const headers = new Headers({ 'content-type': 'text/event-stream' })
  if (request <= 2) headers.set('request-id', 'req_' + request)
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (type: string, data: object = {}) => {
        controller.enqueue(new TextEncoder().encode('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n'))
      }
      // Some gateways reuse the message id and omit the outer assistant role.
      send('message_start', { message: {
        id: 'msg_reused', type: 'message', model: 'claude-sonnet-4-5', content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 7, output_tokens: 0 },
      } })
      send('content_block_start', {
        index: 0, content_block: tool ? { type: 'thinking', thinking: '', signature: '' } : { type: 'text', text: '' },
      })
      send('content_block_delta', {
        index: 0, delta: tool ? { type: 'thinking_delta', thinking: '' } : { type: 'text_delta', text: '' },
      })
      await Bun.sleep(90)
      if (tool) {
        send('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'Read the fixture' } })
        send('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'fixture' } })
        send('content_block_stop', { index: 0 })
        send('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'read1', name: 'Read', input: {} } })
        send('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: path }) } })
      } else {
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'reply ' + request } })
      }
      await Bun.sleep(50)
      send('content_block_stop', { index: tool ? 1 : 0 })
      if (!interrupted) {
        send('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } })
      }
      send('message_stop')
      controller.close()
    },
  })
  return new Response(body, { headers })
}

test('CLI measures actual content, tool continuations and repeated turns once in result, usage, transcript and trajectory', async () => {
  const home = await mkdtemp(join(tmpdir(), 'cli-timing-'))
  const path = join(home, 'fixture.txt')
  const requests: unknown[] = []
  let server: ReturnType<typeof Bun.serve> | undefined
  try {
    await Bun.write(path, 'READ_TOOL_EVIDENCE')
    server = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      async fetch(req) {
        if (new URL(req.url).pathname !== '/v1/messages') return new Response('invalid path', { status: 404 })
        requests.push(await req.json())
        return streamResponse(requests.length, path)
      },
    })
    const env = createSandboxedTestEnvironment(home, {
      NODE_ENV: 'production', CI: '1', CC_HAHA_SKIP_DOTENV: '1', CLAUDE_CODE_EAGER_FLUSH: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0', DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1',
      ANTHROPIC_API_KEY: 'fixture', ANTHROPIC_BASE_URL: server.url.origin, ANTHROPIC_MODEL: 'claude-sonnet-4-5',
      CLAUDE_CODE_MAX_RETRIES: '0', CLAUDE_STREAM_TRANSIENT_RETRY_MAX: '0', CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
    })
    const cli = Bun.spawn([
      resolve('bin/claude-haha'), '--bare', '--print', '--verbose', '--input-format', 'stream-json',
      '--output-format', 'stream-json', '--tools', 'Read', '--allowedTools', 'Read', '--system-prompt', 'offline fixture',
    ], { cwd: home, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    const timer = setTimeout(() => cli.kill(), 22_000)
    const stderr = new Response(cli.stderr).text()
    const lines = createInterface({ input: Readable.from(cli.stdout) })[Symbol.asyncIterator]()
    async function receive(message: object, type: string) {
      cli.stdin.write(JSON.stringify(message) + '\n')
      await cli.stdin.flush()
      for (;;) {
        const line = await lines.next()
        if (line.done) throw new Error('CLI closed: ' + (await stderr).slice(-600))
        const event = JSON.parse(line.value)
        if (event.type === type) return event
      }
    }
    async function turn(prompt: string) {
      return receive({
        type: 'user', uuid: crypto.randomUUID(), session_id: '', parent_tool_use_id: null,
        message: { role: 'user', content: prompt },
      }, 'result')
    }
    async function usage() {
      const request_id = crypto.randomUUID()
      const event = await receive({ type: 'control_request', request_id, request: { subtype: 'get_session_usage' } }, 'control_response')
      expect(event.response).toMatchObject({ request_id, subtype: 'success' })
      return event.response.response
    }
    try {
      const first = await turn('read the fixture')
      expect(first).toMatchObject({ is_error: false, result: 'reply 2' })
      expect(JSON.stringify(requests[1])).toContain('READ_TOOL_EVIDENCE')
      expect(first.ttft_count).toBe(2)
      const afterTool = await usage()
      const second = await turn('one more turn')
      expect(second).toMatchObject({ is_error: false, result: 'reply 3', ttft_count: 1 })
      const afterReply = await usage()
      const failed = await turn('invalid final stream')
      expect(failed).toMatchObject({ is_error: true, ttft_count: 0, ttft_ms: 0, last_ttft_ms: null, decode_ms: 0 })
      expect(requests).toHaveLength(4)
      const root = env.CLAUDE_CONFIG_DIR!
      const paths = Array.from(new Bun.Glob('projects/*/' + first.session_id + '.jsonl').scanSync(root))
      expect(paths).toHaveLength(1)
      const jsonl = await Bun.file(join(root, paths[0]!)).text()
      const entries = jsonl.trim().split('\n').map(line => JSON.parse(line))
      const samples = entries.filter(entry => entry.ttftMs !== undefined)
      expect(samples).toHaveLength(3)
      expect(samples.slice(0, 2).map(entry => entry.requestId)).toEqual(['req_1', 'req_2'])
      for (const sample of samples) {
        expect(sample).toMatchObject({ type: 'assistant', message: { role: 'assistant' } })
        expect(sample.ttftMs).toBeGreaterThanOrEqual(70)
        expect(sample.decodeMs).toBeGreaterThan(0)
        expect(sample.durationMs).toBe(sample.ttftMs + sample.decodeMs)
        expect(sample.otps).toBeCloseTo(12_000 / sample.decodeMs, 5)
      }
      const [tool, continuation, next] = samples
      expect(first).toMatchObject({
        ttft_ms: tool.ttftMs + continuation.ttftMs, last_ttft_ms: continuation.ttftMs,
        decode_ms: tool.decodeMs + continuation.decodeMs,
      })
      expect(afterTool).toMatchObject({
        totalTtftDuration: first.ttft_ms, totalTtftCount: 2,
        lastTtftDuration: continuation.ttftMs, totalDecodeDuration: first.decode_ms,
      })
      expect(second).toMatchObject({ ttft_ms: next.ttftMs, last_ttft_ms: next.ttftMs, decode_ms: next.decodeMs })
      const timing = createTranscriptTimingAccumulator()
      for (const entry of entries) timing.add(entry)
      const { totalAPIDuration, ...generation } = timing.snapshot()
      expect(totalAPIDuration).toBe(tool.durationMs + continuation.durationMs + next.durationMs)
      expect(generation).toMatchObject({
        totalTtftCount: 3, totalTtftDuration: first.ttft_ms + second.ttft_ms, lastTtftDuration: next.ttftMs,
      })
      expect(afterReply).toMatchObject(generation)
      expect(await usage()).toMatchObject(generation)
      const rows = projectTrajectoryRows(entries.map((entry, index) => ({
        entry, byteStart: index, byteEnd: index + 1,
      })), { turnBase: 0, skipSidechain: true })
      expect(rows.filter(row => row.kind === 'assistant' && row.ttftMs !== undefined).map(row => row.ttftMs))
        .toEqual(samples.map(sample => sample.ttftMs))
    } finally {
      cli.stdin.end()
      if (cli.exitCode === null) cli.kill()
      await cli.exited
      clearTimeout(timer)
      await stderr
    }
  } finally {
    await server?.stop(true)
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)
