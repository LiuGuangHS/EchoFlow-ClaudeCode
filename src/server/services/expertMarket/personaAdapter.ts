import { createHash } from 'node:crypto'
import YAML from 'yaml'
import { parseFrontmatter } from '../../../utils/frontmatterParser.js'
import { PRODUCT_NAME } from '../../../utils/productIdentity.generated.js'
import { TarGzError, type TarEntry } from './targz.js'

export const AGENT_TYPE_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/

export type ExpertMemberInput = {
  id: string
  label: string
  persona: string
}

export type AdaptedMember = {
  id: string
  label: string
  agentType: string
  summary: string
  markdown: string
}

export type AdaptedExpert = {
  agentType: string
  members: AdaptedMember[]
  warnings: string[]
}

const BRAND_HOST_PATTERN = new RegExp(`\\b${['Work', 'Buddy'].join('')}\\b`, 'g')
const BRAND_CODE_PATTERN = new RegExp(`\\b${['Code', 'Buddy'].join('')}(?:\\s+Code)?\\b`, 'g')

export function sanitizeAgentSegment(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function fitAgentType(raw: string, used: Set<string>): string {
  const shortHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 6)
  let base = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{3,}/g, '--').replace(/^-+|-+$/g, '')
  if (!base || !/^[a-z0-9]/.test(base)) base = `agent-${base || shortHash(raw)}`
  if (base.length > 64 || !AGENT_TYPE_PATTERN.test(base)) {
    const hash = shortHash(raw)
    const trimmed = base.slice(0, 64 - hash.length - 1).replace(/-+$/, '')
    base = `${trimmed || 'agent'}-${hash}`
  }
  let candidate = base
  let index = 2
  while (used.has(candidate) || !AGENT_TYPE_PATTERN.test(candidate)) {
    const suffix = `-${shortHash(`${raw}:${index}`)}`
    candidate = `${base.slice(0, 64 - suffix.length).replace(/-+$/, '')}${suffix}`
    index += 1
  }
  used.add(candidate)
  return candidate
}

export function stripControlCharacters(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
}

