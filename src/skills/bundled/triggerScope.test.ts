import { afterEach, expect, test } from 'bun:test'
import type { ToolUseContext } from '../../Tool.js'
import { clearBundledSkills, getBundledSkills } from '../bundledSkills.js'
import { registerClaudeApiSkill } from './claudeApi.js'
import { registerClaudeInChromeSkill } from './claudeInChrome.js'
import { registerLoopSkill } from './loop.js'

afterEach(clearBundledSkills)

function getSkill(name: string) {
  const skill = getBundledSkills().find(command => command.name === name)
  if (skill?.type !== 'prompt') throw new Error(`Missing prompt skill ${name}`)
  return skill
}

test('Claude API targets integration work and limits access to reference tools', () => {
  registerClaudeApiSkill()
  const skill = getSkill('claude-api')
  expect(skill.description).toContain('debugging Claude API')
  expect(skill.description).toContain('An import alone is insufficient')
  expect(skill.allowedTools).toEqual(['Read', 'Grep', 'Glob', 'WebFetch'])
})

test('Chrome skill grants no tools with the stub and preserves the requested task', async () => {
  registerClaudeInChromeSkill()
  const skill = getSkill('claude-in-chrome')
  expect(skill.whenToUse).toContain('authorized automation through the Claude in Chrome extension')
  // This distribution ships an empty Chrome MCP tool catalog.
  expect(skill.allowedTools).toEqual([])
  const [prompt] = await skill.getPromptForCommand('Check the active tab', {} as ToolUseContext)
  if (prompt?.type !== 'text') throw new Error('Expected extension instructions')
  expect(prompt.text).toContain('Start by calling mcp__claude-in-chrome__tabs_context_mcp')
  expect(prompt.text).toEndWith('Check the active tab')
})

test('loop separates usage help from scheduling and preserves timing constraints', async () => {
  registerLoopSkill()
  const skill = getSkill('loop')
  const context = {} as ToolUseContext
  const [help] = await skill.getPromptForCommand('  ', context)
  expect(help).toMatchObject({ type: 'text', text: expect.stringContaining('Usage: /loop') })
  const request = '7m check status starting tomorrow'
  const [prompt] = await skill.getPromptForCommand(request, context)
  if (prompt?.type !== 'text') throw new Error('Expected scheduling instructions')
  expect(prompt.text).toContain('obtain agreement before scheduling')
  expect(prompt.text).toContain('unless a future start was requested')
  expect(prompt.text).toEndWith(request)
})
