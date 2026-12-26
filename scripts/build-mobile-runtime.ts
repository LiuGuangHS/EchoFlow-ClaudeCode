#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  androidBunSha256, bunVersion, checkAndroidElf, digest, filename, target,
} from '../mobile/plugins/localRuntimeArtifact.js'

// Optional desktop integrations have no Android binaries. Keep them lazy.
const external = [
  '@opentelemetry/exporter-*', '@aws-sdk/client-bedrock', '@aws-sdk/client-sts',
  '@anthropic-ai/bedrock-sdk', '@anthropic-ai/foundry-sdk', '@anthropic-ai/vertex-sdk',
  '@azure/identity', '@anthropic-ai/mcpb', 'fflate', 'sharp', 'react-devtools-core',
]

export async function buildMobileRuntime(input: string, output: string) {
  const { packageManager } = JSON.parse(readFileSync(join(import.meta.dir, '../package.json'), 'utf8'))
  if (packageManager !== 'bun@' + bunVersion || Bun.version !== bunVersion)
    throw new Error('Mobile runtime requires the pinned Bun ' + bunVersion)
  const host = input === '--linux-smoke'
  if (host && (process.platform !== 'linux' || process.arch !== 'x64'))
    throw new Error('Host smoke requires Linux x64')
  if (!host && !isAbsolute(input)) throw new Error('Expected absolute path to Android Bun')
  const executablePath = host ? process.execPath : input
  const inputSha256 = digest(readFileSync(executablePath))
  if (!host && inputSha256 !== androidBunSha256)
    throw new Error('Android Bun SHA-256 mismatch')

  const buildTarget = host ? 'bun-linux-x64' : target
  mkdirSync(dirname(output), { recursive: true })
  const staging = mkdtempSync(join(dirname(output), '.mobile-build-'))
  try {
    const outfile = join(staging, filename)
    const result = await Bun.build({
      entrypoints: [join(import.meta.dir, 'quality-gate/mock-llm/mobileRuntime.ts')],
      target: 'bun',
      features: ['TRANSCRIPT_CLASSIFIER'],
      minify: true,
      external,
      compile: {
        // The 1.4.3 compiler accepts Android with an explicit runtime image.
        target: buildTarget as Bun.Build.CompileTarget,
        executablePath,
        outfile,
        autoloadDotenv: false,
        autoloadBunfig: false,
        autoloadTsconfig: true,
        autoloadPackageJson: true,
      },
    })
    if (!result.success) throw new Error(result.logs.map(log => log.message).join('\n'))
    const binary = readFileSync(outfile)
    if (!host) checkAndroidElf(binary)
    const manifest = {
      protocol: 1, target: buildTarget, bun: Bun.version, inputSha256,
      sha256: digest(binary), size: binary.length, external,
    }
    writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    renameSync(staging, output)
    return manifest
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const [, , input, output] = process.argv
  if (!input || !output || process.argv.length !== 4)
    throw new Error('Usage: bun scripts/build-mobile-runtime.ts <absolute-android-bun-path | --linux-smoke> <new-output-dir>')
  const result = await buildMobileRuntime(input, resolve(output))
  console.log(result.target, result.size, result.sha256)
}
