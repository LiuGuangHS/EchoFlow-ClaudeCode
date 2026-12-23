import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { runWithCwdOverride } from '../../utils/cwd.js'
import { getFsImplementation } from '../../utils/fsOperations.js'
import { parseAgentFromJson, parseAgentFromMarkdown } from './loadAgentsDir.js'

describe('custom agent raw system prompt', () => {
  let sandbox: string
  let originalEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    originalEnv = { ...process.env }
    sandbox = mkdtempSync(join(tmpdir(), 'agent-prompt-'))
    const env = createSandboxedTestEnvironment(sandbox, { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' })
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, env)
  })

  afterEach(() => {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, originalEnv)
    rmSync(sandbox, { recursive: true, force: true })
  })

  function checkMemoryPrompt(build: () => string | undefined, name: string, rawPrompt: string) {
    // Prompt construction starts mkdir without awaiting it. Capture the destination
    // without racing an asynchronous write against fixture cleanup.
    const mkdir = spyOn(getFsImplementation(), 'mkdir').mockResolvedValue(undefined)
    try {
      const prompt = runWithCwdOverride(sandbox, build)
      const directory = join(sandbox, '.claude', 'agent-memory', name)
      expect(prompt).toStartWith(rawPrompt + '\n\n')
      expect(prompt).toContain(directory)
      expect(mkdir).toHaveBeenCalledWith(directory + sep)
    } finally {
      mkdir.mockRestore()
    }
  }

  test('JSON agent keeps raw prompt separate from runtime memory prompt', () => {
    const rawPrompt = 'Keep this JSON prompt editable.'
    const agent = parseAgentFromJson('json-memory-agent', {
      description: 'JSON memory agent',
      prompt: rawPrompt,
      memory: 'project',
    })

    expect(agent?.rawSystemPrompt).toBe(rawPrompt)
    checkMemoryPrompt(() => agent?.getSystemPrompt(), 'json-memory-agent', rawPrompt)
  })

  test('Markdown agent keeps raw prompt separate from runtime memory prompt', () => {
    const rawPrompt = 'Keep this Markdown prompt editable.'
    const agent = parseAgentFromMarkdown(
      '/tmp/markdown-memory-agent.md',
      '/tmp',
      {
        name: 'markdown-memory-agent',
        description: 'Markdown memory agent',
        memory: 'project',
        tools: ['Bash'],
      },
      `\n${rawPrompt}\n`,
      'projectSettings',
    )

    expect(agent?.rawSystemPrompt).toBe(rawPrompt)
    expect(agent?.rawTools).toEqual(['Bash'])
    expect(agent?.tools).toEqual(['Bash', 'Write', 'Edit', 'Read'])
    checkMemoryPrompt(() => agent?.getSystemPrompt(), 'markdown-memory-agent', rawPrompt)
  })

  test('Markdown agent records an omitted tools field before runtime expansion', () => {
    const agent = parseAgentFromMarkdown(
      '/tmp/markdown-all-tools-agent.md',
      '/tmp',
      {
        name: 'markdown-all-tools-agent',
        description: 'Markdown all-tools agent',
        memory: 'project',
      },
      'Use all available tools.',
      'projectSettings',
    )

    expect(Object.hasOwn(agent ?? {}, 'rawTools')).toBe(true)
    expect(agent?.rawTools).toBeUndefined()
    expect(agent?.tools).toBeUndefined()
  })
})
