import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import {
  mixThemeColors, resolveThemeColors, themeContrast, themeGround, themePalettes, themeRgb,
  type ThemeManifest, type ThemeVisuals,
} from '@/api/themes'
import { draftFailure, useThemeStore } from '@/stores/themeStore'
import { useUIStore } from '@/stores/uiStore'
import { THEME_BACKGROUNDS } from '@/theme/systemAppearance'
import { themeImageBlob } from './themePack'
import './theme.css'

const rgbSources = new Set(['--cc-bg', '--cc-s1', '--cc-t1', '--cc-t2', '--cc-bd2', '--cc-ac'])

function paint(theme: ThemeManifest, id: string) {
  const root = document.documentElement
  const meta = document.querySelector('meta[name="theme-color"]')
  const original = {
    mode: useUIStore.getState().theme,
    base: root.getAttribute('data-theme'),
    scheme: root.style.colorScheme,
    meta: meta?.getAttribute('content'),
  }
  const colors = resolveThemeColors(theme)
  const previous = new Map<string, [string, string]>()
  function override(key: string, value: string) {
    previous.set(key, [root.style.getPropertyValue(key), root.style.getPropertyPriority(key)])
    root.style.setProperty(key, value)
  }
  for (const [key, value] of Object.entries(colors)) {
    override(key, value)
    if (rgbSources.has(key)) override(key + '-rgb', themeRgb(value).join(', '))
  }
  // Error buttons use the original palette's foreground independently of a
  // user-supplied accent, which may now require the opposite foreground.
  override('--color-on-error', themePalettes[theme.base]['--cc-on-ac'])
  if (theme.visuals?.wallpaper) override('--theme-wallpaper-tint', String(1 - wallpaperOpacity(theme)))
  root.dataset.customTheme = id
  function applyBase() {
    if (root.dataset.theme !== theme.base) root.dataset.theme = theme.base
    root.style.colorScheme = theme.baseGround
    meta?.setAttribute('content', theme.windowBackground ?? colors['--cc-bg'])
  }
  applyBase()
  // uiStore also paints on system and cross-window preference changes. Let it
  // own the preferences and keep the temporary layer visible over that paint.
  const observer = new MutationObserver(applyBase)
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
  return () => {
    observer.disconnect()
    delete root.dataset.customTheme
    for (const [key, [value, priority]] of previous) {
      if (value) root.style.setProperty(key, value, priority)
      else root.style.removeProperty(key)
    }
    const current = useUIStore.getState().theme
    const changed = current !== original.mode
    const base = changed ? current : original.base
    if (base) root.dataset.theme = base
    else root.removeAttribute('data-theme')
    root.style.colorScheme = changed ? themeGround(current) : original.scheme
    const background = changed ? THEME_BACKGROUNDS[current] : original.meta
    if (background == null) meta?.removeAttribute('content')
    else meta?.setAttribute('content', background)
  }
}

// Bound even the brightest or darkest pixel behind text, including tertiary
// text in compact chat. The input image itself stays unmodified for export.
function wallpaperOpacity(theme: ThemeManifest) {
  const colors = resolveThemeColors(theme)
  const text = [colors['--cc-t1'], colors['--cc-t2'], colors['--cc-t3'], colors['--cc-ac'], colors['--cc-ac2']]
  const requested = Math.min(0.25, theme.visuals?.wallpaper?.opacity ?? 0.12)
  for (let opacity = requested; opacity > 0; opacity -= 0.01) {
    const readable = ['#000000', '#ffffff'].every(extreme => {
      const surface = mixThemeColors(colors['--cc-bg'], extreme, opacity)
      return text.every(color => themeContrast(color, surface) >= 4.5)
    })
    if (readable) return opacity
  }
  return 0
}

function ThemeImages({ theme }: { theme: ThemeManifest }) {
  const { wallpaper, mascot }: ThemeVisuals = theme.visuals ?? {}
  const corner = useRef<HTMLImageElement>(null)
  const source = wallpaper?.source
  const scope = wallpaper?.scope
  const cornerSource = mascot?.assetId
  useLayoutEffect(() => {
    if (!source) return
    const root = document.documentElement
    const url = URL.createObjectURL(themeImageBlob(source))
    root.dataset.themeWallpaper = scope ?? 'both'
    root.style.setProperty('--theme-wallpaper', 'url("' + url + '")')
    return () => {
      delete root.dataset.themeWallpaper
      root.style.removeProperty('--theme-wallpaper')
      URL.revokeObjectURL(url)
    }
  }, [source, scope])

  useLayoutEffect(() => {
    if (!cornerSource || !corner.current) return
    const url = URL.createObjectURL(themeImageBlob(cornerSource))
    corner.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [cornerSource])

  if (!mascot) return null
  return createPortal(
    <img
      ref={corner}
      data-theme-mascot={mascot.scale ?? 'md'}
      className="pointer-events-none fixed bottom-4 right-4 z-[var(--z-nav)] max-h-[24vh] max-w-[22vw] select-none object-contain"
      style={{ opacity: mascot.opacity ?? 0.5 }}
      draggable={false}
      aria-hidden="true"
      alt=""
    />,
    document.body,
  )
}

type ThemeRuntimeProps = {
  hostId: string | null
  connectionId: string | number | null
}

export function ThemeRuntime({ hostId, connectionId }: ThemeRuntimeProps) {
  const { connect, refresh, snapshot, draft, preview, hostId: connectedHost, connectionId: generation } = useThemeStore()
  useLayoutEffect(() => {
    const disconnect = connect(hostId, connectionId)
    const onFocus = () => { void refresh() }
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      disconnect()
    }
  }, [connect, refresh, hostId, connectionId])

  const ready = hostId && connectedHost === hostId && connectionId === generation
  const local = preview && draft && !draftFailure(draft) ? draft : null
  const saved = snapshot?.themes.find(entry => entry.id === snapshot.activeId)
  const theme = ready ? local ?? saved?.manifest : null
  const id = local ? 'preview' : saved?.id
  useLayoutEffect(() => {
    if (theme && id) return paint(theme, id)
  }, [theme, id])
  return theme?.visuals ? <ThemeImages theme={theme} /> : null
}
