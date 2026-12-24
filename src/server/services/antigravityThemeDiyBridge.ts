import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { toolError, type LocalToolService } from './antigravityLocalMcpBridge.js'
import { parseTheme, themePalettes, ThemeValidationError, type ThemeManifest } from './themeSchema.js'
import { ThemeService } from './themeService.js'

export type AntigravityThemeDiyOptions = {
  enabled(sessionId: string): boolean
  preview?(sessionId: string, draft: ThemeManifest | null): void | boolean | Promise<void | boolean>
}

export const ANTIGRAVITY_THEME_DIY_SERVER_NAME = 'echoflow-theme-diy'
const instructions = ANTIGRAVITY_THEME_DIY_SERVER_NAME +
  ' provides ThemeDiy. Inspect palettes, preview a complete color draft, then save it in the same turn if requested.'

export function resolveAntigravityThemeDiyToolName(name: unknown) {
  if (typeof name === 'string' && /^mcp(?:_echoflow[-_]theme[-_]diy_|__echoflow[-_]theme[-_]diy__)themediy$/i.test(name)) return 'ThemeDiy'
}

export function isAntigravityThemeDiyToolName(name: unknown) {
  return resolveAntigravityThemeDiyToolName(name) !== undefined
}

const properties = {
  action: { type: 'string', enum: ['inspect', 'preview', 'save'] },
  name: { type: 'string', maxLength: 100 },
  baseGround: { type: 'string', enum: ['light', 'dark'] },
  base: { type: 'string', enum: Object.keys(themePalettes) },
  tokens: { type: 'object', additionalProperties: { type: 'string', pattern: '^#[a-fA-F0-9]{6}$' } },
  windowBackground: { type: 'string' },
}

const tool: Tool = {
  name: 'ThemeDiy',
  description: 'Inspect the EchoFlow theme palette. Preview with name, baseGround, optional base and a tokens object of #RRGGBB colors. Save the latest preview in this turn as a new theme only when requested.',
  inputSchema: { type: 'object', properties, required: ['action'], additionalProperties: false },
}

export function estimateAntigravityThemeDiyTokens() {
  return Math.round((instructions.length + JSON.stringify(tool).length) / 4)
}

function result(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] }
}

export function createAntigravityThemeDiy(sessionId: string, options: AntigravityThemeDiyOptions): LocalToolService {
  function enabled() {
    try {
      return options.enabled(sessionId) === true
    } catch {
      return false
    }
  }

  return {
    name: ANTIGRAVITY_THEME_DIY_SERVER_NAME, tools: [tool], enabled, instructions,
    begin(context, isCurrent) {
      let draft: { manifest: ThemeManifest; revision: number } | undefined
      let previewing = false
      let tail = Promise.resolve()

      async function publish(theme: ThemeManifest | null) {
        if (!options.preview) return false
        try {
          return await options.preview(sessionId, theme && structuredClone(theme)) !== false
        } catch {
          return false
        }
      }

      async function clear() {
        draft = undefined
        if (!previewing) return
        previewing = false
        await publish(null)
      }

      async function run(args: Record<string, unknown>, signal: AbortSignal) {
        const active = () => isCurrent() && !context.signal.aborted && !signal.aborted && enabled()
        if (!active()) return toolError('ThemeDiy is disabled or the turn ended')
        const { action } = args
        const fields = Object.keys(args)
        if (action === 'inspect' && fields.length === 1) {
          const { revision, activeId, themes } = await ThemeService.read()
          if (!active()) return toolError('ThemeDiy inspection cancelled')
          return result({
            operation: 'inspected', revision, activeId, palettes: themePalettes,
            active: themes.find(entry => entry.id === activeId)?.manifest.name,
            draft: draft?.manifest,
          })
        }
        if (action === 'preview' && fields.every(key => Object.hasOwn(properties, key))) {
          const manifest = parseTheme({ ...args, schemaVersion: 1 })
          const { revision } = await ThemeService.read()
          if (!active()) return toolError('ThemeDiy preview cancelled')
          draft = { manifest, revision }
          previewing = !!options.preview
          const hotReloaded = await publish(manifest)
          if (!active()) {
            await clear()
            return toolError('ThemeDiy preview cancelled')
          }
          return result({ operation: 'previewed', hotReloaded, draft: manifest })
        }
        if (action === 'save' && fields.length === 1) {
          if (!draft) return toolError('Preview a theme in this turn before saving')
          const { manifest, revision } = draft
          const saved = await ThemeService.update('save', { theme: manifest, expectedRevision: revision })
          const entry = saved.themes.at(-1)!
          await clear()
          return result({ operation: 'saved', revision: saved.revision, theme: { id: entry.id, ...entry.manifest } })
        }
        return toolError('Invalid arguments for ThemeDiy')
      }

      return {
        call(_name, args, signal) {
          // Serialize preview and save so two concurrent requests cannot consume one draft twice.
          const pending = tail.then(() => run(args, signal)).catch(error =>
            error instanceof ThemeValidationError
              ? toolError('Invalid arguments for ThemeDiy (' + error.code + ')')
              : toolError('Theme library unavailable or changed. Inspect it before continuing.'),
          )
          tail = pending.then(() => {})
          return pending
        },
        dispose: clear,
      }
    },
  }
}
