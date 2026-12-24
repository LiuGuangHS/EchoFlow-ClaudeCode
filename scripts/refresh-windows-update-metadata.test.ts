import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, describe, expect, test } from 'bun:test'
import { parse, stringify } from 'yaml'
import { rebuildWindowsInstallerBlockmap, refreshWindowsUpdateMetadata } from './refresh-windows-update-metadata'

const directories: string[] = []
function tempDir() {
  const directory = mkdtempSync(join(tmpdir(), 'agentmates-signed-windows-metadata-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function writeBlockmap(installerPath: string, name = basename(installerPath)) {
  const installer = readFileSync(installerPath)
  const checksum = createHash('sha256').update(installer).digest('hex')
  writeFileSync(`${installerPath}.blockmap`, gzipSync(JSON.stringify({
    version: '2',
    files: [{ name, offset: 0, checksums: [checksum], sizes: [installer.length] }],
  })))
}

describe('signed Windows update metadata refresh', () => {
  test('verifies unsigned candidate bytes and the packaged updater configuration without rewriting them', async () => {
    const dir = tempDir()
    const name = 'EchoFlow-Code-0.9.0-win-x64.exe'
    const installerPath = join(dir, name)
    const metadataPath = join(dir, 'latest.yml')
    const appUpdatePath = join(dir, 'app-update.yml')
    const bytes = Buffer.from('unsigned candidate')
    const sha512 = createHash('sha512').update(bytes).digest('base64')
    const metadata = stringify({ version: '0.9.0', files: [{ url: name, sha512, size: bytes.length }], path: name, sha512 })
    const publish = JSON.parse(readFileSync('desktop/package.json', 'utf8')).build.publish[0]
    writeFileSync(installerPath, bytes)
    writeBlockmap(installerPath)
    writeFileSync(metadataPath, metadata)
    const verify = () => Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/refresh-windows-update-metadata.ts',
      '--verify-only', '--installer', installerPath, '--metadata', metadataPath, '--app-update', appUpdatePath])
    for (const config of [{ ...publish, repo: 'other' }, { ...publish, publisherName: ['signed-only'] }]) {
      writeFileSync(appUpdatePath, stringify(config))
      expect(verify().exitCode).toBe(1)
    }
    writeFileSync(appUpdatePath, stringify(publish))
    expect(verify().exitCode).toBe(0)
    expect(readFileSync(metadataPath, 'utf8')).toBe(metadata)
    const stale = metadata.replaceAll(sha512, 'stale')
    writeFileSync(metadataPath, stale)
    expect(verify().exitCode).toBe(1)
    expect(readFileSync(metadataPath, 'utf8')).toBe(stale)
  })

  // The policy-only lane installs root dependencies. Exercise the locked builder
  // wherever desktop packaging is available, including both native runners.
  test.skipIf(!existsSync('desktop/node_modules/app-builder-lib/out/util/appBuilder.js'))(
    'refreshes a real app-builder map and rejects a stale map of the same size', async () => {
      const dir = tempDir()
      const installerName = 'EchoFlow-Code-0.9.0-win-arm64.exe'
      const installerPath = join(dir, installerName)
      const metadataPath = join(dir, 'latest.yml')
      const installer = Buffer.alloc(256 * 1024, 42)
      writeFileSync(installerPath, installer)
      writeFileSync(metadataPath, `version: 0.9.0\nfiles:\n  - url: ${installerName}\npath: ${installerName}\n`)
      await rebuildWindowsInstallerBlockmap(installerPath)
      const result = await refreshWindowsUpdateMetadata({ installerPath, metadataPath })
      expect(result.sha512).toBe(createHash('sha512').update(installer).digest('base64'))
      const refreshed = readFileSync(metadataPath, 'utf8')
      expect(parse(refreshed).files[0]).toEqual({ url: installerName, sha512: result.sha512, size: installer.length })
      installer[0] = 1
      writeFileSync(installerPath, installer)
      await expect(refreshWindowsUpdateMetadata({ installerPath, metadataPath })).rejects.toThrow(/blockmap/)
      expect(readFileSync(metadataPath, 'utf8')).toBe(refreshed)
    },
  )

  test('rejects a legacy blockmap with a different same-length payload', async () => {
    const dir = tempDir()
    const name = 'EchoFlow-Code-0.9.0-win-x64.exe'
    const installerPath = join(dir, name)
    const metadataPath = join(dir, 'latest.yml')
    const metadata = `version: 0.9.0\nfiles:\n  - url: ${name}\npath: ${name}\n`
    writeFileSync(metadataPath, metadata)
    writeFileSync(installerPath, 'version-one')
    writeBlockmap(installerPath)
    writeFileSync(installerPath, 'version-two')
    await expect(refreshWindowsUpdateMetadata({ installerPath, metadataPath })).rejects.toThrow(/blockmap/)
    expect(readFileSync(metadataPath, 'utf8')).toBe(metadata)
  })

  test('replaces the unsigned installer checksum and size while preserving release metadata', async () => {
    const dir = tempDir()
    const installerName = 'Claude-Code-Haha-0.5.5-win-x64.exe'
    const installerPath = join(dir, installerName)
    const metadataPath = join(dir, 'latest.yml')
    const installer = Buffer.from('signed installer bytes')
    writeFileSync(installerPath, installer)
    writeBlockmap(installerPath, installerName)
    writeFileSync(metadataPath, `
version: 0.5.5
files:
  - url: ${installerName}
    sha512: unsigned-checksum
    sha2: stale-sha256
    size: 1
path: ${installerName}
sha512: unsigned-checksum
sha2: stale-sha256
releaseDate: '2026-08-23T00:00:00.000Z'
`.trimStart())

    const result = await refreshWindowsUpdateMetadata({ installerPath, metadataPath })
    const expectedSha512 = createHash('sha512').update(installer).digest('base64')
    const metadata = parse(readFileSync(metadataPath, 'utf8')) as {
      files: Array<{ sha512: string, sha2?: string, size: number }>
      sha512: string
      sha2?: string
      releaseDate: string
    }

    expect(result).toEqual({
      installerName,
      sha512: expectedSha512,
      size: installer.length,
    })
    expect(metadata.files[0]).toMatchObject({
      sha512: expectedSha512,
      size: installer.length,
    })
    expect(metadata.files[0].sha2).toBeUndefined()
    expect(metadata.sha512).toBe(expectedSha512)
    expect(metadata.sha2).toBeUndefined()
    expect(metadata.releaseDate).toBe('2026-08-23T00:00:00.000Z')
  })

  test('rejects metadata that does not point at the signed installer', async () => {
    const dir = tempDir()
    const installerPath = join(dir, 'Claude-Code-Haha-0.5.5-win-arm64.exe')
    const metadataPath = join(dir, 'latest.yml')
    writeFileSync(installerPath, 'signed')
    writeBlockmap(installerPath)
    writeFileSync(metadataPath, `
version: 0.5.5
files:
  - url: different-installer.exe
    sha512: old
path: different-installer.exe
sha512: old
`.trimStart())

    await expect(refreshWindowsUpdateMetadata({ installerPath, metadataPath }))
      .rejects.toThrow('Expected exactly one update file')
  })

  test('rejects metadata containing multiple files even when one matches', async () => {
    const dir = tempDir()
    const installerName = 'Claude-Code-Haha-0.5.5-win-x64.exe'
    const installerPath = join(dir, installerName)
    const metadataPath = join(dir, 'latest.yml')
    writeFileSync(installerPath, 'signed installer bytes')
    writeBlockmap(installerPath, installerName)
    const metadata = `
version: 0.5.5
files:
  - url: ${installerName}
    sha512: unsigned-checksum
    size: 1
  - url: another-installer.exe
    sha512: another-checksum
    size: 2
path: ${installerName}
sha512: unsigned-checksum
releaseDate: '2026-08-23T00:00:00.000Z'
`.trimStart()
    writeFileSync(metadataPath, metadata)

    await expect(refreshWindowsUpdateMetadata({ installerPath, metadataPath })).rejects.toThrow(
      'exactly one update file',
    )
    expect(readFileSync(metadataPath, 'utf8')).toBe(metadata)
  })

  test('rejects missing or malformed blockmaps without changing metadata', async () => {
    for (const blockmap of [null, Buffer.from('not gzip')]) {
      const dir = tempDir()
      const installerName = 'EchoFlow-Code-0.5.5-win-x64.exe'
      const installerPath = join(dir, installerName)
      const metadataPath = join(dir, 'latest.yml')
      const metadata = `version: 0.5.5\nfiles:\n  - url: ${installerName}\npath: ${installerName}\n`
      writeFileSync(installerPath, 'signed installer')
      writeFileSync(metadataPath, metadata)
      if (blockmap) writeFileSync(`${installerPath}.blockmap`, blockmap)

      await expect(refreshWindowsUpdateMetadata({ installerPath, metadataPath })).rejects.toThrow()
      expect(readFileSync(metadataPath, 'utf8')).toBe(metadata)
    }
  })

  test('rejects blockmaps not describing the final installer without changing metadata', async () => {
    for (const mismatch of ['wrong-name', 'wrong-size']) {
      const dir = tempDir()
      const installerName = 'EchoFlow-Code-0.5.5-win-x64.exe'
      const installerPath = join(dir, installerName)
      const metadataPath = join(dir, 'latest.yml')
      const metadata = `version: 0.5.5\nfiles:\n  - url: ${installerName}\npath: ${installerName}\n`
      writeFileSync(installerPath, 'signed installer')
      writeBlockmap(installerPath, mismatch === 'wrong-name' ? 'another-installer.exe' : installerName)
      if (mismatch === 'wrong-size') {
        const blockmap = JSON.parse(gunzipSync(readFileSync(`${installerPath}.blockmap`)).toString())
        blockmap.files[0].sizes[0] += 1
        writeFileSync(`${installerPath}.blockmap`, gzipSync(JSON.stringify(blockmap)))
      }
      writeFileSync(metadataPath, metadata)

      await expect(refreshWindowsUpdateMetadata({ installerPath, metadataPath })).rejects.toThrow()
      expect(readFileSync(metadataPath, 'utf8')).toBe(metadata)
    }
  })
})
