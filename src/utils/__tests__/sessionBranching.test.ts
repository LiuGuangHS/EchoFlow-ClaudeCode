import { describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SerializedMessage } from '../../types/logs.js'
import { createSessionBranch, deriveFirstPrompt, SessionBranchingError } from '../sessionBranching.js'

describe('sessionBranching', () => {
  it('gives CLI forks an independent native session and refuses external or future bindings before writing', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'session-branch-'))
    const sourceSessionId = crypto.randomUUID()
    const sourceTranscriptPath = join(cwd, sourceSessionId + '.jsonl')
    const turn = {
      type: 'user', sessionId: sourceSessionId, uuid: crypto.randomUUID(), parentUuid: null,
      timestamp: new Date().toISOString(), cwd, isSidechain: false, message: { role: 'user', content: 'Fork me' },
    }
    const cli = {
      schemaVersion: 1, driverId: 'legacy-echoflow-runtime', engineId: 'echoflow-agent', installationId: 'bundled',
      nativeSessionId: sourceSessionId, cwd, extension: { keep: true },
    }
    const fork = () => createSessionBranch({ sourceSessionId, sourceTranscriptPath })
    const seed = async (executionBinding: object) => {
      const meta = { type: 'session-meta', workDir: cwd, executionBinding }
      const text = JSON.stringify(meta) + '\n' + JSON.stringify(turn) + '\n'
      await writeFile(sourceTranscriptPath, text)
      return text
    }
    try {
      for (const binding of [{ ...cli, schemaVersion: 2 }, {
        ...cli, driverId: 'antigravity-acp', engineId: 'antigravity', installationId: 'system-agy',
      }]) {
        const before = await seed(binding)
        await expect(fork()).rejects.toMatchObject({ code: 'UNSUPPORTED_BINDING' })
        expect(await readdir(cwd)).toEqual([sourceSessionId + '.jsonl'])
        expect(await readFile(sourceTranscriptPath, 'utf8')).toBe(before)
      }
      const before = await seed(cli)
      const child = await fork()
      const records = (await readFile(child.forkPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      expect(child.sessionId).not.toBe(sourceSessionId)
      expect(records.find(entry => entry.type === 'session-meta').executionBinding).toEqual({ ...cli, nativeSessionId: child.sessionId })
      expect(await readFile(sourceTranscriptPath, 'utf8')).toBe(before)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('derives a compact branch title from multiline user text', () => {
    const message = {
      type: 'user',
      message: {
        role: 'user',
        content: '  first line\n\nsecond    line  ',
      },
    } as SerializedMessage

    expect(deriveFirstPrompt(message)).toBe('first line second line')
  })

  it('keeps branching errors identifiable by code', () => {
    const error = new SessionBranchingError(
      'INVALID_TARGET',
      'targetMessageId must reference a main conversation message',
    )

    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('SessionBranchingError')
    expect(error.code).toBe('INVALID_TARGET')
  })
})
