import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'
import { getAuthToken } from '@/api/client'
import { connectionSignal } from '@/api/connectionLifetime'
import { Button } from '@/components/ui/Button'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { formatBytes } from '@/lib/formatBytes'
import { fetchMediaBlob, MAX_BUFFERED_MEDIA_BYTES, serverMediaUrl } from '@/lib/mediaPreview'
import { PanelMessage } from '@/components/workspace/surfaces/PanelMessage'

type Props = {
  src: string
  kind: 'audio' | 'video'
  label?: string
  size?: number
  inline?: boolean
  onRetry?: () => void
  systemAction?: ReactNode
  fallback?: ReactNode
  footer?: ReactNode
}

let playing: HTMLMediaElement | null = null

function fileName(src: string) {
  if (/^(blob|data):/i.test(src)) return ''
  const name = src.split(/[?#]/)[0]!.split('/').pop() ?? ''
  try { return decodeURIComponent(name) } catch { return name }
}

function duration(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return ''
  const minutes = Math.floor(seconds / 60)
  const pad = (n: number) => String(Math.floor(n)).padStart(2, '0')
  return (minutes >= 60 ? Math.floor(minutes / 60) + ':' : '') + pad(minutes % 60) + ':' + pad(seconds % 60)
}

export function MediaPlayer(props: Props) {
  return <Playback key={props.src} {...props} />
}

function Playback({ src, kind, label, size, inline, onRetry, systemAction, fallback, footer }: Props) {
  const t = useTranslation()
  const [attempt, setAttempt] = useState(0)
  const [disconnected, setDisconnected] = useState(false)
  const [failed, setFailed] = useState(!src)
  const [metadata, setMetadata] = useState<string[] | null>(null)
  const [unsupported, setUnsupported] = useState(false)
  const [blob, setBlob] = useState<string>()
  const [buffering, setBuffering] = useState(false)
  const current = useRef<HTMLMediaElement | null>(null)
  const resume = useRef(false)
  const local = serverMediaUrl(src)
  const remote = local?.protocol === 'https:' && local.origin !== window.location.origin
  const deferred = !!local && !local.searchParams.has('mt') && !!getAuthToken() && !getDesktopHost().isDesktop
  const video = kind === 'video'
  const name = fileName(src)
  const title = label || name || t(video ? 'openWith.fileType.video' : 'openWith.fileType.audio')
  const needsBlob = remote || buffering
  const oversized = size !== undefined && size > MAX_BUFFERED_MEDIA_BYTES

  useLayoutEffect(() => {
    if (disconnected) return
    const lifetime = connectionSignal()
    const request = new AbortController()
    let objectUrl: string | undefined
    const stop = () => {
      request.abort()
      const element = current.current
      if (element && (!element.paused || playing === element)) element.pause()
      if (element === playing) playing = null
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      objectUrl = undefined
    }
    const disconnect = () => {
      stop()
      setDisconnected(true)
    }
    lifetime.addEventListener('abort', disconnect, { once: true })
    if (needsBlob && !oversized) {
      void fetchMediaBlob(src, request.signal).then(data => {
        if (request.signal.aborted) return
        objectUrl = URL.createObjectURL(data)
        setBlob(objectUrl)
      }).catch(() => {
        if (!request.signal.aborted) setFailed(true)
      })
    }
    return () => {
      lifetime.removeEventListener('abort', disconnect)
      stop()
    }
  }, [src, needsBlob, oversized, attempt, disconnected])

  if (disconnected) return null
  if (failed || (needsBlob && oversized)) {
    if (fallback) return fallback
    return (
      <PanelMessage
        compact={inline}
        icon={CircleAlert}
        message={t(oversized ? 'workspace.previewState.tooLarge' : 'workspace.document.parseFailed')}
        action={<>
          <Button variant="secondary" size="sm" onClick={() => {
            setFailed(!src)
            setMetadata(null)
            setUnsupported(false)
            setBuffering(false)
            setBlob(undefined)
            setAttempt(value => value + 1)
            onRetry?.()
          }}>{t('common.retry')}</Button>
          {systemAction}
        </>}
      />
    )
  }

  const retry = attempt && local ? new URL(local) : null
  if (retry) retry.searchParams.set('r', String(attempt))
  const source = needsBlob ? blob : retry?.href ?? src
  const Tag = video ? 'video' : 'audio'
  return (
    <span
      className={'not-prose flex w-full min-w-0 flex-col gap-2 ' + (inline ? 'my-2 max-w-xl' : '')}
      onClick={event => {
        event.stopPropagation()
        if (event.currentTarget.closest('a')) event.preventDefault()
      }}
      onKeyDown={event => event.stopPropagation()}
    >
      {inline && !video && (
        <span className="flex min-w-0 items-baseline gap-2 text-[12px]">
          <span className="truncate font-medium text-[var(--color-text-primary)]">{title}</span>
          {name && name !== title && <span className="truncate text-[var(--color-text-tertiary)]">{name}</span>}
        </span>
      )}
      {source && (
        <Tag
          key={attempt}
          ref={node => { current.current = node }}
          src={source}
          aria-label={title}
          controls
          preload={deferred && !needsBlob ? 'none' : 'metadata'}
          playsInline={video}
          className={video ? 'max-h-[min(65vh,640px)] w-full rounded-[var(--radius-md)] bg-black object-contain' : 'h-10 w-full min-w-0'}
          onPlay={event => {
            if (playing && playing !== event.currentTarget) playing.pause()
            playing = event.currentTarget
            resume.current = true
          }}
          onPause={() => { resume.current = false }}
          onError={() => {
            if (!needsBlob && local && getAuthToken()) setBuffering(true)
            else setFailed(true)
          }}
          onLoadedMetadata={event => {
            const media = event.currentTarget
            const info = [duration(media.duration)]
            if (media instanceof HTMLVideoElement) {
              if (media.videoWidth && media.videoHeight) info.unshift(media.videoWidth + ' × ' + media.videoHeight)
              else setUnsupported(true)
            }
            if (size !== undefined) info.push(formatBytes(size))
            setMetadata(info.filter(Boolean))
            if (blob && resume.current) void media.play().catch(() => {})
          }}
        />
      )}
      {footer}
      {!inline && (
        <span className="flex flex-wrap items-center justify-center gap-2 text-[12px] text-[var(--color-text-tertiary)]" role="status">
          {unsupported ? t('workspace.document.unsupported') : metadata?.join(' · ') ?? t('workspace.previewState.loading')}
          {unsupported && systemAction}
        </span>
      )}
    </span>
  )
}
