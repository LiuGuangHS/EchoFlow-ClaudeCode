const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const filename = 'libagentmates-sidecar.so'
const target = 'bun-linux-arm64-android'
const bunVersion = '1.4.3'
const androidBunSha256 = '2b5881c336d40ec07543f680a0c41047a113993e6e15ff904255a58597d3f8d2'

function digest(binary) {
  return createHash('sha256').update(binary).digest('hex')
}

function checkAndroidElf(binary) {
  if (binary.length < 64 || binary.toString('hex', 0, 6) !== '7f454c460201' ||
      binary.readUInt16LE(16) !== 3 || binary.readUInt16LE(18) !== 183 ||
      binary.readBigUInt64LE(24) === 0n ||
      !binary.subarray(0, 4096).includes('/system/bin/linker64\0')) {
    throw new Error('Expected an Android ARM64 ELF executable')
  }
}

function readAndroidRuntime(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  if (manifest?.protocol !== 1 || manifest.target !== target ||
      manifest.bun !== bunVersion || manifest.inputSha256 !== androidBunSha256)
    throw new Error('Invalid mobile test runtime manifest')
  const binary = readFileSync(join(dir, filename))
  checkAndroidElf(binary)
  if (binary.length !== manifest.size || digest(binary) !== manifest.sha256)
    throw new Error('Mobile test runtime size or SHA-256 mismatch')
  return binary
}

module.exports = { filename, target, bunVersion, androidBunSha256, digest, checkAndroidElf, readAndroidRuntime }
