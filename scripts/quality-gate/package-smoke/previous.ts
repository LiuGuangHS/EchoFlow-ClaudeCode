import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PRODUCT_IDENTITY } from '../../../src/utils/productIdentity.generated'

// Pin the original public binaries used for the 0.7.7 → 0.8.0 upgrade.
const digests = new Map([
  ['linux-arm64.AppImage', 'a0110ee586f56b3fcfb24cce7d3a840626d02c91ab772e1d5de2daee5b3a4b51'],
  ['linux-x86_64.AppImage', '75539cbc147e70b72bcfe79f192f1cde746d9813afcd9b64111f98959d848a1b'],
  ['mac-arm64.zip', '203fdbb9e2e500909f7aaa16298dd5d8481a48a447d303ec37ce549e5c8d5c69'],
  ['mac-x64.zip', 'b71efba6231f132f408073f4f4a327ab89ae91ad184840efbba08e479b51c558'],
  ['win-arm64.exe', 'b9d89a225371849651f012df86ce4288f7b66030110c26a103a90bd8e799c485'],
  ['win-x64.exe', '554731ec32a94ebb6220176b328135d15f4b089f70c73336e3e4dab262753634'],
])

export function upgradePackages(platform: string, arch: string) {
  assert.ok(arch === 'x64' || arch === 'arm64', 'Invalid upgrade architecture')
  const suffix = {
    linux: `linux-${arch === 'x64' ? 'x86_64' : arch}.AppImage`,
    darwin: `mac-${arch}.zip`,
    win32: `win-${arch}.exe`,
  }[platform]
  assert.ok(suffix, 'Unsupported upgrade platform')
  const sha256 = digests.get(suffix)
  assert.ok(sha256, 'Missing original installer digest')
  return {
    previous: `${PRODUCT_IDENTITY.storageName.replaceAll(' ', '-')}-0.7.7-${suffix}`,
    candidate: `${PRODUCT_IDENTITY.name.replaceAll(' ', '-')}-0.8.0-${suffix}`,
    sha256,
  }
}

export async function sha256File(file: string) {
  const hash = new Bun.CryptoHasher('sha256')
  for await (const chunk of Bun.file(file).stream()) hash.update(chunk)
  return hash.digest('hex')
}

if (import.meta.main) {
  const { RUNNER_TEMP, GITHUB_OUTPUT } = process.env
  assert.ok(RUNNER_TEMP && GITHUB_OUTPUT && process.env.GITHUB_ACTIONS === 'true')
  const arch = process.argv[2]
  assert.equal(process.arch, arch, 'Upgrade verification requires a native runner')
  const pkg = upgradePackages(process.platform, arch)
  const candidate = resolve('desktop/build-artifacts/electron', pkg.candidate)
  const candidateHash = await sha256File(candidate)
  const previous = join(mkdtempSync(join(RUNNER_TEMP, 'upgrade-')), pkg.previous)
  execFileSync('curl', [
    '--fail', '--location', '--proto', '=https', '--retry', '3', '--max-time', '300',
    '--silent', '--show-error', '--output', previous,
    `${PRODUCT_IDENTITY.repoUrl}/releases/download/v0.7.7/${pkg.previous}`,
  ], { stdio: 'inherit' })
  assert.equal(await sha256File(previous), pkg.sha256, 'Original installer SHA-256 mismatch')
  console.log(pkg.previous, pkg.sha256, pkg.candidate, candidateHash)
  appendFileSync(GITHUB_OUTPUT, `previous=${previous}\nprevious_sha256=${pkg.sha256}\ncandidate=${candidate}\ncandidate_sha256=${candidateHash}\n`)
}
