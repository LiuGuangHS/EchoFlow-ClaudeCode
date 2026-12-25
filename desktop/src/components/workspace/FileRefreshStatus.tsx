import { useTranslation } from '@/i18n'

type Props = { updating: true } | { reason: string }

/** A non-blocking notice while the last loaded file remains readable. */
export function FileRefreshStatus(props: Props) {
  const t = useTranslation()
  return (
    <p role="status" className="shrink-0 border-t border-[var(--color-border)] px-3 py-1.5 text-[12px] text-[var(--color-text-tertiary)]">
      {'reason' in props
        ? t('workspace.files.refreshFailed', { reason: props.reason })
        : t('workspace.document.updating')}
    </p>
  )
}
