import { t } from '../i18n'
import { useUIStore } from '../stores/uiStore'
import type { AttachmentRef, ClientMessage } from '../types/chat'
import { isPublicAccessRuntime } from './publicAccessRuntime'

type UserFrame = Extract<ClientMessage, { type: 'user_message' }>

export function userMessageFrame(content: string, attachments?: AttachmentRef[], sessionReferences?: UserFrame['sessionReferences'], ultracode?: boolean): UserFrame {
  return { type: 'user_message', content, attachments, ...(ultracode ? { ultracode: true } : {}), ...(sessionReferences?.length ? { sessionReferences } : {}) }
}

// Count the actual UTF-8 frame, including JSON escapes, references and base64.
export function checkUserMessageBudget(frame: UserFrame): boolean {
  const limit = isPublicAccessRuntime() ? 1 : 16
  const bytes = limit * 1024 * 1024
  if (frame.content.length <= bytes && new TextEncoder().encode(JSON.stringify(frame)).byteLength <= bytes) return true
  useUIStore.getState().addToast({ type: 'error', message: t('chat.messageTooLarge', { limit }) })
  return false
}
