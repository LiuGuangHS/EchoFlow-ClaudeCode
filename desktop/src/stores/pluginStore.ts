import { create } from 'zustand'
import { pluginsApi } from '../api/plugins'
import type {
  MarketplaceDiscovery,
  MarketplacePlugin,
  MarketplacePreset,
  PluginDetail,
  PluginListResponse,
  PluginReloadSummary,
  PluginSessionReloadSummary,
  PluginScope,
  PluginSummary,
  RegisteredMarketplace,
} from '../types/plugin'

type PluginStore = {
  plugins: PluginSummary[]
  pluginsContext: string | null
  marketplacePresets: MarketplacePreset[]
  registeredMarketplaces: RegisteredMarketplace[]
  marketplaceContext?: string
  discoveredMarketplace: MarketplaceDiscovery | null
  selectedMarketplacePlugin: MarketplacePlugin | null
  isMarketplaceLoading: boolean
  marketplaceError: string | null
  marketplaces: PluginListResponse['marketplaces']
  summary: PluginListResponse['summary'] | null
  selectedPlugin: PluginDetail | null
  selectedPluginContext: string | null
  lastReloadSummary: PluginReloadSummary | null
  lastSessionReload: PluginSessionReloadSummary | null
  refreshWarning: string | null
  isLoading: boolean
  isDetailLoading: boolean
  isApplying: boolean
  error: string | null
  fetchPlugins: (cwd?: string) => Promise<void>
  fetchMarketplaceCatalog: (cwd?: string) => Promise<void>
  discoverMarketplace: (name: string, cwd?: string) => Promise<void>
  fetchMarketplacePluginDetail: (marketplace: string, plugin: string, cwd?: string) => Promise<void>
  clearMarketplaceSelection: () => void
  fetchPluginDetail: (id: string, cwd?: string) => Promise<void>
  reloadPlugins: (cwd?: string, sessionId?: string) => Promise<PluginReloadSummary>
  enablePlugin: (id: string, scope?: PluginScope, cwd?: string, sessionId?: string) => Promise<string>
  disablePlugin: (id: string, scope?: PluginScope, cwd?: string, sessionId?: string) => Promise<string>
  bulkEnablePlugins: (plugins: PluginActionTarget[], cwd?: string, sessionId?: string) => Promise<number>
  bulkDisablePlugins: (plugins: PluginActionTarget[], cwd?: string, sessionId?: string) => Promise<number>
  updatePlugin: (id: string, scope?: PluginScope, cwd?: string, sessionId?: string) => Promise<string>
  uninstallPlugin: (id: string, scope?: PluginScope, keepData?: boolean, cwd?: string, sessionId?: string) => Promise<string>
  clearSelection: () => void
}

export type PluginActionTarget = {
  id: string
  scope?: PluginScope
}

