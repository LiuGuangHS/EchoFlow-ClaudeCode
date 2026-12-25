import type { ComponentProps } from 'react'
import { CodeViewer } from '@/components/chat/CodeViewer'
import { useContinuousDetail } from './Section'

type Props = Pick<ComponentProps<typeof CodeViewer>, 'code' | 'language' | 'maxLines' | 'showLineNumbers'>

export function TraceCode(props: Props) {
  const continuous = useContinuousDetail()
  return <CodeViewer {...props} wrapLongLines={continuous} unboundedHeight={continuous} />
}
