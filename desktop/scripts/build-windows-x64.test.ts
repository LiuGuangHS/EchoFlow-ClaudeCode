// @vitest-environment node

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

type DesktopPackage = {
  build?: {
    artifactName?: string
  }
}

const buildScript = readFileSync(
  path.resolve(import.meta.dirname, 'build-windows-x64.ps1'),
  'utf8',
)
const desktopPackage = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8'),
) as DesktopPackage

describe('Windows x64 package-smoke installer contract', () => {
  it('passes the current electron-builder installer name to metadata verification', () => {
    const artifactName = desktopPackage.build?.artifactName
    expect(artifactName).toBe('EchoFlow-AgentMates-${version}-${os}-${arch}.${ext}')

    const windowsInstallerName = artifactName!
      .replace('${version}', '$version')
      .replace('${os}', 'win')
      .replace('${arch}', 'x64')
      .replace('${ext}', 'exe')

    expect(buildScript).toContain(
      `$installer = Join-Path $canonicalOutputDir "${windowsInstallerName}"`,
    )
    expect(buildScript).not.toContain('EchoFlow-Code-$version-win-x64.exe')
  })
})
