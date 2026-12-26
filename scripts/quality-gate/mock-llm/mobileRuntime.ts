import { join } from 'node:path'
import type { MockReply, MockRequest } from './scriptedModel'

export function writeOnce(project: string) {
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
