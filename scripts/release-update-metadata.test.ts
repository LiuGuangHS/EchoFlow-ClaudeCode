import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse, stringify } from 'yaml'
import { mergeUpdateMetadataArtifacts } from './release-update-metadata'

const directories: string[] = []
function tempDir() {
  const directory = mkdtempSync(join(tmpdir(), 'agentmates-release-metadata-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function writeYaml(path: string, content: string) {
  writeFileSync(path, content.trimStart().replace(/^ {6}/gm, ''))
}

describe('release update metadata merge', () => {
  test('rejects mixed platform versions before writing any channel', () => {
    const metadataDir = tempDir()
    const outDir = tempDir()
    writeFileSync(join(metadataDir, 'latest.yml'), stringify({ version: '0.9.0', path: 'win.exe', sha512: 'x' }))
    writeFileSync(join(metadataDir, 'latest-linux.yml'), stringify({ version: '0.7.7', path: 'linux.AppImage', sha512: 'y' }))
    expect(() => mergeUpdateMetadataArtifacts({ metadataDir, outDir })).toThrow('different versions')
    expect(readdirSync(outDir)).toEqual([])
  })

  test('checks the final asset bytes and architecture layout across all channels', async () => {
    const metadataDir = tempDir()
    const assetsDir = tempDir()
    const outDir = tempDir()
    const version = '0.9.0'
    const files = ['x64', 'arm64'].map(arch => {
      const url = 'EchoFlow-AgentMates-' + version + '-win-' + arch + '.exe'
      writeFileSync(join(assetsDir, url), arch)
      return { url, size: arch.length, sha512: createHash('sha512').update(arch).digest('base64') }
    })
    const channel = join(metadataDir, 'latest.yml')
    const run = async () => {
      const proc = Bun.spawn([process.execPath, '--no-env-file', 'scripts/release-update-metadata.ts',
        '--metadata-dir', metadataDir, '--out-dir', outDir, '--assets-dir', assetsDir, '--version', version],
      { stdout: 'pipe', stderr: 'pipe' })
      const [code, error] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
      return { code, error }
    }
    writeFileSync(channel, stringify({ version, files: files.slice(0, 1) }))
    expect(await run()).toMatchObject({ code: 1, error: expect.stringContaining('arm64.exe') })
    writeFileSync(channel, stringify({ version, files }))
    for (const [name, suffixes] of Object.entries({
      'latest-mac.yml': ['mac-x64.zip', 'mac-arm64.zip', 'mac-arm64.dmg'],
      'latest-linux.yml': ['linux-x86_64.AppImage', 'linux-amd64.deb', 'linux-x86_64.rpm'],
      'latest-linux-arm64.yml': ['linux-arm64.AppImage', 'linux-arm64.deb', 'linux-aarch64.rpm'],
    })) {
      const artifacts = suffixes.map(suffix => {
        const url = 'EchoFlow-AgentMates-' + version + '-' + suffix
        writeFileSync(join(assetsDir, url), suffix)
        return { url, size: suffix.length, sha512: createHash('sha512').update(suffix).digest('base64') }
      })
      writeFileSync(join(metadataDir, name), stringify({ version, files: artifacts }))
    }
    expect(await run()).toEqual({ code: 0, error: '' })
    expect(readdirSync(outDir).sort()).toEqual(['latest-linux-arm64.yml', 'latest-linux.yml', 'latest-mac.yml', 'latest.yml'])
    writeFileSync(join(assetsDir, files[1]!.url), 'ARM64')
    expect(await run()).toMatchObject({ code: 1, error: expect.stringContaining('SHA-512') })
  })

  test('blocks an absent Windows channel and swapped Windows matrix labels before writing', async () => {
    const metadataDir = tempDir()
    const assetsDir = tempDir()
    const outDir = tempDir()
    const version = '0.9.0'
    const writeLane = (label: string, suffix: string) => {
      const url = `EchoFlow-AgentMates-${version}-${suffix}`
      writeFileSync(join(assetsDir, url), suffix)
      const file = { url, size: suffix.length, sha512: createHash('sha512').update(suffix).digest('base64') }
      writeFileSync(join(metadataDir, label), stringify({ version, files: [file], path: url, sha512: file.sha512 }))
    }
    const run = async () => {
      const proc = Bun.spawn([process.execPath, '--no-env-file', 'scripts/release-update-metadata.ts',
        '--metadata-dir', metadataDir, '--out-dir', outDir, '--assets-dir', assetsDir, '--version', version],
      { stdout: 'pipe', stderr: 'pipe' })
      const [code, error] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
      return { code, error }
    }
    writeLane('latest-linux-Linux-x64.yml', 'linux-x86_64.AppImage')
    writeLane('latest-linux-arm64-Linux-ARM64.yml', 'linux-arm64.AppImage')
    expect(await run()).toMatchObject({ code: 1, error: expect.stringContaining('latest.yml') })
    expect(readdirSync(outDir)).toEqual([])
    writeLane('latest-Windows-x64.yml', 'win-arm64.exe')
    writeLane('latest-Windows-ARM64.yml', 'win-x64.exe')
    expect(await run()).toMatchObject({ code: 1, error: expect.stringContaining('Windows') })
    expect(readdirSync(outDir)).toEqual([])
    writeLane('latest-Windows-x64.yml', 'win-x64.exe')
    writeLane('latest-Windows-ARM64.yml', 'win-arm64.exe')
    expect(await run()).toEqual({ code: 0, error: '' })
    expect(parse(readFileSync(join(outDir, 'latest.yml'), 'utf8')).files.map((file: { url: string }) => file.url))
      .toEqual(['EchoFlow-AgentMates-0.9.0-win-x64.exe', 'EchoFlow-AgentMates-0.9.0-win-arm64.exe'])
  })

  test('merges namespaced macOS x64 and arm64 metadata into standard latest-mac.yml', () => {
    const inputDir = tempDir()
    const outputDir = tempDir()

    writeYaml(join(inputDir, 'latest-mac-macOS-ARM64.yml'), `
      version: 0.3.2
      files:
        - url: Claude-Code-Haha-0.3.2-arm64.zip
          sha512: arm64-checksum
          size: 222
      path: Claude-Code-Haha-0.3.2-arm64.zip
      sha512: arm64-checksum
      releaseDate: '2026-06-01T02:00:00.000Z'
    `)
    writeYaml(join(inputDir, 'latest-mac-macOS-x64.yml'), `
      version: 0.3.2
      files:
        - url: Claude-Code-Haha-0.3.2-x64.zip
          sha512: x64-checksum
          size: 111
      path: Claude-Code-Haha-0.3.2-x64.zip
      sha512: x64-checksum
      releaseDate: '2026-06-01T01:00:00.000Z'
    `)

    const result = mergeUpdateMetadataArtifacts({ metadataDir: inputDir, outDir: outputDir })
    expect(result.writtenFiles.map(file => file.endsWith('latest-mac.yml'))).toContain(true)

    const merged = parse(readFileSync(join(outputDir, 'latest-mac.yml'), 'utf8')) as {
      files: Array<{ url: string, sha512: string, size: number }>
      path: string
      sha512: string
      releaseDate: string
    }

    expect(merged.files.map(file => file.url)).toEqual([
      'Claude-Code-Haha-0.3.2-x64.zip',
      'Claude-Code-Haha-0.3.2-arm64.zip',
    ])
    expect(merged.path).toBe('Claude-Code-Haha-0.3.2-x64.zip')
    expect(merged.sha512).toBe('x64-checksum')
    expect(merged.releaseDate).toBe('2026-06-01T02:00:00.000Z')
  })

  test('keeps macOS zip metadata primary when each architecture has dmg and zip files', () => {
    const inputDir = tempDir()
    const outputDir = tempDir()

    writeYaml(join(inputDir, 'latest-mac-macOS-ARM64.yml'), `
      version: 0.3.2
      files:
        - url: Claude-Code-Haha-0.3.2-arm64.dmg
          sha512: arm64-dmg-checksum
          size: 444
        - url: Claude-Code-Haha-0.3.2-arm64.zip
          sha512: arm64-zip-checksum
          size: 333
      path: Claude-Code-Haha-0.3.2-arm64.zip
      sha512: arm64-zip-checksum
    `)
    writeYaml(join(inputDir, 'latest-mac-macOS-x64.yml'), `
      version: 0.3.2
      files:
        - url: Claude-Code-Haha-0.3.2-x64.dmg
          sha512: x64-dmg-checksum
          size: 222
        - url: Claude-Code-Haha-0.3.2-x64.zip
          sha512: x64-zip-checksum
          size: 111
      path: Claude-Code-Haha-0.3.2-x64.zip
      sha512: x64-zip-checksum
    `)

    mergeUpdateMetadataArtifacts({ metadataDir: inputDir, outDir: outputDir })

    const merged = parse(readFileSync(join(outputDir, 'latest-mac.yml'), 'utf8')) as {
      files: Array<{ url: string, sha512: string }>
      path: string
      sha512: string
    }

    expect(merged.files.map(file => file.url)).toEqual([
      'Claude-Code-Haha-0.3.2-x64.zip',
      'Claude-Code-Haha-0.3.2-x64.dmg',
      'Claude-Code-Haha-0.3.2-arm64.zip',
      'Claude-Code-Haha-0.3.2-arm64.dmg',
    ])
    expect(merged.path).toBe('Claude-Code-Haha-0.3.2-x64.zip')
    expect(merged.sha512).toBe('x64-zip-checksum')
  })

  test('restores standard linux channel names for x64 and arm64 metadata', () => {
    const inputDir = tempDir()
    const outputDir = tempDir()

    writeYaml(join(inputDir, 'latest-linux-Linux-x64.yml'), `
      version: 0.3.2
      files:
        - url: Claude-Code-Haha-0.3.2-x64.AppImage
          sha512: linux-x64-checksum
          size: 111
      path: Claude-Code-Haha-0.3.2-x64.AppImage
      sha512: linux-x64-checksum
    `)
    writeYaml(join(inputDir, 'latest-linux-Linux-ARM64.yml'), `
      version: 0.3.2
      files:
        - url: Claude-Code-Haha-0.3.2-arm64.AppImage
          sha512: linux-arm64-checksum
          size: 222
      path: Claude-Code-Haha-0.3.2-arm64.AppImage
      sha512: linux-arm64-checksum
    `)

    mergeUpdateMetadataArtifacts({ metadataDir: inputDir, outDir: outputDir })

    const x64 = parse(readFileSync(join(outputDir, 'latest-linux.yml'), 'utf8')) as { path: string }
    const arm64 = parse(readFileSync(join(outputDir, 'latest-linux-arm64.yml'), 'utf8')) as { path: string }
    expect(x64.path).toBe('Claude-Code-Haha-0.3.2-x64.AppImage')
    expect(arm64.path).toBe('Claude-Code-Haha-0.3.2-arm64.AppImage')
  })

  test('keeps Linux AppImage as primary update artifact when deb and rpm are also published', () => {
    const inputDir = tempDir()
    const outputDir = tempDir()

    writeYaml(join(inputDir, 'latest-linux-Linux-x64.yml'), `
      version: 0.3.2
      files:
        - url: Claude-Code-Haha-0.3.2-linux-amd64.deb
          sha512: linux-deb-checksum
          size: 222
        - url: Claude-Code-Haha-0.3.2-linux-x86_64.AppImage
          sha512: linux-appimage-checksum
          size: 111
        - url: Claude-Code-Haha-0.3.2-linux-x86_64.rpm
          sha512: linux-rpm-checksum
          size: 333
      path: Claude-Code-Haha-0.3.2-linux-amd64.deb
      sha512: linux-deb-checksum
    `)

    mergeUpdateMetadataArtifacts({ metadataDir: inputDir, outDir: outputDir })

    const x64 = parse(readFileSync(join(outputDir, 'latest-linux.yml'), 'utf8')) as {
      files: Array<{ url: string, sha512: string }>
      path: string
      sha512: string
    }
    expect(x64.files.map(file => file.url)).toEqual([
      'Claude-Code-Haha-0.3.2-linux-x86_64.AppImage',
      'Claude-Code-Haha-0.3.2-linux-amd64.deb',
      'Claude-Code-Haha-0.3.2-linux-x86_64.rpm',
    ])
    expect(x64.path).toBe('Claude-Code-Haha-0.3.2-linux-x86_64.AppImage')
    expect(x64.sha512).toBe('linux-appimage-checksum')
  })

  test('restores standard Windows channel metadata after matrix namespacing', () => {
    const inputDir = tempDir()
    const outputDir = tempDir()

    writeYaml(join(inputDir, 'latest-Windows-x64.yml'), `
      version: 0.3.2
      files:
        - url: Claude-Code-Haha-0.3.2-win-x64.exe
          sha512: win-checksum
          size: 333
      path: Claude-Code-Haha-0.3.2-win-x64.exe
      sha512: win-checksum
    `)
    writeYaml(join(inputDir, 'latest-Windows-ARM64.yml'), `
      version: 0.3.2
      files:
        - url: Claude-Code-Haha-0.3.2-win-arm64.exe
          sha512: win-arm64-checksum
          size: 222
      path: Claude-Code-Haha-0.3.2-win-arm64.exe
      sha512: win-arm64-checksum
    `)

    mergeUpdateMetadataArtifacts({ metadataDir: inputDir, outDir: outputDir })

    const windows = parse(readFileSync(join(outputDir, 'latest.yml'), 'utf8')) as {
      files: Array<{ url: string, sha512: string }>
      path: string
      sha512: string
    }
    expect(windows.files.map(file => file.url)).toEqual([
      'Claude-Code-Haha-0.3.2-win-x64.exe',
      'Claude-Code-Haha-0.3.2-win-arm64.exe',
    ])
    expect(windows.path).toBe('Claude-Code-Haha-0.3.2-win-x64.exe')
    expect(windows.sha512).toBe('win-checksum')
  })

  test('rejects metadata groups with mixed app versions', () => {
    const inputDir = tempDir()
    const outputDir = tempDir()

    writeYaml(join(inputDir, 'latest-mac-macOS-x64.yml'), `
      version: 0.3.2
      files:
        - url: Claude-Code-Haha-0.3.2-x64.zip
          sha512: x64-checksum
    `)
    writeYaml(join(inputDir, 'latest-mac-macOS-ARM64.yml'), `
      version: 0.3.3
      files:
        - url: Claude-Code-Haha-0.3.3-arm64.zip
          sha512: arm64-checksum
    `)

    expect(() => mergeUpdateMetadataArtifacts({ metadataDir: inputDir, outDir: outputDir }))
      .toThrow('Cannot merge update metadata with different versions')
  })
})
