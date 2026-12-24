import { workspaceMediaKind } from '@/lib/fileCapabilities'
import { normalizeMarkdownImageDestination } from '@/lib/markdownImages'

const inlineAudio = /^data:audio\/(?:mpeg|mp3|wav|x-wav|ogg|mp4|aac|flac|opus);base64,[a-z0-9+/=\r\n]+$/i

/** Normalize local destinations in an inert template before DOMPurify strips
 * file: and drive-letter paths. Sanitization still covers all author markup. */
export function normalizeAudioPaths(html: string) {
  if (typeof document === 'undefined' || !/<audio\b/i.test(html)) return html
  const template = document.createElement('template')
  template.innerHTML = html
  template.content.querySelectorAll('audio[src], audio source[src]').forEach(node => {
    const src = node.getAttribute('src')!
    node.setAttribute('src', normalizeMarkdownImageDestination(src))
  })
  return template.innerHTML
}

function isAudio(src: string) {
  return inlineAudio.test(src) || workspaceMediaKind(src.split(/[?#]/)[0]!) === 'audio'
}

/** Only the resolver can mint a local URL. Rebuilding the node removes
 * autoplay, alternate sources and attributes on untrusted HTML. */
export function prepareMarkdownAudio(container: DocumentFragment, resolve?: (src: string) => string | null) {
  container.querySelectorAll('[data-md-audio]').forEach(node => node.removeAttribute('data-md-audio'))
  container.querySelectorAll('video, track').forEach(node => node.remove())
  container.querySelectorAll('audio, img').forEach(node => {
    const src = node.getAttribute('src')?.trim() ?? ''
    if (node.localName === 'img' && !isAudio(src)) return
    const candidates = [src, ...Array.from(node.querySelectorAll('source[src]'), child => child.getAttribute('src')!.trim())]
    for (const candidate of candidates) {
      if (!candidate || !isAudio(candidate)) continue
      if (!inlineAudio.test(candidate) && (/^[a-z][\w+.-]*:/i.test(candidate) || candidate.startsWith('//'))) continue
      const url = inlineAudio.test(candidate) ? candidate : resolve?.(candidate)
      if (!url) continue
      const player = document.createElement('audio')
      player.setAttribute('src', url)
      const label = node.getAttribute('alt') ?? node.getAttribute('aria-label') ?? node.getAttribute('title')
      if (label) player.setAttribute('aria-label', label)
      node.replaceWith(player)
      return
    }
    node.remove()
  })
}
