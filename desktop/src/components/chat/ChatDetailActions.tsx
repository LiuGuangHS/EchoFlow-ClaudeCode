import type { ReactNode } from 'react'
import { CircleCheck, Copy } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { useTranslation } from '@/i18n'

export function DetailCopyButton({ text, label }: { text: string; label?: string }) {
  const t = useTranslation()
  const copy = label ?? t('common.copy')
  const copied = t('common.copied')
  return (
    <CopyButton
      text={text}
      label={copy}
      copiedLabel={copied}
      displayLabel={<><Copy size={12} strokeWidth={1.75} aria-hidden="true" />{copy}</>}
      displayCopiedLabel={<><CircleCheck size={12} strokeWidth={1.75} aria-hidden="true" />{copied}</>}
      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-sm)] px-1.5 text-xs font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
    />
  )
}

type DetailToggleProps = {
  expanded: boolean
  onToggle: () => void
  /** Only transcript disclosures participate in MessageList scroll anchoring. */
  transcriptDisclosure?: boolean
  children: ReactNode
}

export function DetailToggle({ expanded, onToggle, transcriptDisclosure, children }: DetailToggleProps) {
  return (
    <div className="border-t border-[var(--color-border)] p-1">
      <Button
        variant="ghost"
        size="sm"
        block
        data-chat-disclosure={transcriptDisclosure || undefined}
        aria-expanded={expanded}
        onClick={onToggle}
      >
        {children}
      </Button>
    </div>
  )
}
