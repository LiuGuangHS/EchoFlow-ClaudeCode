import { isInlineImagePath } from '@/lib/attachmentImages'
import type { AttachmentRef } from '@/types/chat'
import type { ComposerAttachment } from '@/lib/composerAttachments'
import type { AttachmentPreview } from './AttachmentGallery'

export type QuestionImages = Record<number, ComposerAttachment[]>

export const IMAGE_ANSWER = '(Image attached)'

export function buildQuestionAnswers(
  questions: { question: string; multiSelect?: boolean }[],
  choices: Record<number, string[]>,
  texts: Record<number, string>,
  images: QuestionImages,
) {
  return questions.map(({ question, multiSelect }, index) => {
    const options = choices[index] ?? []
    const picked = multiSelect ? options.join(', ') : options[0]
    const typed = texts[index]?.trim() ?? ''
    const attachments: AttachmentRef[] = (images[index] ?? []).map(({ name, data, path, mimeType }) => ({
      type: 'image', name, data, path, mimeType,
    }))
    const imageNote = attachments.length
      ? 'Attached images: ' + attachments.map(item => item.name?.replace(/[\r\n]/g, ' ')).join(', ')
      : ''
    const answer = picked || typed || (attachments.length ? IMAGE_ANSWER : '')
    const detail = picked ? typed : ''
    const notes = [detail, imageNote].filter(Boolean).join('\n')
    const description = [
      '- "' + question + '"',
      answer ? '  Answer: ' + answer : '  (No answer provided)',
      detail && '  Notes: ' + detail,
      imageNote && '  ' + imageNote,
    ].filter(Boolean).join('\n')
    return { question, answer, notes, attachments, description }
  })
}

export function displayAnswer(value: unknown, notes: unknown, imageLabel: string) {
  if (typeof value !== 'string' || !value.trim()) return ''
  const label = value === IMAGE_ANSWER ? imageLabel : value
  const detail = typeof notes === 'string' ? notes.replace(/(?:^|\n)Attached images: [^\n]*$/, '').trim() : ''
  return detail ? label + ' (' + detail + ')' : label
}

export function savedQuestionImages(value: unknown): AttachmentPreview[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(item => {
    if (!item || item.type !== 'image' || typeof item.name !== 'string') return []
    const data = typeof item.data === 'string' && /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(item.data) ? item.data : undefined
    const path = typeof item.path === 'string' && isInlineImagePath(item.path) ? item.path : undefined
    return data || path ? [{ type: 'image' as const, name: item.name, path, data }] : []
  })
}
