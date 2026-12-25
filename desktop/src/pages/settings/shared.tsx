import type { TranslationKey } from '@/i18n'
import type { WebSearchMode } from '@/types/settings'

/** The WebSearch providers every settings panel offers. Shared so a provider
 *  added to one panel (DeepSeek) is never silently missing from the other. */
export const WEB_SEARCH_MODE_VALUES: readonly WebSearchMode[] = [
  'auto', 'tavily', 'brave', 'deepseek', 'anthropic', 'disabled',
]

/** Literal label keys keep the five-locale i18n key scan honest. */
export const WEB_SEARCH_MODE_LABEL_KEYS: Record<WebSearchMode, TranslationKey> = {
  auto: 'settings.general.webSearch.mode.auto',
  tavily: 'settings.general.webSearch.mode.tavily',
  brave: 'settings.general.webSearch.mode.brave',
  deepseek: 'settings.general.webSearch.mode.deepseek',
  anthropic: 'settings.general.webSearch.mode.anthropic',
  disabled: 'settings.general.webSearch.mode.disabled',
}

const MAX_PROXY_URL_LENGTH = 2_048

export function isValidHttpProxyUrl(value: string, allowCredentials = false): boolean {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_PROXY_URL_LENGTH || /[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) {
    return false
  }

  try {
    const url = new URL(trimmed)
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && !!url.hostname
      && (allowCredentials || (!url.username && !url.password))
      && (url.port === '' || (Number(url.port) >= 1 && Number(url.port) <= 65_535))
  } catch {
    return false
  }
}
