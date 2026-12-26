import * as fs from 'node:fs'
import * as path from 'node:path'
import { LEGACY_SIDECAR_PREFIX } from '../shared/brandCompatibility.js'
import { isInBundledMode } from './bundledMode.js'
import { validateUuid } from './uuid.js'

export function isMobileTestSidecar(): boolean {
  // A standalone build without embedded assets still runs from Bun's virtual filesystem.
  return path.basename(process.execPath) === 'libagentmates-sidecar.so' &&
    (isInBundledMode() || import.meta.url.startsWith('file:///$bunfs/'))
}

export function mobileTestInstanceId(): string | null {
  return isMobileTestSidecar() ? validateUuid(process.env.ECHOFLOW_MOBILE_TEST_INSTANCE) : null
}

export type ClaudeCliLauncher = {
  command: string
  kind: 'script' | 'sidecar' | 'binary'
  requiresAppRoot: boolean
}

export function resolveBundledCliPathFromExecPath(
  execPath: string = process.execPath,
): string | null {
  const execName = path.basename(execPath)

  if (execPath === process.execPath && mobileTestInstanceId()) return execPath

  if ((execName.startsWith('agentmates-sidecar') || execName.startsWith(LEGACY_SIDECAR_PREFIX))) {
    return execPath
  }

  if (execName.startsWith('claude-server')) {
    const bundledCliPath = path.join(
      path.dirname(execPath),
      execName.replace(/^claude-server/, 'claude-cli'),
    )
    return fs.existsSync(bundledCliPath) ? bundledCliPath : null
  }

  return null
}

export function resolveClaudeCliLauncher(options?: {
  cliPath?: string | null
  execPath?: string
}): ClaudeCliLauncher | null {
  if (mobileTestInstanceId()) {
    return { command: process.execPath, kind: 'sidecar', requiresAppRoot: true }
  }

  const command =
    options?.cliPath || resolveBundledCliPathFromExecPath(options?.execPath)

  if (!command) {
    return null
  }

  if (/\.(?:[cm]?[jt]s|tsx?)$/i.test(command)) {
    return {
      command,
      kind: 'script',
      requiresAppRoot: false,
    }
  }

  const cliBaseName = path.basename(command)
  if ((cliBaseName.startsWith('agentmates-sidecar') || cliBaseName.startsWith(LEGACY_SIDECAR_PREFIX))) {
    return {
      command,
      kind: 'sidecar',
      requiresAppRoot: true,
    }
  }

  if (cliBaseName.startsWith('claude-cli')) {
    return {
      command,
      kind: 'binary',
      requiresAppRoot: true,
    }
  }

  return {
    command,
    kind: 'binary',
    requiresAppRoot: false,
  }
}

export function buildClaudeCliArgs(
  launcher: ClaudeCliLauncher,
  baseArgs: string[],
  appRoot: string | undefined = process.env.CLAUDE_APP_ROOT,
): string[] {
  if (launcher.kind === 'script') {
    return ['bun', launcher.command, ...baseArgs]
  }

  if (launcher.kind === 'sidecar') {
    return appRoot
      ? [launcher.command, 'cli', '--app-root', appRoot, ...baseArgs]
      : [launcher.command, 'cli', ...baseArgs]
  }

  if (launcher.requiresAppRoot && appRoot) {
    return [launcher.command, '--app-root', appRoot, ...baseArgs]
  }

  return [launcher.command, ...baseArgs]
}
