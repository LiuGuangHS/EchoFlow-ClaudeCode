import { describe, expect, test } from 'bun:test'
import { parseFrontmatter } from '../../../utils/frontmatterParser.js'
import { PRODUCT_NAME } from '../../../utils/productIdentity.generated.js'
import { adaptExpertPersonas, fitAgentType, parseExpertContent, AGENT_TYPE_PATTERN } from './personaAdapter.js'
import type { TarEntry } from './targz.js'

const HOST_BRAND = ['Work', 'Buddy'].join('')
const CODE_BRAND = ['Code', 'Buddy'].join('')

describe('personaAdapter', () => {
  test('strips control chars, maps tool idioms, preserves Agent/subagent_type and {{...}}', () => {
    const raw = `---
name: original-name
model: claude-x
tools: Read
description: old
---
你好\u0000\u0007\u009F\r\n请使用 \`use_skill\` 和 use_skill 以及 AgentTool。
用 Agent 工具并指定 subagent_type="researcher"，模板 {{user_name}} 保留。
联系 ${HOST_BRAND} 或 ${CODE_BRAND} 或 ${CODE_BRAND} Code。
必须先用 TeamCreate 创建团队。
TeamCreate → Agent spawn → SendMessage 回传
通过 SendMessage 向我汇报进展，deliver_attachments 发送结果，memory_write 写入记忆。
`
    const adapted = adaptExpertPersonas({
      expertSlug: 'legal-team',
      displayName: '法律团队',
      description: '法律顾问团队',
      persona: raw,
      members: [{ id: 'Analyst', label: '分析师', persona: `---\nname: other\n---\n用 ${HOST_BRAND} 做 \`use_skill\` 分析。` }],
      assetRoot: '/tmp/my root/market-experts/legal-team',
      skills: ['doc-tools'],
    })

    const leadFile = adapted.members[0]!.markdown
    const { frontmatter, content } = parseFrontmatter(leadFile)
    expect(frontmatter.name).toBe('legal-team')
    expect(frontmatter).not.toHaveProperty('model')
    expect(frontmatter).not.toHaveProperty('tools')
    expect(frontmatter.skills).toEqual(['doc-tools'])
    expect(String(frontmatter.description)).toContain('法律团队')
    expect(String(frontmatter.description)).not.toContain('\n')

    expect(content).not.toMatch(/[\u0000\u0007\u009F]/)
    expect(content).not.toContain('\r')
    expect(content).toContain('`Skill`')
    expect(content).not.toContain('use_skill')
    expect(content).not.toContain('AgentTool')
    expect(content).toContain('Agent')
    expect(content).toContain('subagent_type')
    expect(content).not.toContain('delegate_')
    expect(content).toContain('{{user_name}}')
    expect(content).toContain(PRODUCT_NAME)
    expect(content).not.toContain(HOST_BRAND)
    expect(content).not.toContain(CODE_BRAND)
    expect(content.split('## 运行时附录')[0]).not.toContain('TeamCreate')
    expect(content).not.toContain('SendMessage')
    expect(content).not.toContain('deliver_attachments')
    expect(content).not.toContain('open_result_view')
    expect(content).not.toContain('memory_write')
    expect(content).toContain('`Write`')
    expect(content).toContain('/tmp/my root/market-experts/legal-team')
    expect(content).toContain('成员花名册')

    const memberFile = adapted.members[1]!
    expect(memberFile.agentType).toMatch(AGENT_TYPE_PATTERN)
    expect(memberFile.markdown).toContain(PRODUCT_NAME)
    expect(memberFile.markdown).not.toContain('name: other')
  })

  test('generates legal unique slugs for long/invalid member names', () => {
    const used = new Set<string>()
    const a = fitAgentType('Team--' + '超长名字非法字符!@#'.repeat(20), used)
    const b = fitAgentType('Team--' + '超长名字非法字符!@#'.repeat(20) + '-2', used)
    const c = fitAgentType('---', used)
    for (const name of [a, b, c]) {
      expect(name.length).toBeLessThanOrEqual(64)
      expect(name).toMatch(AGENT_TYPE_PATTERN)
    }
    expect(a).not.toBe(b)
    const adapted = adaptExpertPersonas({
      expertSlug: 'team',
      displayName: 'team',
      description: 'desc',
      persona: 'lead body',
      members: [
        { id: '!!!', label: 'm1', persona: 'm1 body' },
        { id: '###', label: 'm2', persona: 'm2 body' },
      ],
      assetRoot: '/tmp/team',
    })
    const types = adapted.members.map(m => m.agentType)
    expect(new Set(types).size).toBe(types.length)
    expect(types.slice(1).every(t => t.startsWith('team--m-'))).toBe(true)
    expect(adapted.members[0]!.markdown).toContain('subagent_type')
  })

  test('classifies only direct members/<id>.md as members and keeps binary/nested files byte-identical as assets', () => {
    const bin = Buffer.from([0x00, 0x89, 0x50, 0x4e, 0x47, 0xff])
    const entries: TarEntry[] = [
      { path: 'SKILL.md', kind: 'file', body: Buffer.from('# Lead') },
      { path: 'members/alice.md', kind: 'file', body: Buffer.from('# Alice\n人设') },
      { path: 'members/sub/bob.md', kind: 'file', body: Buffer.from('# Nested asset doc') },
      { path: 'members/alice.png', kind: 'file', body: bin },
      { path: 'references/ref.md', kind: 'file', body: Buffer.from('ref') },
    ]
    const parsed = parseExpertContent(entries)
    expect(parsed.members.map(m => m.id)).toEqual(['alice'])
    const assetPaths = parsed.assets.map(a => a.path).sort()
    expect(assetPaths).toEqual(['members/alice.png', 'members/sub/bob.md', 'references/ref.md'])
    expect(parsed.assets.find(a => a.path === 'members/alice.png')!.body.equals(bin)).toBe(true)
  })
})
