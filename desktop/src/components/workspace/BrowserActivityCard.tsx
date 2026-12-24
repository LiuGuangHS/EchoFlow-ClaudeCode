import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Globe, MousePointer2, Pause, PictureInPicture2, Play } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { subscribeConnection } from '@/api/connectionLifetime'
import { useTranslation } from '@/i18n'
import {
  browserReplay, controlBrowserTab, loadBrowserReplay, sendBrowserInput, watchBrowserActivity,
  type BrowserActivity, type BrowserManualInput,
} from '@/lib/workspace/browserActivity'

type Props = {
  activity: BrowserActivity
  /** Only the live, authenticated session binding supplies this value. */
  liveRunId?: string
  replay?: readonly BrowserActivity[]
  summary?: ReactNode
  onShowMessage?: (activity: BrowserActivity) => void
}

export function BrowserActivityCard(props: Props) {
  const { hostId, sessionId, turnId, messageId, runId, tabId, driver } = props.activity
  const identity = JSON.stringify([hostId, sessionId, turnId, messageId, runId, tabId, driver])
  return <Activity key={identity} {...props} />
}

function Activity({ activity, liveRunId, replay, summary, onShowMessage }: Props) {
  const t = useTranslation()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    return subscribeConnection(() => setOpen(false))
  }, [open])
  const live = liveRunId === activity.runId && activity.state !== 'closed'
  const title = t(activity.driver === 'system' ? 'workspace.browser.use.system' : 'workspace.browser.use.builtin')
  return (
    <Card as="article" padding="sm" surface="low" aria-label={title}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Globe size={16} strokeWidth={1.75} aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm">{activity.origin || title}</span>
        {onShowMessage && (
          <Button size="sm" variant="ghost" onClick={() => onShowMessage(activity)}>
            {t('workspace.browser.use.message')}
          </Button>
        )}
        <Button size="sm" variant="secondary" icon={<PictureInPicture2 size={15} strokeWidth={1.75} aria-hidden />}
          onClick={() => setOpen(true)}>
          {t(live ? 'workspace.browser.use.watch' : 'workspace.browser.use.replay')}
        </Button>
      </div>
      {summary && (
        <details className="mt-1 text-sm text-[var(--color-text-secondary)]">
          <summary className="cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
            {t('workspace.browser.use.summary')}
          </summary>
          {summary}
        </details>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title={title} width={760} typography="interface">
        {open && <BrowserViewer activity={activity} live={live} replay={replay} />}
      </Modal>
    </Card>
  )
}

function BrowserViewer({ activity, live, replay }: Pick<Props, 'activity' | 'replay'> & { live: boolean }) {
  const t = useTranslation()
  const [target] = useState(activity)
  const [timeline, setTimeline] = useState(() => browserReplay(activity, replay ?? [activity]))
  const [selection, setSelection] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const errorId = useId()
  const request = useRef<AbortController | null>(null)
  const image = useRef<HTMLImageElement>(null)
  useEffect(() => {
    if (!live && replay) return
    const controller = new AbortController()
    request.current = controller
    const pending = live
      ? watchBrowserActivity(target, controller.signal, setTimeline)
      : loadBrowserReplay(target, controller.signal).then(saved => {
        if (!controller.signal.aborted) setTimeline(saved)
      })
    void pending.catch(() => {
      if (!controller.signal.aborted) setError(true)
    })
    return () => {
      controller.abort()
      request.current = null
    }
  }, [target, live, replay])

  const { events } = timeline
  const current = events[events.length - 1]
  const frames = events.filter(event => event.image)
  const index = selection === null ? frames.length - 1 : Math.max(0, frames.findIndex(frame => frame.sequence === selection))
  const shown = frames[index]
  const next = frames[index + 1]?.sequence
  useEffect(() => {
    if (!playing) return
    if (next === undefined) {
      setPlaying(false)
      return
    }
    const timer = setTimeout(() => setSelection(next), 900)
    return () => clearTimeout(timer)
  }, [playing, next])
  const select = (sequence: number | null) => {
    setPlaying(false)
    setSelection(sequence)
  }
  const cursor = shown && events.filter(event => event.cursor && event.documentId === shown.documentId &&
    event.sequence <= (selection === null ? current!.sequence : shown.sequence)).slice(-6)
  const controllable = current && live && timeline.connected && timeline.canControl && selection === null && !playing
  const paused = current?.state === 'paused'
  const canInput = controllable && paused && timeline.canInput && shown === current && current.action === 'frame'
  const interactive = canInput || (controllable && paused && current.action === 'manual' && shown?.documentId === current.documentId)
  const change = async (input?: BrowserManualInput) => {
    const signal = request.current?.signal
    if (!controllable || !signal || signal.aborted || busy) return
    if (input && (!canInput || !image.current?.complete || !image.current.naturalWidth)) return
    setBusy(true)
    setError(false)
    try {
      if (input) await sendBrowserInput(current, input, signal)
      else await controlBrowserTab(current, paused ? 'resume' : 'takeover', signal)
    } catch {
      if (!signal.aborted) setError(true)
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  function point(event: React.MouseEvent<HTMLElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - rect.left) / rect.width
    const y = (event.clientY - rect.top) / rect.height
    if (x >= 0 && x < 1 && y >= 0 && y < 1) return { x, y }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {interactive && (
        <form key={'url-' + current.documentId} className="flex items-center gap-2" onSubmit={event => {
          event.preventDefault()
          const url = String(new FormData(event.currentTarget).get('url') ?? '').trim()
          if (url) void change({ kind: 'navigate', url })
        }}>
          <Input type="url" name="url" size="md" containerClassName="min-w-0 flex-1" maxLength={8192} autoComplete="off"
            aria-label={t('workspace.browser.address')} placeholder={current.origin ?? t('browser.addressPlaceholder')} />
          <Button type="submit" size="base" variant="secondary" disabled={busy || !canInput}>{t('workspace.browser.visitAddress')}</Button>
        </form>
      )}
      {shown ? (
        <div className="relative overflow-hidden rounded-[var(--radius-md)]">
          <img ref={image} draggable={false} className="block h-auto w-full" src={'data:image/jpeg;base64,' + shown.image} alt={t('browser.capture')} />
          {interactive && (
            <button type="button" aria-label={t('workspace.browser.use.interact')} aria-disabled={!canInput || busy}
              aria-describedby={error ? errorId : undefined}
              className="absolute inset-0 cursor-crosshair focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
              onClick={event => {
                const location = point(event)
                if (location) void change({ kind: 'click', ...location })
              }}
              onWheel={event => {
                if (event.ctrlKey || event.metaKey) return
                const location = point(event)
                if (!location) return
                event.stopPropagation()
                const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? event.currentTarget.clientHeight : 1
                const delta = (value: number) => Math.max(-4096, Math.min(4096, value * unit))
                void change({ kind: 'scroll', ...location, deltaX: delta(event.deltaX), deltaY: delta(event.deltaY) })
              }}
              onKeyDown={event => {
                if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return
                const key = manualKeys.find(key => key === event.key)
                if (!key && event.key.length !== 1) return
                event.preventDefault()
                event.stopPropagation()
                if (key) void change({ kind: 'key', key, ...(event.shiftKey && { shift: true }) })
                else void change({ kind: 'text', text: event.key })
              }}
            />
          )}
          {cursor?.map((event, i) => (
            <MousePointer2 key={event.sequence} aria-hidden size={16} strokeWidth={1.75}
              className="pointer-events-none absolute fill-[var(--color-text-primary)] text-[var(--color-surface)]"
              style={{ left: event.cursor!.x * 100 + '%', top: event.cursor!.y * 100 + '%', opacity: (i + 1) / cursor.length }} />
          ))}
        </div>
      ) : (
        <span role="status">{t('workspace.browser.use.noFrame')}</span>
      )}
      {interactive && (
        <form key={'text-' + current.documentId} className="flex items-center gap-2" onSubmit={event => {
          event.preventDefault()
          const text = String(new FormData(event.currentTarget).get('text') ?? '')
          if (!text || busy || !canInput) return
          void change({ kind: 'text', text })
          event.currentTarget.reset()
        }}>
          <Input name="text" size="md" containerClassName="min-w-0 flex-1" maxLength={8192} autoComplete="off" spellCheck={false}
            aria-label={t('workspace.browser.use.input')} placeholder={t('workspace.browser.use.input')} />
          <Button type="submit" size="base" variant="secondary" disabled={busy || !canInput}>{t('common.send')}</Button>
        </form>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {frames.length > 1 && <>
          <IconButton label={t('workspace.browser.use.previous')} icon={<ChevronLeft size={16} strokeWidth={1.75} />}
            disabled={index <= 0} onClick={() => select(frames[index - 1]!.sequence)} />
          <IconButton label={t(playing ? 'workspace.browser.use.pause' : 'workspace.browser.use.play')}
            icon={playing ? <Pause size={15} strokeWidth={1.75} /> : <Play size={15} strokeWidth={1.75} />}
            onClick={() => {
              if (!playing && next === undefined) setSelection(frames[0]!.sequence)
              setPlaying(!playing)
            }} />
          <span className="text-xs tabular-nums">
            {t('workspace.browser.use.frame', { index: index + 1, total: frames.length })}
          </span>
          <IconButton label={t('workspace.browser.use.next')} icon={<ChevronRight size={16} strokeWidth={1.75} />}
            disabled={next === undefined} onClick={() => select(frames[index + 1]!.sequence)} />
        </>}
        <div className="ml-auto flex items-center gap-2">
          {!controllable && <span className="text-xs text-[var(--color-text-secondary)]">{t('workspace.browser.use.readOnly')}</span>}
          {selection !== null && timeline.connected && (
            <Button variant="ghost" size="sm" onClick={() => select(null)}>{t('workspace.browser.use.live')}</Button>
          )}
          {controllable && (
            <Button size="sm" loading={busy} onClick={() => void change()} aria-describedby={error ? errorId : undefined}>
              {t(paused ? 'workspace.browser.use.resume' : 'workspace.browser.use.takeover')}
            </Button>
          )}
        </div>
      </div>
      {error && <span id={errorId} role="alert">{t('workspace.browser.use.failed')}</span>}
    </div>
  )
}

// Keep Tab and Escape available to the surrounding dialog.
const manualKeys = ['Enter', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'] as const
