import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { docPages } from './docNavigation.js'

function run(file, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      ...options,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code === 0) {
        resolve({ stdout, stderr })
        return
      }
      const error = new Error(`check-docs exited with ${signal ?? `code ${code}`}`)
      Object.assign(error, { code: code ?? 1, signal, stdout, stderr })
      reject(error)
    })
  })
}

test('the docs CLI checks all README links and screenshot locales', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'check-docs-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const write = async (relative, content) => {
    const target = path.join(root, relative)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, content)
  }
  for (const name of ['check-docs.mjs', 'generate-docs-manifest.mjs', 'image-size.mjs']) {
    await fs.mkdir(path.join(root, 'site/scripts'), { recursive: true })
    await fs.copyFile(new URL(`../../scripts/${name}`, import.meta.url), path.join(root, 'site/scripts', name))
  }
  await write('site/src/content/docNavigation.js', await fs.readFile(new URL('./docNavigation.js', import.meta.url), 'utf8'))
  for (const page of docPages) {
    for (const locale of ['', 'en/']) {
      const stem = page.route.slice(1)
      const relative = `${locale}${stem}${page.route.split('/').length === 2 ? '/index' : ''}.md`
      await write(`docs/${relative}`, '---\ntitle: Start\nnav_title: Start\ndescription: Start here\norder: 0\n---\n# Start\n')
    }
  }
  await write('brand/product.json', JSON.stringify({ docsUrl: 'https://docs.example.test' }))
  await write('site/src/lib/locale.js', "const LOCALE_STORAGE_KEY = 'locale'\nconst DEFAULT_LOCALE = 'en'\n")
  await write('site/index.html', `<title>Fixture</title><meta name="description" content="Start here">
    localStorage.getItem('locale'); navigator.languages && navigator.languages[0]; navigator.language;
    isChinese ? 'zh' : 'en'; window.location.pathname.replace(/\\/+$/, '') !== ''`)
  await write('site/src/pages/home/HomePage.tsx', "'Fixture'")
  await write('site/scripts/prepare-static-output.mjs', "'Fixture'; 'Start here'")
  const downloads = "android: 'https://example.test/app.apk', testFlight: 'https://example.test/ios'"
  await write('site/src/pages/home/landingContent.ts', `route: '/start', description: ['Start', 'here'], ${downloads}`)
  await write('desktop/src/pages/settings/mobileAppLinks.ts', downloads)
  // Synthetic WebP headers exercise the dimension contract without real product screenshots.
  const image = Buffer.alloc(30)
  image.write('RIFF', 0)
  image.write('WEBP', 8)
  image.write('VP8X', 12)
  image.writeUIntLE(1999, 24, 3)
  image.writeUIntLE(999, 27, 3)
  for (const locale of ['en', 'zh-CN']) {
    await write(`docs/images/app/${locale}/screen.webp`, image)
  }
  await write('guide with spaces.md', '# Repository guide\n')
  const readmes = new Map([
    ['README.md', 'en'],
    ['README.zh-CN.md', 'zh-CN'],
    ['README.en.md', 'en'],
  ])
  const content = (locale) => `![App](docs/images/app/${locale}/screen.webp)
[Guide](docs/start/index.md) [Route](/start) [Fragment](#section)
[External](https://example.test/missing) [Mail](mailto:example@example.test)
\`\`\`md
[Ignored example](not-a-real-file.md)
\`\`\`
`
  for (const [name, locale] of readmes) await write(name, content(locale))
  const entrypoint = pathToFileURL(path.join(root, 'site/scripts/check-docs.mjs')).href
  const check = () => run(process.execPath, [
    '--input-type=module',
    '--eval',
    [
      "import { writeSync } from 'node:fs'",
      "const write = (fd, values) => writeSync(fd, values.map(String).join(' ') + '\\n')",
      'console.log = (...values) => write(1, values)',
      'console.error = (...values) => write(2, values)',
      `await import(${JSON.stringify(entrypoint)})`,
    ].join(';'),
  ], { cwd: root })

  await t.test('accepts valid bilingual README references', async () => {
    assert.match((await check()).stdout, /Documentation check passed/)
  })
  for (const width of [2000, 1206]) {
    await t.test(`${width === 2000 ? 'accepts' : 'rejects stale'} ${width}px H5 screenshots`, async () => {
      const h5Image = Buffer.from(image)
      h5Image.writeUIntLE(width - 1, 24, 3)
      h5Image.writeUIntLE(4349, 27, 3)
      const screenshots = ['en', 'zh-CN'].flatMap((locale) =>
        ['h5-session', 'h5-sessions'].map((basename) => `docs/images/app/${locale}/${basename}.webp`))
      try {
        for (const screenshot of screenshots) await write(screenshot, h5Image)
        if (width === 2000) {
          assert.match((await check()).stdout, /Documentation check passed/)
        } else {
          await assert.rejects(check(), (error) => error.code === 1
            && screenshots.every((screenshot) => error.stderr.includes(`${screenshot}: width 1206, expected 2000`)))
        }
      } finally {
        for (const screenshot of screenshots) await fs.rm(path.join(root, screenshot), { force: true })
      }
    })
  }
  for (const [name, locale] of readmes) {
    await t.test(`${name}: broken local links fail the CLI`, async () => {
      await write(name, `${content(locale)}\n[Broken](missing.md)\n`)
      try {
        await assert.rejects(check(), (error) => error.code === 1
          && error.stderr.includes(`${name}: unresolved link missing.md`))
      } finally {
        await write(name, content(locale))
      }
    })
    await t.test(`${name}: screenshots must use the README language`, async () => {
      await write(name, content(locale === 'en' ? 'zh-CN' : 'en'))
      try {
        await assert.rejects(check(), (error) => error.code === 1
          && error.stderr.includes(`${name}: app screenshot`)
          && error.stderr.includes(`must use docs/images/app/${locale}/`))
      } finally {
        await write(name, content(locale))
      }
    })
  }
  await t.test('accepts localized document-relative images copied by static publication', async () => {
    for (const locale of ['', 'en/']) {
      const source = `docs/${locale}start/index.md`
      const original = await fs.readFile(path.join(root, source), 'utf8')
      await write(`docs/${locale}start/images/diagram.webp`, image)
      await write(source, `${original}\n![Diagram](./images/diagram.webp)\n`)
      try {
        assert.match((await check()).stdout, /Documentation check passed/)
      } finally {
        await write(source, original)
      }
    }
  })

  for (const [channel, url] of [['android', 'https://example.test/app.apk'], ['testFlight', 'https://example.test/ios']]) {
    await t.test(`an unavailable desktop ${channel} channel may link only to official public documentation`, async () => {
      await write('desktop/src/pages/settings/mobileAppLinks.ts', downloads.replace(`${channel}: '${url}'`, `${channel}: null`))
      const landing = 'site/src/pages/home/landingContent.ts'
      const original = await fs.readFile(path.join(root, landing), 'utf8')
      try {
        await write(landing, original.replace(url, 'https://docs.example.test/en/start'))
        assert.match((await check()).stdout, /Documentation check passed/)
        for (const target of ['https://testflight.apple.com/join/unverified', 'https://docs.example.test/missing', 'https://docs.example.test/en', 'https://agentmates.echoflow.cn/en/start']) {
          await write(landing, original.replace(url, target))
          await assert.rejects(check(), (error) => error.code === 1 && error.stderr.includes(channel))
        }
      } finally {
        await write(landing, original)
        await write('desktop/src/pages/settings/mobileAppLinks.ts', downloads)
      }
    })
  }

  for (const [target, fixture] of [
    ['../_internal/design.md', 'docs/_internal/design.md'],
    ['../../guide%20with%20spaces.md', 'guide with spaces.md'],
    ['./images/missing.png', null],
    ['../_internal/private.png', 'docs/_internal/private.png'],
    ['../../private.png', 'private.png'],
  ]) {
    await t.test(`public docs reject unpublished local target ${target}`, async () => {
      if (fixture) await write(fixture, '# Unpublished source\n')
      const source = 'docs/start/index.md'
      const original = await fs.readFile(path.join(root, source), 'utf8')
      await write(source, `${original}\n[Unpublished](${target})\n`)
      try {
        await assert.rejects(check(), (error) => error.code === 1
          && error.stderr.includes(`${source}: unresolved ${target.endsWith('.png') ? 'image' : 'link'} ${target}`))
      } finally {
        await write(source, original)
      }
    })
  }

  await t.test('accepts repository-root links and URL-encoded file names in READMEs', async () => {
    await write('README.md', `${content('en')}\n[Source](/docs/start/index.md)\n[Encoded](guide%20with%20spaces.md)\n`)
    assert.match((await check()).stdout, /Documentation check passed/)
  })
})