export const usePluginStore = create<PluginStore>((set, get) => ({
  plugins: [],
  pluginsContext: null,
  marketplacePresets: [],
  registeredMarketplaces: [],
  discoveredMarketplace: null,
  selectedMarketplacePlugin: null,
  isMarketplaceLoading: false,
  marketplaceError: null,
  marketplaces: [],
  summary: null,
  selectedPlugin: null,
  selectedPluginContext: null,
  lastReloadSummary: null,
  lastSessionReload: null,
  refreshWarning: null,
  isLoading: false,
  isDetailLoading: false,
  isApplying: false,
  error: null,

  fetchPlugins: async (cwd) => {
    const requestVersion = ++listRequestVersion
    const context = cwd ?? ''
    const { selectedPluginContext, pluginsContext } = get()
    if (selectedPluginContext !== null && selectedPluginContext !== context) get().clearSelection()
    set({
      isLoading: true, error: null, pluginsContext: context,
      ...(pluginsContext !== null && pluginsContext !== context && {
        plugins: [], marketplaces: [], summary: null, lastReloadSummary: null, lastSessionReload: null, refreshWarning: null,
      }),
    })
    try {
      const data = await pluginsApi.list(cwd)
      if (requestVersion !== listRequestVersion) return
      set({
        plugins: data.plugins,
        marketplaces: data.marketplaces,
        summary: data.summary,
        isLoading: false,
      })
    } catch (err) {
      if (requestVersion !== listRequestVersion) return
      set({
        isLoading: false,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  },

  fetchMarketplaceCatalog: async (cwd) => {
    const requestVersion = ++marketplaceCatalogRequestVersion
    marketplaceBrowseRequestVersion++
    marketplaceDetailRequestVersion++
    set({
      marketplaceContext: cwd, registeredMarketplaces: [], discoveredMarketplace: null,
      selectedMarketplacePlugin: null, isMarketplaceLoading: true, marketplaceError: null,
    })
    try {
      const [{ presets }, { marketplaces }] = await Promise.all([
        pluginsApi.marketplacePresets(),
        pluginsApi.registeredMarketplaces(cwd),
      ])
      if (requestVersion !== marketplaceCatalogRequestVersion) return
      set({ marketplacePresets: presets, registeredMarketplaces: marketplaces, isMarketplaceLoading: false })
      const first = marketplaces.find(source => source.allowedByPolicy !== false)
      if (first) await get().discoverMarketplace(first.name, cwd)
    } catch (err) {
      if (requestVersion !== marketplaceCatalogRequestVersion) return
      set({ isMarketplaceLoading: false, marketplaceError: err instanceof Error ? err.message : String(err) })
    }
  },

  discoverMarketplace: async (name, cwd) => {
    const requestVersion = ++marketplaceBrowseRequestVersion
    marketplaceDetailRequestVersion++
    set({ isMarketplaceLoading: true, marketplaceError: null, discoveredMarketplace: null, selectedMarketplacePlugin: null })
    try {
      const discovery = await pluginsApi.discoverMarketplace(name, cwd)
      if (requestVersion !== marketplaceBrowseRequestVersion) return
      set({ discoveredMarketplace: discovery, isMarketplaceLoading: false })
    } catch (err) {
      if (requestVersion !== marketplaceBrowseRequestVersion) return
      set({ isMarketplaceLoading: false, marketplaceError: err instanceof Error ? err.message : String(err) })
    }
  },

  fetchMarketplacePluginDetail: async (marketplace, plugin, cwd) => {
    const requestVersion = ++marketplaceDetailRequestVersion
    set({ isMarketplaceLoading: true, marketplaceError: null, selectedMarketplacePlugin: null })
    try {
      const { detail } = await pluginsApi.marketplacePluginDetail(marketplace, plugin, cwd)
      if (requestVersion !== marketplaceDetailRequestVersion) return
      set({ selectedMarketplacePlugin: detail, isMarketplaceLoading: false })
    } catch (err) {
      if (requestVersion !== marketplaceDetailRequestVersion) return
      set({ isMarketplaceLoading: false, marketplaceError: err instanceof Error ? err.message : String(err) })
    }
  },

  clearMarketplaceSelection: () => {
    marketplaceDetailRequestVersion += 1
    set({ selectedMarketplacePlugin: null, marketplaceError: null, isMarketplaceLoading: false })
  },


  fetchPluginDetail: async (id, cwd) => {
    const requestVersion = ++detailRequestVersion
    const context = cwd ?? ''
    set({
      selectedPlugin: null,
      selectedPluginContext: context,
      isDetailLoading: true,
      error: null,
    })
    try {
      const { detail } = await pluginsApi.detail(id, cwd)
      if (requestVersion !== detailRequestVersion) return
      set({
        selectedPlugin: detail,
        selectedPluginContext: context,
        isDetailLoading: false,
      })
    } catch (err) {
      if (requestVersion !== detailRequestVersion) return
      set({
        selectedPlugin: null,
        selectedPluginContext: null,
        isDetailLoading: false,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  },

  reloadPlugins: async (cwd, sessionId) => {
    return enqueuePluginMutation(() => reloadForProject(set, get, cwd, sessionId), set)
  },

  enablePlugin: async (id, scope, cwd, sessionId) => {
    return enqueuePluginMutation(
      () => runAction(
        () => pluginsApi.enable({ id, scope, cwd: mutationCwd(scope, cwd) }),
        set,
        get,
        cwd,
        sessionId,
      ),
      set,
    )
  },

  disablePlugin: async (id, scope, cwd, sessionId) => {
    return enqueuePluginMutation(
      () => runAction(
        () => pluginsApi.disable({ id, scope, cwd: mutationCwd(scope, cwd) }),
        set,
        get,
        cwd,
        sessionId,
      ),
      set,
    )
  },

  bulkEnablePlugins: async (plugins, cwd, sessionId) => {
    return enqueuePluginMutation(
      () => runBulkAction(
        plugins,
        (plugin) => pluginsApi.enable({
          ...plugin,
          cwd: mutationCwd(plugin.scope, cwd),
        }),
        set,
        get,
        cwd,
        sessionId,
      ),
      set,
    )
  },

  bulkDisablePlugins: async (plugins, cwd, sessionId) => {
    return enqueuePluginMutation(
      () => runBulkAction(
        plugins,
        (plugin) => pluginsApi.disable({
          ...plugin,
          cwd: mutationCwd(plugin.scope, cwd),
        }),
        set,
        get,
        cwd,
        sessionId,
      ),
      set,
    )
  },

  updatePlugin: async (id, scope, cwd, sessionId) => {
    return enqueuePluginMutation(
      () => runAction(
        () => pluginsApi.update({ id, scope, cwd: mutationCwd(scope, cwd) }),
        set,
        get,
        cwd,
        sessionId,
      ),
      set,
    )
  },

  uninstallPlugin: async (id, scope, keepData = false, cwd, sessionId) => {
    return enqueuePluginMutation(
      () => runAction(
        () => pluginsApi.uninstall({
          id,
          scope,
          keepData,
          cwd: mutationCwd(scope, cwd),
        }),
        set,
        get,
        cwd,
        sessionId,
        true,
      ),
      set,
    )
  },

  clearSelection: () => {
    detailRequestVersion += 1
    set({
      selectedPlugin: null,
      selectedPluginContext: null,
      isDetailLoading: false,
    })
  },
}))

let listRequestVersion = 0
let detailRequestVersion = 0
let marketplaceCatalogRequestVersion = 0
let marketplaceBrowseRequestVersion = 0
let marketplaceDetailRequestVersion = 0
let mutationQueue: Promise<void> = Promise.resolve()
let pendingMutations = 0

function mutationCwd(scope: PluginScope | undefined, cwd: string | undefined) {
  return scope === 'project' || scope === 'local' ? cwd : undefined
}

async function enqueuePluginMutation<T>(
  mutation: () => Promise<T>,
  set: (updater: Partial<PluginStore>) => void,
): Promise<T> {
  pendingMutations += 1
  set({
    isApplying: true,
    lastSessionReload: null,
    refreshWarning: null,
  })

  const result = mutationQueue.then(mutation, mutation)
  mutationQueue = result.then(
    () => undefined,
    () => undefined,
  )

  try {
    return await result
  } finally {
    pendingMutations -= 1
    if (pendingMutations === 0) set({ isApplying: false })
  }
}

function inProject(state: PluginStore, cwd?: string) {
  const context = cwd ?? ''
  return (state.pluginsContext === null || state.pluginsContext === context)
    && (state.selectedPluginContext === null || state.selectedPluginContext === context)
}

async function reloadForProject(
  set: (updater: Partial<PluginStore>) => void,
  get: () => PluginStore,
  cwd?: string,
  sessionId?: string,
) {
  // Always reload the session that accepted the change. Only refresh the
  // visible list and detail if they still belong to that project.
  const { summary, session } = await pluginsApi.reload(cwd, sessionId)
  if (!inProject(get(), cwd)) return summary
  await get().fetchPlugins(cwd)
  if (!inProject(get(), cwd)) return summary
  const { selectedPlugin } = get()
  if (selectedPlugin) await get().fetchPluginDetail(selectedPlugin.id, cwd)
  if (inProject(get(), cwd)) set({ lastReloadSummary: summary, lastSessionReload: session ?? null })
  return summary
}

async function runAction(
  action: () => Promise<{ ok: true; message: string }>,
  set: (updater: Partial<PluginStore>) => void,
  get: () => PluginStore,
  cwd?: string,
  sessionId?: string,
  clearSelection = false,
): Promise<string> {
  const selected = get().selectedPlugin
  const { message } = await action()
  if (clearSelection && get().selectedPlugin === selected && inProject(get(), cwd)) get().clearSelection()

  try {
    await reloadForProject(set, get, cwd, sessionId)
  } catch (err) {
    if (inProject(get(), cwd)) set({
      refreshWarning: err instanceof Error ? err.message : String(err),
    })
  }
  return message
}

async function runBulkAction(
  plugins: PluginActionTarget[],
  action: (plugin: PluginActionTarget) => Promise<{ ok: true; message: string }>,
  set: (updater: Partial<PluginStore>) => void,
  get: () => PluginStore,
  cwd?: string,
  sessionId?: string,
): Promise<number> {
  if (plugins.length === 0) return 0

  let appliedCount = 0
  try {
    for (const plugin of plugins) {
      await action(plugin)
      appliedCount += 1
    }
  } catch (err) {
    if (appliedCount > 0) {
      try {
        await reloadForProject(set, get, cwd, sessionId)
      } catch {
        // Preserve the original mutation failure while best-effort reconciliation runs.
      }
    }
    throw err
  }

  try {
    await reloadForProject(set, get, cwd, sessionId)
  } catch (err) {
    if (inProject(get(), cwd)) set({
      refreshWarning: err instanceof Error ? err.message : String(err),
    })
  }
  return plugins.length
}
