import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { AppState } from '../../state/AppStateStore.js'
import { isEnabledPluginSettingValue } from '../../utils/plugins/dependencyResolver.js'
import { clearInstalledPluginsCache } from '../../utils/plugins/installedPluginsManager.js'
import { clearPluginCache, loadAllPluginsCacheOnly } from '../../utils/plugins/pluginLoader.js'
import { refreshActivePlugins } from '../../utils/plugins/refresh.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { handlePluginsApi } from '../api/plugins.js'
import { conversationService } from '../services/conversationService.js'
import { __resetWebSocketHandlerStateForTests, getSlashCommands } from '../ws/handler.js'

let tmpDir: string
let originalConfigDir: string | undefined
let originalHasSession: typeof conversationService.hasSession
let originalRequestControl: typeof conversationService.requestControl

function makeRequest(
  method: string,
  urlStr: string,
  body?: Record<string, unknown>,
): { req: Request; url: URL; segments: string[] } {
  const url = new URL(urlStr, 'http://localhost:3456')
  const init: RequestInit = { method }
  if (body) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const req = new Request(url.toString(), init)
  return {
    req,
    url,
    segments: url.pathname.split('/').filter(Boolean),
  }
}

describe('Plugins API', () => {
  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-plugins-api-'))
    originalConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = tmpDir
    clearInstalledPluginsCache()
    clearPluginCache('plugins-api-test-setup')
    resetSettingsCache()
    __resetWebSocketHandlerStateForTests()
    originalHasSession = conversationService.hasSession.bind(conversationService)
    originalRequestControl = conversationService.requestControl.bind(conversationService)
  })

  afterEach(async () => {
    conversationService.hasSession = originalHasSession
    conversationService.requestControl = originalRequestControl
    __resetWebSocketHandlerStateForTests()
    clearInstalledPluginsCache()
    clearPluginCache('plugins-api-test-teardown')
    resetSettingsCache()
    if (originalConfigDir === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR
    } else {
      process.env.CLAUDE_CONFIG_DIR = originalConfigDir
    }
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('keeps registered source IDs and installations isolated by project, including when names overlap', async () => {
    const root = path.join(tmpDir, 'project')
    const other = path.join(tmpDir, 'project-other')
    const child = path.join(root, 'src')
    const plugins = path.join(tmpDir, 'plugins')
    await fs.mkdir(plugins)
    await fs.mkdir(child, { recursive: true })
    await fs.mkdir(other)
    const registered = {}
    for (const name of ['first', 'second']) {
      const source = path.join(tmpDir, name)
      await fs.mkdir(path.join(source, '.claude-plugin'), { recursive: true })
      await fs.writeFile(path.join(source, '.claude-plugin', 'marketplace.json'), JSON.stringify({
        name: 'legacy', owner: { name: 'Fixture' },
        plugins: [{ name: 'demo', source: './plugins/demo', description: name }],
      }))
      Object.assign(registered, { [name]: {
        source: { source: 'directory', path: source }, installLocation: source, lastUpdated: new Date(0).toISOString(),
      } })
    }
    await fs.writeFile(path.join(plugins, 'known_marketplaces.json'), JSON.stringify(registered))
    const installation = (scope: string, projectPath?: string) => ({
      scope, projectPath, installPath: path.join(projectPath ?? tmpDir, 'plugin'),
    })
    await fs.writeFile(path.join(plugins, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
      'demo@first': [installation('project', root), installation('local', child)],
      'demo@second': [installation('local', other)],
      'shared@first': [installation('user')],
    } }))
    const get = async (endpoint: string, cwd: string) => {
      const { req, url, segments } = makeRequest('GET', '/api/plugins' + endpoint)
      url.searchParams.set('cwd', cwd)
      return handlePluginsApi(req, url, segments)
    }
    const list = await (await get('', child)).json()
    expect(list.plugins.map((item: { id: string }) => item.id)).toEqual(['demo@first', 'shared@first'])
    expect(list.plugins[0]).toMatchObject({ scope: 'local', projectPath: child })
    expect((await get('/detail?id=demo@first', other)).status).toBe(404)
    expect(await (await get('/detail?id=demo', child)).json()).toMatchObject({ detail: { id: 'demo@first' } })
    expect(await (await get('/marketplace/registered', other)).json()).toMatchObject({
      marketplaces: [{ name: 'first', installedCount: 1 }, { name: 'second', installedCount: 1 }],
    })
    expect(await (await get('/marketplace/discover?marketplace=first', child)).json()).toMatchObject({
      name: 'first', plugins: [{ id: 'demo@first', installed: true, scope: 'local' }],
    })
    expect(await (await get('/marketplace/detail?marketplace=second&plugin=demo@legacy', child)).json())
      .toMatchObject({ detail: { id: 'demo@second', description: 'second', installed: false } })
    expect((await get('/marketplace/detail?marketplace=first&plugin=demo@second', child)).status).toBe(404)
    expect((await get('/marketplace/registered', 'relative')).status).toBe(400)
    // Another window or CLI can remove an installation while the market is open.
    await fs.writeFile(path.join(plugins, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {} }))
    expect(await (await get('/marketplace/discover?marketplace=first', child)).json()).toMatchObject({
      plugins: [{ id: 'demo@first', installed: false }],
    })
    expect(await (await get('/marketplace/registered', child)).json()).toMatchObject({
      marketplaces: [{ name: 'first', installedCount: 0 }, { name: 'second', installedCount: 0 }],
    })
    expect((await (await get('', child)).json()).plugins).toEqual([])
  })

  it('恢复市场预设、注册源、缓存浏览和详情四个只读接口', async () => {
    const marketplaceRoot = path.join(tmpDir, 'registered-market')
    await fs.mkdir(path.join(marketplaceRoot, '.claude-plugin'), { recursive: true })
    await fs.mkdir(path.join(tmpDir, 'plugins'), { recursive: true })
    await fs.writeFile(path.join(marketplaceRoot, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      name: 'test-market', owner: { name: 'Test' },
      plugins: [{ name: 'demo', source: './plugins/demo', description: 'Cached demo' }],
    }))
    await fs.writeFile(path.join(tmpDir, 'plugins', 'known_marketplaces.json'), JSON.stringify({
      'test-market': { source: { source: 'directory', path: marketplaceRoot }, installLocation: marketplaceRoot, lastUpdated: new Date(0).toISOString() },
    }))
    const get = async (endpoint: string) => {
      const { req, url, segments } = makeRequest('GET', endpoint)
      return handlePluginsApi(req, url, segments)
    }
    expect(await (await get('/api/plugins/marketplace/presets')).json()).toHaveProperty('presets')
    expect(await (await get('/api/plugins/marketplace/registered')).json()).toMatchObject({ marketplaces: [{ name: 'test-market', allowedByPolicy: true }] })
    expect(await (await get('/api/plugins/marketplace/discover?marketplace=test-market')).json()).toMatchObject({ name: 'test-market', plugins: [{ id: 'demo@test-market' }] })
    expect(await (await get('/api/plugins/marketplace/detail?marketplace=test-market&plugin=demo')).json()).toMatchObject({ detail: { id: 'demo@test-market', description: 'Cached demo' } })
    expect((await get('/api/plugins/marketplace/discover')).status).toBe(400)
    expect((await get('/api/plugins/marketplace/detail?marketplace=test-market')).status).toBe(400)
    expect((await get('/api/plugins/marketplace/discover?marketplace=unknown')).status).toBe(404)
    expect((await get('/api/plugins/marketplace/detail?marketplace=test-market&plugin=unknown')).status).toBe(404)
  })

  it('GET /api/plugins returns an empty plugin list for a clean config', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/plugins')
    const res = await handlePluginsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json() as {
      plugins: unknown[]
      marketplaces: unknown[]
      summary: { total: number; enabled: number; errorCount: number }
    }

    expect(body.plugins).toEqual([])
    expect(Array.isArray(body.marketplaces)).toBe(true)
    expect(body.summary.total).toBe(0)
    expect(body.summary.enabled).toBe(0)
    expect(body.summary.errorCount).toBe(0)
  })

  it('treats enabledPlugins version constraint arrays as enabled plugins', async () => {
    const marketplaceRoot = path.join(tmpDir, 'marketplace-root')
    const pluginRoot = path.join(marketplaceRoot, 'plugins', 'demo')
    const pluginsDir = path.join(tmpDir, 'plugins')
    const marketplaceFile = path.join(marketplaceRoot, '.claude-plugin', 'marketplace.json')

    await fs.mkdir(path.join(pluginRoot, '.claude-plugin'), { recursive: true })
    await fs.mkdir(path.dirname(marketplaceFile), { recursive: true })
    await fs.mkdir(pluginsDir, { recursive: true })

    await fs.writeFile(
      path.join(pluginRoot, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'demo',
        version: '1.0.0',
        description: 'Demo plugin',
      }),
      'utf-8',
    )
    await fs.writeFile(
      marketplaceFile,
      JSON.stringify({
        name: 'test-market',
        owner: { name: 'Test' },
        plugins: [
          {
            name: 'demo',
            source: './plugins/demo',
            version: '1.0.0',
          },
        ],
      }),
      'utf-8',
    )
    await fs.writeFile(
      path.join(pluginsDir, 'known_marketplaces.json'),
      JSON.stringify({
        'test-market': {
          source: { source: 'directory', path: marketplaceRoot },
          installLocation: marketplaceRoot,
          lastUpdated: new Date(0).toISOString(),
        },
      }),
      'utf-8',
    )
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({
        enabledPlugins: {
          'demo@test-market': ['^1.0.0'],
        },
      }),
      'utf-8',
    )

    expect(isEnabledPluginSettingValue(true)).toBe(true)
    expect(isEnabledPluginSettingValue(['^1.0.0'])).toBe(true)
    expect(isEnabledPluginSettingValue(false)).toBe(false)
    expect(isEnabledPluginSettingValue(undefined)).toBe(false)

    const cacheOnlyResult = await loadAllPluginsCacheOnly()
    expect(cacheOnlyResult.enabled).toContainEqual(
      expect.objectContaining({ source: 'demo@test-market', enabled: true }),
    )

    clearPluginCache('plugins-api-test-full-load')

    const { req, url, segments } = makeRequest('GET', '/api/plugins')
    const res = await handlePluginsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json() as {
      plugins: Array<{ id: string; enabled: boolean }>
      summary: { enabled: number }
    }
    expect(body.plugins).toContainEqual(
      expect.objectContaining({ id: 'demo@test-market', enabled: true }),
    )
    expect(body.summary.enabled).toBe(1)
  })

  it('GET /api/plugins lists the marketplaces recorded in known_marketplaces.json', async () => {
    const marketplaceRoot = path.join(tmpDir, 'marketplace-root')
    const emptyMarketplaceRoot = path.join(tmpDir, 'empty-marketplace-root')
    const pluginRoot = path.join(marketplaceRoot, 'plugins', 'demo')
    const pluginsDir = path.join(tmpDir, 'plugins')
    const lastUpdated = new Date(0).toISOString()

    await fs.mkdir(path.join(pluginRoot, '.claude-plugin'), { recursive: true })
    await fs.mkdir(path.join(marketplaceRoot, '.claude-plugin'), { recursive: true })
    await fs.mkdir(path.join(emptyMarketplaceRoot, '.claude-plugin'), { recursive: true })
    await fs.mkdir(pluginsDir, { recursive: true })

    await fs.writeFile(
      path.join(pluginRoot, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0', description: 'Demo plugin' }),
      'utf-8',
    )
    await fs.writeFile(
      path.join(marketplaceRoot, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'test-market',
        owner: { name: 'Test' },
        plugins: [{ name: 'demo', source: './plugins/demo', version: '1.0.0' }],
      }),
      'utf-8',
    )
    await fs.writeFile(
      path.join(emptyMarketplaceRoot, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({ name: 'empty-market', owner: { name: 'Test' }, plugins: [] }),
      'utf-8',
    )
    // The file is a flat record keyed by marketplace name, exactly as
    // KnownMarketplacesFileSchema describes it and as the CLI writes it.
    await fs.writeFile(
      path.join(pluginsDir, 'known_marketplaces.json'),
      JSON.stringify({
        'test-market': {
          source: { source: 'directory', path: marketplaceRoot },
          installLocation: marketplaceRoot,
          lastUpdated,
        },
        'empty-market': {
          source: { source: 'directory', path: emptyMarketplaceRoot },
          installLocation: emptyMarketplaceRoot,
          lastUpdated,
          autoUpdate: false,
        },
      }),
      'utf-8',
    )
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'demo@test-market': true } }),
      'utf-8',
    )

    const { req, url, segments } = makeRequest('GET', '/api/plugins')
    const res = await handlePluginsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json() as {
      marketplaces: Array<{
        name: string
        source: string
        lastUpdated?: string
        autoUpdate: boolean
        installedCount: number
      }>
      summary: { marketplaceCount: number }
    }
    expect(body.marketplaces).toEqual([
      { name: 'empty-market', source: emptyMarketplaceRoot, lastUpdated, autoUpdate: false, installedCount: 0 },
      { name: 'test-market', source: marketplaceRoot, lastUpdated, autoUpdate: false, installedCount: 1 },
    ])
    expect(body.summary.marketplaceCount).toBe(2)
  })

  it.each([
    ['third-party', undefined, undefined, false],
    ['claude-plugins-official', undefined, undefined, true],
    ['knowledge-work-plugins', undefined, undefined, false],
    ['third-party', true, undefined, true],
    ['claude-plugins-official', false, undefined, false],
    ['third-party', false, true, true],
    ['claude-plugins-official', true, false, false],
  ] as const)(
    'reports effective auto-update for %s (stored=%s, declared=%s)',
    async (name, stored, declared, expected) => {
      const marketplaceRoot = path.join(tmpDir, 'marketplace-root')
      const source = { source: 'directory', path: marketplaceRoot }
      await fs.mkdir(path.join(tmpDir, 'plugins'), { recursive: true })
      await fs.mkdir(marketplaceRoot, { recursive: true })
      await fs.writeFile(path.join(tmpDir, 'plugins', 'known_marketplaces.json'), JSON.stringify({
        [name]: { source, installLocation: marketplaceRoot, lastUpdated: new Date(0).toISOString(), autoUpdate: stored },
      }))
      if (declared !== undefined) {
        await fs.writeFile(path.join(tmpDir, 'settings.json'), JSON.stringify({
          extraKnownMarketplaces: { [name]: { source, autoUpdate: declared } },
        }))
      }

      const { req, url, segments } = makeRequest('GET', '/api/plugins')
      const res = await handlePluginsApi(req, url, segments)
      expect(res.status).toBe(200)
      const body = await res.json() as { marketplaces: Array<{ name: string; autoUpdate: boolean }> }
      expect(body.marketplaces).toEqual([expect.objectContaining({ name, autoUpdate: expected })])
    },
  )

  it('POST /api/plugins/reload returns numeric counters', async () => {
    const { req, url, segments } = makeRequest('POST', '/api/plugins/reload', {})
    const res = await handlePluginsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json() as {
      ok: boolean
      summary: Record<string, number>
    }

    expect(body.ok).toBe(true)
    expect(typeof body.summary.enabled).toBe('number')
    expect(typeof body.summary.skills).toBe('number')
    expect(typeof body.summary.errors).toBe('number')
  })

  it('a disabled settings entry for a missing plugin is inert, not a load error', async () => {
    const marketplaceRoot = path.join(tmpDir, 'marketplace-root')
    const pluginsDir = path.join(tmpDir, 'plugins')
    const marketplaceFile = path.join(marketplaceRoot, '.claude-plugin', 'marketplace.json')
    await fs.mkdir(path.dirname(marketplaceFile), { recursive: true })
    await fs.mkdir(pluginsDir, { recursive: true })
    await fs.writeFile(marketplaceFile, JSON.stringify({ name: 'test-market', owner: { name: 'Test' }, plugins: [] }), 'utf-8')
    await fs.writeFile(
      path.join(pluginsDir, 'known_marketplaces.json'),
      JSON.stringify({ 'test-market': { source: { source: 'directory', path: marketplaceRoot }, installLocation: marketplaceRoot, lastUpdated: new Date(0).toISOString() } }),
      'utf-8',
    )
    // Tombstone left behind by a failed install or uninstall: explicitly
    // disabled, but the plugin no longer exists in the marketplace.
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'gone@test-market': false, 'kept@test-market': true } }),
      'utf-8',
    )

    const result = await loadAllPluginsCacheOnly()
    expect(result.errors.some(error => error.source === 'gone@test-market')).toBe(false)
    expect(result.errors.some(error => error.source === 'kept@test-market')).toBe(true)
  })

  it('POST /api/plugins/reload hot-reloads an active CLI session and updates slash commands', async () => {
    const controlRequests: Array<{ sessionId: string; request: Record<string, unknown> }> = []
    conversationService.hasSession = ((sessionId: string) => sessionId === 'session-plugins') as typeof conversationService.hasSession
    conversationService.requestControl = (async (
      sessionId: string,
      request: Record<string, unknown>,
    ) => {
      controlRequests.push({ sessionId, request })
      return {
        commands: [
          {
            name: 'draw:render',
            description: 'Render a drawing.',
            argumentHint: '<prompt>',
          },
        ],
        agents: [{ name: 'draw-agent' }],
        plugins: [{ name: 'draw', path: '/tmp/draw', source: 'draw@test' }],
        mcpServers: [{ name: 'plugin:draw:server', type: 'connected' }],
        error_count: 0,
      }
    }) as typeof conversationService.requestControl

    const { req, url, segments } = makeRequest(
      'POST',
      '/api/plugins/reload?sessionId=session-plugins',
      {},
    )
    const res = await handlePluginsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json() as {
      session: {
        applied: boolean
        commands: number
        agents: number
        plugins: number
        mcpServers: number
        errors: number
      }
    }

    expect(controlRequests).toEqual([
      {
        sessionId: 'session-plugins',
        request: { subtype: 'reload_plugins' },
      },
    ])
    expect(body.session).toEqual({
      applied: true,
      commands: 1,
      agents: 1,
      plugins: 1,
      mcpServers: 1,
      errors: 0,
    })
    expect(getSlashCommands('session-plugins')).toEqual([
      {
        name: 'draw:render',
        description: 'Render a drawing.',
        argumentHint: '<prompt>',
      },
    ])
  })

  it('validates mutation bodies and action-specific plugin scopes', async () => {
    const nullUrl = new URL('http://localhost:3456/api/plugins/enable')
    const nullResponse = await handlePluginsApi(
      new Request(nullUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'null',
      }),
      nullUrl,
      ['api', 'plugins', 'enable'],
    )
    expect(nullResponse.status).toBe(400)

    const managed = makeRequest('POST', '/api/plugins/disable', {
      id: 'demo@test',
      scope: 'managed',
    })
    expect(
      (await handlePluginsApi(managed.req, managed.url, managed.segments)).status,
    ).toBe(400)

    const invalidKeepData = makeRequest('POST', '/api/plugins/uninstall', {
      id: 'demo@test',
      scope: 'user',
      keepData: 'yes',
    })
    expect(
      (await handlePluginsApi(
        invalidKeepData.req,
        invalidKeepData.url,
        invalidKeepData.segments,
      )).status,
    ).toBe(400)

    const unknown = makeRequest('POST', '/api/plugins/enable', {
      id: 'demo@test',
      scope: 'user',
      surprise: true,
    })
    expect(
      (await handlePluginsApi(unknown.req, unknown.url, unknown.segments)).status,
    ).toBe(400)
  })

  it('uses the closest installed scope for changes from a nested directory', async () => {
    const root = path.join(tmpDir, 'project')
    const nested = path.join(root, 'worktree')
    const active = path.join(nested, 'src')
    const data = path.join(tmpDir, 'plugins')
    await fs.mkdir(active, { recursive: true })
    await fs.mkdir(data)
    const id = 'demo@test'
    const entry = (projectPath: string) => ({ scope: 'project', projectPath, installPath: path.join(projectPath, 'demo') })
    await fs.writeFile(path.join(data, 'installed_plugins.json'), JSON.stringify({
      version: 2, plugins: { [id]: [entry(root), entry(nested)] },
    }))
    const enable = makeRequest('POST', '/api/plugins/enable', { id, scope: 'project', cwd: active })
    expect((await handlePluginsApi(enable.req, enable.url, enable.segments)).status).toBe(200)
    const settings = (dir: string) => fs.readFile(path.join(dir, '.claude', 'settings.json'), 'utf8')
    expect(JSON.parse(await settings(nested)).enabledPlugins[id]).toBe(true)
    await expect(settings(root)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(settings(active)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('writes project-scoped plugin state to the explicit desktop project root', async () => {
    const projectRoot = path.join(tmpDir, 'project-a')
    await fs.mkdir(projectRoot, { recursive: true })

    const enable = makeRequest('POST', '/api/plugins/enable', {
      id: 'demo@test',
      scope: 'project',
      cwd: projectRoot,
    })
    const enableResponse = await handlePluginsApi(
      enable.req,
      enable.url,
      enable.segments,
    )
    expect(enableResponse.status).toBe(200)

    const settingsPath = path.join(projectRoot, '.claude', 'settings.json')
    const enabledSettings = JSON.parse(await fs.readFile(settingsPath, 'utf-8')) as {
      enabledPlugins: Record<string, boolean>
    }
    expect(enabledSettings.enabledPlugins['demo@test']).toBe(true)

    const disable = makeRequest('POST', '/api/plugins/disable', {
      id: 'demo@test',
      scope: 'project',
      cwd: projectRoot,
    })
    const disableResponse = await handlePluginsApi(
      disable.req,
      disable.url,
      disable.segments,
    )
    expect(disableResponse.status).toBe(200)

    const disabledSettings = JSON.parse(await fs.readFile(settingsPath, 'utf-8')) as {
      enabledPlugins: Record<string, boolean>
    }
    expect(disabledSettings.enabledPlugins['demo@test']).toBe(false)

    const relative = makeRequest('POST', '/api/plugins/enable', {
      id: 'demo@test',
      scope: 'project',
      cwd: 'relative/project',
    })
    expect(
      (await handlePluginsApi(relative.req, relative.url, relative.segments)).status,
    ).toBe(400)
  })

  it('honors keepData when uninstalling through the desktop API', async () => {
    const pluginId = 'demo@test'
    const dataDir = await writeUninstallFixture(pluginId, 'keep')

    const keep = makeRequest('POST', '/api/plugins/uninstall', {
      id: pluginId,
      scope: 'user',
      keepData: true,
    })
    const keepResponse = await handlePluginsApi(keep.req, keep.url, keep.segments)
    expect(keepResponse.status).toBe(200)
    expect(await fs.readFile(path.join(dataDir, 'sentinel.txt'), 'utf-8')).toBe('keep')

    const deleteDir = await writeUninstallFixture(pluginId, 'delete')
    const remove = makeRequest('POST', '/api/plugins/uninstall', {
      id: pluginId,
      scope: 'user',
      keepData: false,
    })
    const removeResponse = await handlePluginsApi(
      remove.req,
      remove.url,
      remove.segments,
    )
    expect(removeResponse.status).toBe(200)
    await expect(fs.access(deleteDir)).rejects.toThrow()
  })

  it('refreshActivePlugins rereads settings after an external enable toggle', async () => {
    const marketplaceRoot = path.join(tmpDir, 'marketplace-root')
    const pluginRoot = path.join(marketplaceRoot, 'plugins', 'draw')
    const pluginsDir = path.join(tmpDir, 'plugins')
    const marketplaceFile = path.join(
      marketplaceRoot,
      '.claude-plugin',
      'marketplace.json',
    )

    await fs.mkdir(path.join(pluginRoot, '.claude-plugin'), { recursive: true })
    await fs.mkdir(path.join(pluginRoot, 'commands'), { recursive: true })
    await fs.mkdir(path.join(pluginRoot, 'skills', 'paint'), { recursive: true })
    await fs.mkdir(path.dirname(marketplaceFile), { recursive: true })
    await fs.mkdir(pluginsDir, { recursive: true })

    await fs.writeFile(
      path.join(pluginRoot, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'draw',
        version: '1.0.0',
        description: 'Drawing plugin',
      }),
      'utf-8',
    )
    await fs.writeFile(
      path.join(pluginRoot, 'commands', 'render.md'),
      '---\ndescription: Render a drawing.\n---\nRender this drawing.',
      'utf-8',
    )
    await fs.writeFile(
      path.join(pluginRoot, 'skills', 'paint', 'SKILL.md'),
      '---\ndescription: Paint with the drawing plugin.\n---\nPaint this drawing.',
      'utf-8',
    )
    await fs.writeFile(
      marketplaceFile,
      JSON.stringify({
        name: 'test-market',
        owner: { name: 'Test' },
        plugins: [
          {
            name: 'draw',
            source: './plugins/draw',
            version: '1.0.0',
          },
        ],
      }),
      'utf-8',
    )
    await fs.writeFile(
      path.join(pluginsDir, 'known_marketplaces.json'),
      JSON.stringify({
        'test-market': {
          source: { source: 'directory', path: marketplaceRoot },
          installLocation: marketplaceRoot,
          lastUpdated: new Date(0).toISOString(),
        },
      }),
      'utf-8',
    )

    const settingsPath = path.join(tmpDir, 'settings.json')
    await fs.writeFile(
      settingsPath,
      JSON.stringify({
        enabledPlugins: {
          'draw@test-market': false,
        },
      }),
      'utf-8',
    )

    const disabledResult = await loadAllPluginsCacheOnly()
    expect(disabledResult.enabled).toEqual([])
    expect(disabledResult.disabled).toContainEqual(
      expect.objectContaining({ source: 'draw@test-market', enabled: false }),
    )

    await fs.writeFile(
      settingsPath,
      JSON.stringify({
        enabledPlugins: {
          'draw@test-market': true,
        },
      }),
      'utf-8',
    )

    let appState = {
      plugins: {
        enabled: [],
        disabled: disabledResult.disabled,
        commands: [],
        errors: [],
        needsRefresh: true,
      },
      mcp: { pluginReconnectKey: 0 },
      agentDefinitions: { allAgents: [], errors: [] },
    } as unknown as AppState

    const result = await refreshActivePlugins(updater => {
      appState = updater(appState)
    })

    expect(result.enabled_count).toBe(1)
    expect(result.command_count).toBe(1)
    expect(result.skill_count).toBe(1)
    expect(result.pluginCommands).toContainEqual(
      expect.objectContaining({
        name: 'draw:render',
        description: 'Render a drawing.',
      }),
    )
    expect(result.pluginSkills).toContainEqual(
      expect.objectContaining({
        name: 'draw:paint',
        description: 'Paint with the drawing plugin.',
      }),
    )
    expect(appState.plugins.commands).toContainEqual(
      expect.objectContaining({ name: 'draw:render' }),
    )
    expect(appState.plugins.commands).toContainEqual(
      expect.objectContaining({ name: 'draw:paint' }),
    )
  })

  async function writeUninstallFixture(pluginId: string, sentinel: string) {
    const pluginsDir = path.join(tmpDir, 'plugins')
    const installPath = path.join(pluginsDir, 'cache', 'test', 'demo', '1.0.0')
    const dataDir = path.join(pluginsDir, 'data', 'demo-test')
    await fs.mkdir(installPath, { recursive: true })
    await fs.mkdir(dataDir, { recursive: true })
    await fs.writeFile(path.join(dataDir, 'sentinel.txt'), sentinel, 'utf-8')
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ enabledPlugins: { [pluginId]: true } }),
      'utf-8',
    )
    await fs.mkdir(pluginsDir, { recursive: true })
    await fs.writeFile(
      path.join(pluginsDir, 'installed_plugins.json'),
      JSON.stringify({
        version: 2,
        plugins: {
          [pluginId]: [
            {
              scope: 'user',
              installPath,
              version: '1.0.0',
              installedAt: '2026-07-24T00:00:00.000Z',
            },
          ],
        },
      }),
      'utf-8',
    )
    clearInstalledPluginsCache()
    clearPluginCache('plugins-api-uninstall-fixture')
    resetSettingsCache()
    return dataDir
  }
})
