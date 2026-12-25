import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { connectionSignal, subscribeConnection } from '@/api/connectionLifetime'
import { sessionsApi, type BackgroundOutput } from '@/api/sessions'
import { Button } from '@/components/ui/Button'
import { LoadingState } from '@/components/ui/LoadingState'
import { CopyButton } from '@/components/ui/CopyButton'
import { useTranslation } from '@/i18n'
import { useChatStore } from '@/stores/chatStore'
import { sanitizeShellOutput } from '@/lib/shellOutput'

type Props = {
  sessionId: string
  taskId: string
  toolUseId?: string
  running: boolean
}

export function BackgroundTaskOutput(props: Props) {
  return <OutputDisclosure key={JSON.stringify([props.sessionId, props.taskId])} {...props} />
}

function OutputDisclosure(props: Props) {
  const lifetime = useSyncExternalStore(subscribeConnection, connectionSignal)
  const [owner, setOwner] = useState<AbortSignal | null>(null)
  const t = useTranslation()
  const open = lifetime === owner && !lifetime.aborted
  return <div className="mt-1 min-w-0">
    <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOwner(open ? null : lifetime)}>
      {t('trajectory.context.commandOutput')}
    </Button>
    {open && <OutputReader {...props} />}
  </div>
}

function OutputReader({ sessionId, taskId, toolUseId, running }: Props) {
  const t = useTranslation()
  const command = useChatStore(state => {
    if (!toolUseId) return
    const row = state.sessions[sessionId]?.messages.find(message => message.type === 'tool_use' && message.toolUseId === toolUseId)
    if (row?.type !== 'tool_use' || !['Bash', 'PowerShell'].includes(row.toolName)) return
    const input = row.input
    if (input && typeof input === 'object' && 'command' in input && typeof input.command === 'string') return input.command
  })
  const [output, setOutput] = useState<BackgroundOutput>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [page, setPage] = useState<{ before?: number }>({})
  const body = useRef<HTMLPreElement>(null)
  const follow = useRef(true)

  const poll = running && page.before === undefined
  useEffect(() => {
    const lifetime = connectionSignal()
    const controller = new AbortController()
    let timer: number | undefined
    async function read() {
      if (lifetime.aborted || controller.signal.aborted) return
      setBusy(true)
      try {
        const result = await sessionsApi.backgroundOutput(sessionId, taskId, controller.signal, page.before)
        if (lifetime.aborted || controller.signal.aborted) return
        if (result.taskId !== taskId || (page.before !== undefined && (result.startOffset ?? Infinity) >= page.before)) {
          throw new Error('Unexpected output page')
        }
        setFailed(false)
        setOutput(previous => page.before !== undefined && previous && result.state === 'available'
          ? { ...result, text: result.text + previous.text }
          : result)
        if (poll) timer = window.setTimeout(read, 2500)
      } catch {
        if (!controller.signal.aborted && !lifetime.aborted) setFailed(true)
      } finally {
        if (!controller.signal.aborted) setBusy(false)
      }
    }
    void read()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [sessionId, taskId, poll, page])

  useEffect(() => {
    if (body.current && follow.current && !page.before) body.current.scrollTop = body.current.scrollHeight
  }, [output, page.before])

  const text = sanitizeShellOutput(output?.text ?? '')
  return <div className="min-w-0 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] p-2">
    {command && <pre className="mb-2 max-h-32 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">{command}</pre>}
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => { follow.current = true; setPage({}) }}>
        {t('workspace.review.refresh')}
      </Button>
      {text && <CopyButton text={text} label={t('common.copy')} copiedLabel={t('common.copied')} />}
      {output?.truncated && <span role="status">{t('trace.truncatedShort')} · {output.totalBytes} B</span>}
      {!!output?.startOffset && output.truncated && <Button size="sm" variant="secondary" disabled={busy}
        onClick={() => { follow.current = false; setPage({ before: output.startOffset }) }}>
        {t('trace.list.loadMore')}
      </Button>}
    </div>
    {failed && <div role="alert" className="mt-2 text-sm text-[var(--color-error)]">{t('chat.backgroundTasks.outputFailed')}</div>}
    {!failed && !output && <LoadingState variant="inline" size="sm" label={t('common.loading')} className="mt-2" />}
    {output?.state === 'missing' && <div role="status">{t('workspace.previewState.missing')}</div>}
    {output?.state === 'empty' && <div role="status">{t('tool.noOutput')}</div>}
    {text && <pre ref={body} tabIndex={0} aria-label={t('trajectory.context.commandOutput')}
      onScroll={event => {
        const node = event.currentTarget
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 8
      }}
      className="mt-2 max-h-[46vh] overflow-auto whitespace-pre-wrap break-words font-mono text-xs focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">{text}</pre>}
  </div>
}
