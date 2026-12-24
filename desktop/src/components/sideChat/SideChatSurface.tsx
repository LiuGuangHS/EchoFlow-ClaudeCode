import { AntigravityControls } from '@/components/controls/CliRuntimeSelector'
import { ChatInput } from '@/components/chat/ChatInput'
import { MessageList } from '@/components/chat/MessageList'
import { useSideChatStore } from '@/stores/sideChatStore'
import { EmptyState } from '@/components/ui/EmptyState'
import { useChatStore } from '@/stores/chatStore'
import { useTranslation } from '@/i18n'

export function SideChatSurface({ parentSessionId, sideChatId, visible = true }: {
  parentSessionId: string
  sideChatId: string
  visible?: boolean
}) {
  const t = useTranslation()
  const engine = useChatStore(state => state.sessions[sideChatId]?.antigravity)
  const configuration = useChatStore(state => state.sessions[sideChatId]?.runtimeSnapshot?.configuration)
  const connected = useChatStore(state => state.sessions[sideChatId]?.connectionState === 'connected')
  const setConfig = useChatStore(state => state.setAntigravityConfig)
  const entry = useSideChatStore(state => state.entries[sideChatId])
  const empty = useChatStore(state => !state.sessions[sideChatId]?.messages.length && !state.sessions[sideChatId]?.streamingText && (state.sessions[sideChatId]?.chatState ?? 'idle') === 'idle')
  if (!entry || entry.parentSessionId !== parentSessionId) return null
  return (
    <section className="flex h-full min-h-0 flex-col bg-[var(--color-surface)]" aria-label={t('sideChat.title')} data-side-chat-id={sideChatId}>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {empty && <div className="pointer-events-none absolute inset-0 flex items-center justify-center"><EmptyState variant="plain" title={t('sideChat.title')} description={t('sideChat.emptyDescription')} /></div>}
        <MessageList sessionId={sideChatId} compact />
      </div>
      {engine?.state === 'active' && (
        <div className="px-3 pb-2">
          <AntigravityControls antigravity={engine} configuration={configuration} disabled={!connected}
            onConfig={(key, value) => setConfig(sideChatId, key, value)} />
        </div>
      )}
      <ChatInput sessionId={sideChatId} compact visible={visible} />
    </section>
  )
}
