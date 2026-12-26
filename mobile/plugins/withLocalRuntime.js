const { withDangerousMod } = require('expo/config-plugins')
const { mkdirSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const { randomUUID } = require('node:crypto')
const { join } = require('node:path')
const { filename, readAndroidRuntime } = require('./localRuntimeArtifact')

function installTestRuntime(androidRoot, dir) {
  const abi = join(androidRoot, 'app/src/main/jniLibs/arm64-v8a')
  const destination = join(abi, filename)
  if (!dir) {
    // Also handle a non-clean prebuild following a local experiment.
    rmSync(destination, { force: true })
    return
  }
  const binary = readAndroidRuntime(dir)
  mkdirSync(abi, { recursive: true })
  const staging = join(abi, '.' + randomUUID())
  try {
    writeFileSync(staging, binary, { flag: 'wx', mode: 0o755 })
    renameSync(staging, destination)
  } finally {
    rmSync(staging, { force: true })
  }
}

function withLocalRuntime(config) {
  return withDangerousMod(config, [
    'android',
    async (next) => {
      const dir = process.env.ECHOFLOW_MOBILE_TEST_RUNTIME_DIR
      if (dir && !next.android?.package?.endsWith('.localtest'))
        throw new Error('Local runtime requires a separate test application')
      installTestRuntime(next.modRequest.platformProjectRoot, dir)
      return next
    },
  ])
}

module.exports = withLocalRuntime
module.exports.installTestRuntime = installTestRuntime
