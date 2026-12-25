import { Spinner } from '@/components/ui/Spinner'

export function SessionRunningMark({ label }: { label: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--color-info)]"
    >
      <Spinner size={12} />
    </span>
  )
}
