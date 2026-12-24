import { Undo2, WandSparkles, X } from 'lucide-react'
import { IconButton } from '@/components/ui/IconButton'
import { useTranslation } from '@/i18n'
import type { useComposerDraftActions } from './useComposerDraftActions'

type Props = {
  actions: ReturnType<typeof useComposerDraftActions>
  mobile: boolean
}

export function DraftActionButton({ actions, mobile }: Props) {
  const t = useTranslation()
  const { busy, canUndo, cancel, restore, optimize } = actions
  const Icon = busy ? X : canUndo ? Undo2 : WandSparkles
  return <IconButton
    size={mobile ? '2xl' : 'md'}
    label={t(busy ? 'common.cancel' : canUndo ? 'common.undo' : 'chat.promptOptimize.action')}
    icon={<Icon size={mobile ? 18 : 16} strokeWidth={1.75} aria-hidden="true" />}
    onClick={busy ? cancel : canUndo ? restore : optimize}
    aria-busy={busy}
  />
}
