import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../../scripts/pr/test-environment'

// A separate runtime keeps native module and React mocks out of other mobile tests.
test('Android route drives a real cache file through interruption, resume and an explicit install tap', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'android-update-screen-'))
  const script = `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { join } from 'node:path'
    import { PRODUCT_IDENTITY } from '../../config/productIdentity.generated'
    import { androidManifestUrl } from '../../core/androidUpdateManifest'

    const Platform = { OS: 'android' }
    let state, updater, focus
    const React = await import('react')
    mock.module('react', () => ({
      ...React,
      useCallback: fn => fn,
      useState(init) {
        if (typeof init === 'function') return [updater ??= init()]
        return [state ??= init, value => { state = value }]
      },
    }))
    mock.module('react-native', () => ({ Platform, View: 'View', ScrollView: 'ScrollView' }))
    mock.module('expo-router', () => ({ Redirect: 'Redirect', useFocusEffect(fn) { focus = fn } }))
    mock.module('expo-constants', () => ({ default: { expoConfig: { version: '0.1.4' }, nativeBuildVersion: '14' } }))
    mock.module('../../state/h5', () => ({ isH5: false }))
    mock.module('../../state/AppContext', () => ({ useConnection: () => ({}) }))
    mock.module('../kit', () => ({
      Button: 'Button', Card: 'Card', InlineError: 'Error', ListRow: 'Row', Mono: 'Mono', NavBar: 'Title',
      ScreenView: 'Screen', Separator: 'Separator', useColors: () => ({}),
    }))
    mock.module('../Text', () => ({ Text: 'Text' }))
    mock.module('../palette', () => ({ type: {} }))
    mock.module('../../core/changesView', () => ({ formatBytes: n => n + ' B' }))

    const contents = new Uint8Array([80, 75, 0, 255, 1, 2, 3, 4])
    const apk = {
      schemaVersion: 1, platform: 'android', destination: 'github-release', packageName: PRODUCT_IDENTITY.mobilePackage,
      versionCode: 15, size: contents.length, tag: 'v0.9.0', version: '0.1.5', certificateSha256: 'a'.repeat(64),
      asset: PRODUCT_IDENTITY.mobileArtifactPrefix + '-test.apk',
      sha256: new Bun.CryptoHasher('sha256').update(contents).digest('hex'),
    }
    apk.downloadUrl = PRODUCT_IDENTITY.repoUrl + '/releases/download/' + apk.tag + '/' + apk.asset
    let installed = 0
    const native = {
      installed: async () => ({ ...apk, versionCode: 14 }),
      verify: async (code, digest, size, version, signer) => {
        assert.deepEqual([code, digest, size, version, signer], [15, apk.sha256, 8, '0.1.5', apk.certificateSha256])
        const path = join(process.env.TMPDIR, 'android-updates-v1', code + '-' + digest + '.apk')
        assert.deepEqual(fs.readFileSync(path), Buffer.from(contents))
        return 'verified'
      },
      openInstaller() { installed++; return 'installer' },
    }
    mock.module('expo', () => ({
      requireOptionalNativeModule(name) {
        assert.equal(name, 'EchoFlowAndroidUpdate')
        return native
      },
    }))
    class Directory {
      constructor(parent, name) { this.path = join(parent, name) }
      get exists() { return fs.existsSync(this.path) }
      create() { fs.mkdirSync(this.path, { recursive: true }) }
      list() { return fs.readdirSync(this.path).map(name => new File(this, name)) }
    }
    class File {
      constructor(parent, name) { this.path = join(parent.path, name); this.name = name }
      get exists() { return fs.existsSync(this.path) }
      get size() { return fs.statSync(this.path).size }
      get modificationTime() { return Math.floor(fs.statSync(this.path).mtimeMs) }
      textSync() { return fs.readFileSync(this.path, 'utf8') }
      writeSync(text) { fs.writeFileSync(this.path, text) }
      moveSync(to) { fs.renameSync(this.path, to.path); this.path = to.path }
      create() { fs.writeFileSync(this.path, '', { flag: 'wx' }) }
      open(mode) {
        const handle = fs.openSync(this.path, mode)
        return { writeBytesSync: bytes => fs.writeSync(handle, bytes), close: () => fs.closeSync(handle) }
      }
      delete() { fs.unlinkSync(this.path) }
    }
    mock.module('expo-file-system', () => ({
      Directory, File, FileMode: { Truncate: 'w', Append: 'a' }, Paths: { cache: process.env.TMPDIR },
    }))
    let downloads = 0
    mock.module('expo/fetch', () => ({
      async fetch(url, init) {
        if (url === androidManifestUrl) return Response.json(apk)
        assert.equal(url, apk.downloadUrl)
        if (++downloads === 1) return new Response(contents.slice(0, 3))
        assert.equal(init.headers.Range, 'bytes=3-')
        return new Response(contents.slice(3), { status: 206, headers: { 'Content-Range': 'bytes 3-7/8' } })
      },
    }))

    const { default: route } = await import('../../app/android-update')
    Platform.OS = 'ios'
    assert.equal(route().props.href, '/settings')
    Platform.OS = 'web'
    assert.equal(route().props.href, '/settings')
    Platform.OS = 'android'
    const screen = route().type
    const nodes = node => Array.isArray(node) ? node.flatMap(nodes) :
      node?.props ? [node, ...nodes(node.props.children)] : []
    const tree = () => nodes(screen())
    const press = async title => {
      const button = tree().find(n => n.type === 'Button' && n.props.title === title)
      assert.ok(button, 'missing button ' + title + ' in ' + state.phase)
      button.props.onPress()
      await new Promise(resolve => setImmediate(resolve))
    }
    tree()
    const blur = focus()
    await new Promise(resolve => setImmediate(resolve))
    const { androidUpdateNotice } = await import('../../../modules/echoflow-android-update')
    assert.deepEqual(await androidUpdateNotice(), apk)
    await press('下载更新')
    assert.equal(tree().find(n => n.props.accessibilityRole === 'progressbar').props.accessibilityValue.now, 37)
    blur()
    updater = undefined
    tree()
    const close = focus()
    await new Promise(resolve => setImmediate(resolve))
    await press('继续下载')
    assert.equal(state.phase, 'ready')
    assert.equal(installed, 0)
    await press('安装更新')
    assert.equal(installed, 1)
    assert.equal(state.phase, 'installer')
    close()
  `
  try {
    const result = Bun.spawnSync([process.execPath, '--no-env-file', '-e', script], {
      cwd: import.meta.dir,
      env: createSandboxedTestEnvironment(sandbox),
      timeout: 10000,
    })
    expect(result.exitCode, result.stderr.toString()).toBe(0)
  } finally {
    removeTestSandbox(sandbox, 'Android update screen')
  }
})
