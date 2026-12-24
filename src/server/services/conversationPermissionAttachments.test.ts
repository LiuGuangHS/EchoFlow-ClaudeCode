import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConversationService } from './conversationService.js'

test('materializes permission image attachments into content blocks and forwards them in control_response', async () => {
  const previousRoot = process.env.ECHOFLOW_CONFIG_DIR
  const dir = mkdtempSync(join(tmpdir(), 'perm-att-'))
  process.env.ECHOFLOW_CONFIG_DIR = dir
  try {
    const service = new ConversationService()
    const sent: Array<{ response: { response: Record<string, unknown> } }> = []
    const socket = { send(line: string) { sent.push(JSON.parse(line)) } }
    const owner = {
      sdkSocket: socket, startupPending: false, proc: { exitCode: null },
      pendingPermissionRequests: new Map([['req-img', { toolName: 'AskUserQuestion' }]]),
    }
    ;(service as unknown as { sessions: Map<string, typeof owner> }).sessions.set('s1', owner)

    const blocks = await service.materializePermissionAttachments('s1', [{
      type: 'image', name: 'only.png', mimeType: 'image/png', data: 'data:image/png;base64,aGVsbG8=',
    }])
    expect(blocks.some(block => block.type === 'image')).toBe(true)

    expect(service.respondToPermission('s1', 'req-img', true, undefined, { answers: { One: '(Image attached)' } }, undefined, undefined, false, blocks)).toBe(true)
    const frame = sent[0]!
    expect(frame.response.response.updatedInput).toEqual({ answers: { One: '(Image attached)' } })
    expect(frame.response.response.contentBlocks).toEqual(blocks)
  } finally {
    if (previousRoot === undefined) delete process.env.ECHOFLOW_CONFIG_DIR
    else process.env.ECHOFLOW_CONFIG_DIR = previousRoot
    rmSync(dir, { recursive: true, force: true })
  }
})