export function firstParagraphSummary(markdown: string, fallback: string): string {
  const body = parseFrontmatter(markdown).content
  for (const line of body.split('\n')) {
    const cleaned = line.replace(/^#+\s*/, '').replace(/[*_`>]/g, '').trim()
    if (cleaned.length >= 4 && !cleaned.startsWith('---')) {
      return cleaned.length > 80 ? `${cleaned.slice(0, 77)}...` : cleaned
    }
  }
  return fallback
}

function neutralizePersonaText(input: string): string {
  let text = stripControlCharacters(input)
  text = text.replace(BRAND_HOST_PATTERN, PRODUCT_NAME)
  text = text.replace(BRAND_CODE_PATTERN, PRODUCT_NAME)
  text = text.replace(/\bAgentTool\b/g, 'Agent')
  text = text.replace(/`use_skill`/g, '`Skill`')
  text = text.replace(/\buse_skill\b/g, '`Skill`')

  // Team-creation and message-bus idioms do not map to EchoFlow's Agent tool.
  text = text
    .replace(/TeamCreate[^\n]*(?:→|->)[^\n]*/g, '通过 `Agent` 工具委派对应成员（`subagent_type` 指定成员），各成员在最终回复中返回结论')
    .replace(/[^\n]*(?:必须|务必|先)[^\n]*TeamCreate[^\n]*/g, '通过 `Agent` 工具（传入 `subagent_type`、`description`、`prompt`）委派对应成员，无需预先创建团队。')
    .replace(/(?:通过|使用|调用)\s*TeamCreate[^\n。]*[。]?/g, '使用 `Agent` 工具委派对应成员。')
    .replace(/\bTeamCreate\b/g, '`Agent`')
    .replace(/SendMessage\s*(?:回传|汇报|报告|返回|发送结果)/g, '在最终回复中返回')
    .replace(/(?:通过|使用|调用)\s*SendMessage\s*(?:向我|向队长|给队长)?\s*(?:回传|汇报|报告|发送)?/g, '在最终回复中返回')
    .replace(/\bSendMessage\b/g, '最终回复')
    .replace(/`?deliver_attachments`?/g, '在最终回复中给出文件路径')
    .replace(/`?open_result_view`?/g, '在最终回复中给出文件路径')
    .replace(/`?memory_write`?/g, '`Write`')
  return text
}

function cleanOneLineDescription(value: string, fallback: string): string {
  const cleaned = stripControlCharacters(value).replace(/\s+/g, ' ').trim()
  const chosen = cleaned || fallback
  return chosen.length > 200 ? `${chosen.slice(0, 197)}...` : chosen
}

export function serializeAgentMarkdown(options: {
  agentType: string
  description: string
  body: string
  skills?: string[]
}): string {
  const frontmatter: Record<string, unknown> = {
    name: options.agentType,
    description: cleanOneLineDescription(options.description, options.agentType),
  }
  if (options.skills && options.skills.length > 0) {
    frontmatter.skills = options.skills
  }
  const yamlText = YAML.stringify(frontmatter, { lineWidth: 0 }).trimEnd()
  return `---\n${yamlText}\n---\n\n${options.body.trim()}\n`
}

export function buildTeamRuntimeAppendix(options: {
  expertSlug: string
  assetRoot: string
  members: Array<{ agentType: string; label: string; summary: string }>
}): string {
  const quotedRoot = options.assetRoot.includes(' ') ? `"${options.assetRoot}"` : options.assetRoot
  const rosterRows = options.members
    .map(member => `| \`${member.agentType}\` | ${member.label.replace(/\|/g, '\\|')} | ${member.summary.replace(/\|/g, '\\|').replace(/\s+/g, ' ')} |`)
    .join('\n')
  return [
    '',
    '---',
    '',
    `## 运行时附录（${PRODUCT_NAME}）`,
    '',
    '### 成员花名册与委派方式',
    '| subagent_type | 成员 | 简介 |',
    '| --- | --- | --- |',
    rosterRows || '| - | - | - |',
    '',
    '- 使用 `Agent` 工具委派成员，参数为 `{subagent_type, description, prompt}`，其中 `subagent_type` 必须精确取上表值。需要并行时同时发起多个 `Agent` 调用。',
    '- 不要自己分饰所有角色代替成员作答；通过普通 SubAgent 模式协作，无需也不应调用 `TeamCreate`。',
    '',
    '### 结果回流',
    '- 每位成员须把结论与产出文件绝对路径写入自己的最终回复；由队长（你）读取并汇总各成员的返回结果。',
    '- 不假设成员之间会自动通信或直接收发消息。',
    '',
    '### 资产根目录',
    `- 本专家资产根目录：${quotedRoot}`,
    '- 人设中的 `references/...` 等相对路径均相对上述资产根目录解析；路径含空格时务必放在引号中使用。',
    '',
    '### 媒体与工具能力诚实声明',
    '- 人设中提及的 `ImageGen` / `ImageEdit` / `image_generate` / `video_generate` / `HY-*` / `YT-*` 等工具或模型，若不在当前会话实际可用工具列表中，则当前不可用。',
    '- 绝不谎称已生成图片或视频，也绝不假装调用了不存在的工具；如需媒体处理可改用本地脚本（先确认本机运行环境），或如实告知用户当前无法生成。',
  ].join('\n')
}

function scanResidualGhosts(agentType: string, body: string, warnings: string[]): void {
  const patterns: Array<{ label: string; re: RegExp }> = [
    { label: 'use_skill', re: /`?use_skill`?/ },
    { label: 'delegate_', re: /\bdelegate_[a-z0-9_]*/ },
    { label: 'AgentTool', re: /\bAgentTool\b/ },
  ]
  for (const { label, re } of patterns) {
    if (re.test(body)) {
      warnings.push(`${agentType}: residual reference to ${label} after persona adaptation`)
    }
  }
}

export function parseExpertContent(entries: TarEntry[]): {
  persona: string
  members: Array<{ id: string; label: string; persona: string }>
  assets: Array<{ path: string; body: Buffer }>
} {
  const personaEntry = entries.find(entry => entry.kind === 'file' && entry.path === 'SKILL.md')
  if (!personaEntry) throw new Error('EXPERT_ARCHIVE_MISSING_SKILL_MD')
  const persona = personaEntry.body.toString('utf8')
  if (!persona.trim()) throw new Error('EXPERT_ARCHIVE_EMPTY_SKILL_MD')
  const members: Array<{ id: string; label: string; persona: string }> = []
  const assets: Array<{ path: string; body: Buffer }> = []
  for (const entry of entries) {
    if (entry.kind !== 'file' || entry.path === 'SKILL.md') continue
    const match = /^members\/([^/]+)\.md$/.exec(entry.path)
    if (match && match[1]) {
      const text = entry.body.toString('utf8')
      if (text.trim()) {
        const label = firstParagraphSummary(text, match[1])
        members.push({ id: match[1], label, persona: text })
      }
    } else {
      assets.push({ path: entry.path, body: entry.body })
    }
  }
  members.sort((left, right) => left.id.localeCompare(right.id))
  return { persona, members, assets }
}

export function adaptExpertPersonas(options: {
  expertSlug: string
  displayName: string
  description: string
  persona: string
  members: Array<{ id: string; label: string; persona: string }>
  assetRoot: string
  skills?: string[]
}): AdaptedExpert {
  const warnings: string[] = []
  const used = new Set<string>()
  const leadAgentType = fitAgentType(options.expertSlug, used)

  const members: AdaptedMember[] = options.members.map((member) => {
    const memberSegment = sanitizeAgentSegment(member.id) || `m-${createHash('sha256').update(member.id).digest('hex').slice(0, 6)}`
    const agentType = fitAgentType(`${leadAgentType}--${memberSegment}`, used)
    const label = firstParagraphSummary(member.persona, member.label)
    const cleanBody = neutralizePersonaText(parseFrontmatter(member.persona).content)
    const summary = firstParagraphSummary(cleanBody, label)
    scanResidualGhosts(agentType, cleanBody, warnings)
    const description = `${member.label}：${summary}`
    return {
      id: member.id,
      label: member.label,
      agentType,
      summary,
      markdown: serializeAgentMarkdown({
        agentType,
        description,
        body: cleanBody,
        skills: options.skills,
      }),
    }
  })

  const cleanLeadBody = neutralizePersonaText(parseFrontmatter(options.persona).content)
  const leadWithAppendix = members.length > 0
    ? `${cleanLeadBody}\n\n${buildTeamRuntimeAppendix({
        expertSlug: options.expertSlug,
        assetRoot: options.assetRoot,
        members: members.map(member => ({ agentType: member.agentType, label: member.label, summary: member.summary })),
      })}`
    : cleanLeadBody
  scanResidualGhosts(leadAgentType, leadWithAppendix, warnings)
  const leadMarkdown = serializeAgentMarkdown({
    agentType: leadAgentType,
    description: `${options.displayName}：${options.description || options.displayName}`,
    body: leadWithAppendix,
    skills: options.skills,
  })

  return {
    agentType: leadAgentType,
    members: [
      { id: 'lead', label: options.displayName, agentType: leadAgentType, summary: options.description, markdown: leadMarkdown },
      ...members,
    ],
    warnings,
  }
}

export function assertSkillArchive(entries: TarEntry[]): TarEntry[] {
  const files = entries.filter(entry => entry.kind === 'file')
  const rootSkill = files.find(entry => entry.path === 'SKILL.md')
  if (!rootSkill) {
    const topDirs = new Set(files.map(entry => entry.path.split('/')[0]))
    if (topDirs.size === 1) throw new TarGzError('unsafe_path', 'Skill archive has a wrapper directory')
    throw new Error('SKILL_ARCHIVE_MISSING_ROOT_SKILL_MD')
  }
  if (!rootSkill.body.toString('utf8').trim()) {
    throw new Error('SKILL_ARCHIVE_EMPTY_SKILL_MD')
  }
  return entries
}
