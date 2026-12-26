import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const desktopRoot = dirname(fileURLToPath(import.meta.url))

describe('desktop build compatibility', () => {
  it('bounds test worker contention without changing timeouts or narrowing the suite', () => {
    const config = readFileSync(join(desktopRoot, 'vitest.config.ts'), 'utf8')

    expect(config).toMatch(/maxWorkers:\s*4\b/)
    expect(config).not.toMatch(/\b(?:testTimeout|hookTimeout):/)
    expect(config).not.toMatch(/^ {4}include:/m)
  })

  it('keeps production bundles loadable in the macOS 12 Safari 15 WebView', () => {
    const config = readFileSync(join(desktopRoot, 'vite.config.ts'), 'utf8')

    expect(config).toContain("target: ['es2021', 'safari15']")
  })

  it('preserves store initialization order across split production chunks', async () => {
    const { default: config } = await import('./vite.config')

    // tabStore can execute before the entry chunk initializes Zustand's create.
    expect(config.build?.rollupOptions?.output).toMatchObject({ strictExecutionOrder: true })
  })

  it('ships the data pdf.js reads at run time, without which a Chinese PDF is drawn as blanks', async () => {
    // Not a text search: what matters is that the plugin is in the config that is actually used.
    const { default: config } = await import('./vite.config')

    const names = (config.plugins ?? []).flat(Infinity).map((plugin) => (plugin as { name?: string } | null)?.name)

    expect(names).toContain('agentmates:pdfjs-assets')
  })

  it('does not rely on CSS color-mix for startup-critical shell chrome', () => {
    const css = readFileSync(join(desktopRoot, 'src', 'theme', 'globals.css'), 'utf8')

    expect(css).not.toContain('color-mix(')
    expect(css).toContain('--color-text-secondary-a72')
    expect(css).toContain('--color-outline-a92')
  })

  it('loads xterm base styles before app globals in the desktop entry', () => {
    const main = readFileSync(join(desktopRoot, 'src', 'main.tsx'), 'utf8')

    const xtermImport = main.indexOf("import '@xterm/xterm/css/xterm.css'")
    const globalsImport = main.indexOf("import './theme/globals.css'")

    expect(xtermImport).toBeGreaterThanOrEqual(0)
    expect(globalsImport).toBeGreaterThanOrEqual(0)
    expect(xtermImport).toBeLessThan(globalsImport)
  })
})
