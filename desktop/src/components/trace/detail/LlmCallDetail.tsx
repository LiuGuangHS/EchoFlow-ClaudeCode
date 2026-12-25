import type { TraceSpan } from '@/lib/traceViewModel'
import { RawRequestDetail } from './RawRequestDetail'

export function LlmCallDetail({
  sessionId,
  span,
  revisionKey,
}: {
  sessionId: string
  span: TraceSpan
  revisionKey?: string
}) {
  return (
    <RawRequestDetail
      sessionId={sessionId}
      call={span.call ?? null}
      pending={span.status === 'pending'}
      revisionKey={revisionKey}
    />
  )
}
