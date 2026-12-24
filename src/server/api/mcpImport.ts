import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  addMcpConfig, readProjectMcpJsonSnapshot, resolveProjectMcpDirectorySync, validateMcpConfigForWrite,
} from '../../services/mcp/config.js'
import type { McpServerConfig } from '../../services/mcp/types.js'
import { getCurrentProjectConfig, getGlobalConfig } from '../../utils/config.js'
import { getCwd, runWithCwdOverride } from '../../utils/cwd.js'
import { ApiError } from '../middleware/errorHandler.js'

type Scope = 'local' | 'project' | 'user'
type CheckHost = (name: string, config: McpServerConfig, cwd: string) => Promise<boolean>

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function readTarget(scope: Scope): Record<string, unknown> {
  if (scope === 'project') return readProjectMcpJsonSnapshot(join(getCwd(), '.mcp.json')).servers
  const settings = scope === 'user' ? getGlobalConfig() : getCurrentProjectConfig(getCwd())
  return settings.mcpServers ?? {}
}

async function validateEntry(name: string, raw: unknown, checkHost: CheckHost) {
  if (!isRecord(raw) || Object.hasOwn(Object.prototype, name) || name === 'prototype' || name === 'ide') return
  const config = await validateMcpConfigForWrite(name, raw)
  // The schema strips extra keys. Importing such an entry could silently
  // change how a server starts or authenticates. Only default missing args.
  if (config.type === 'http' || config.type === 'sse') {
    const url = new URL(config.url)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
    if ((config.oauth?.callbackPort ?? 0) > 65535) return
    if (!isDeepStrictEqual(raw, config)) return
  } else if ('command' in config) {
    if (!config.command.trim() || !isDeepStrictEqual({ args: [], ...raw }, config)) return
    if (!await checkHost(name, config, getCwd())) return
  } else {
    return
  }
  return config
}

export async function importMcpServers(
  action: 'preview' | 'apply',
  body: Record<string, unknown>,
  checkHost: CheckHost,
): Promise<Response> {
  const { scope, config } = body
  if (scope !== 'local' && scope !== 'project' && scope !== 'user') throw ApiError.badRequest('Invalid MCP scope')
  if (!isRecord(config) || !isRecord(config.mcpServers)) throw ApiError.badRequest('Expected mcpServers')
  const entries = Object.entries(config.mcpServers)
  if (!entries.length || entries.length > 100 || (action === 'apply' && entries.length !== 1)
    || Buffer.byteLength(JSON.stringify(config)) > 1024 * 1024) {
    throw ApiError.badRequest('Invalid MCP import size')
  }

  let target = getCwd()
  if (scope !== 'user') {
    try {
      if (typeof body.cwd !== 'string') throw new Error()
      target = resolveProjectMcpDirectorySync(body.cwd)
    } catch {
      throw ApiError.badRequest('Invalid MCP import project')
    }
  }

  return runWithCwdOverride(target, async () => {
    let before: Record<string, unknown>
    try {
      before = readTarget(scope)
    } catch {
      throw ApiError.badRequest('Cannot read MCP import target')
    }
    const items = []
    for (const [name, raw] of entries) {
      const entry = await validateEntry(name, raw, checkHost).catch(() => undefined)
      const transport = entry ? entry.type ?? 'stdio' : undefined
      if (!entry) {
        items.push({ name, status: 'invalid' })
      } else if (Object.hasOwn(before, name)) {
        items.push({ name, transport, status: 'conflict' })
      } else if (action === 'preview') {
        items.push({ name, transport, status: 'add' })
      } else {
        // Registration may succeed even when a later step fails. Read the
        // exact scope again, without the effective view's precedence rules.
        try {
          await addMcpConfig(name, entry, scope)
        } catch {
          // The file can already be committed when project registration fails.
        }
        const after = readTarget(scope)
        let status = 'failed'
        if (Object.hasOwn(after, name)) {
          status = isDeepStrictEqual(after[name], entry) ? 'added' : 'conflict'
        }
        items.push({ name, transport, status })
      }
    }
    return Response.json({ items })
  })
}
