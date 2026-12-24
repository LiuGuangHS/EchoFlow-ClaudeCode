import { useEffect, useId, useImperativeHandle, useRef, useState, type MutableRefObject } from 'react'
import { ImagePlus } from 'lucide-react'
import { IconButton } from '@/components/ui/IconButton'
import { VoiceInputButton } from '@/features/voiceInput/VoiceInputButton'
import { VoiceRecordingBar } from '@/features/voiceInput/VoiceRecordingBar'
import { useComposerDictation } from '@/features/voiceInput/useComposerDictation'
import { useTranslation } from '@/i18n'
import { isInlineImagePath } from '@/lib/attachmentImages'
import { filesToComposerAttachments, getDataTransferFiles, type ComposerAttachment } from '@/lib/composerAttachments'
import { isDesktopRuntime } from '@/lib/desktopRuntime'
import { isTouchH5Document } from '@/lib/touchH5'
import { useUIStore } from '@/stores/uiStore'
import { useComposerFileDrop } from './useComposerFileDrop'
import { AttachmentGallery } from './AttachmentGallery'
import type { MentionComposerHandle } from './MentionComposer'

type Props = {
  contextKey: string
  active: boolean
  disabled: boolean
  text: string
  selected: boolean
  images: ComposerAttachment[]
  allowImages: boolean
  composing: MutableRefObject<boolean>
  onChange: (value: string) => void
  onAppend: (images: ComposerAttachment[]) => void
  onRemove: (id: string) => void
  onReading: (change: number) => void
  onSubmit: () => void
  onActivity: () => void
}

function QuestionDictation({ text, contextKey, onChange, onSubmit, onActivity, field }: Pick<Props,
  'text' | 'contextKey' | 'onChange' | 'onSubmit' | 'onActivity'> & { field: React.RefObject<HTMLTextAreaElement | null> }) {
  const editor = useRef<MentionComposerHandle>(null)
  useImperativeHandle(editor, () => ({
    focus: () => field.current?.focus(),
    hasFocus: () => field.current === document.activeElement,
    getSelectionOffsets: () => ({ start: field.current?.selectionStart ?? text.length, end: field.current?.selectionEnd ?? text.length }),
    setSelectionOffsets: (start, end = start) => field.current?.setSelectionRange(start, end),
    isSelectionAtBoundary: direction => direction === 'up' ? field.current?.selectionStart === 0 : field.current?.selectionEnd === text.length,
    getModelContent: () => text,
    replaceContent: (value, _mentions, caret) => {
      onChange(value)
      const offset = caret === 'start' ? 0 : value.length
      field.current?.setSelectionRange(offset, offset)
    },
    insertTextAtOffsets: (start, end, insert) => {
      const node = field.current
      if (!node) return
      node.setRangeText(insert, start, end, 'end')
      onChange(node.value)
    },
  }))
  const dictation = useComposerDictation({ composerRef: editor, draft: text, contextKey, blocked: false, onSubmit })
  const { onCompositionStart, onCompositionEnd } = dictation.compositionHandlers
  useEffect(() => {
    const node = field.current
    node?.addEventListener('compositionstart', onCompositionStart)
    node?.addEventListener('compositionend', onCompositionEnd)
    return () => {
      node?.removeEventListener('compositionstart', onCompositionStart)
      node?.removeEventListener('compositionend', onCompositionEnd)
    }
  }, [field, onCompositionStart, onCompositionEnd])
  const live = dictation.phase !== 'idle'
  useEffect(() => {
    if (live) onActivity()
  }, [live, onActivity])
  return live ? <VoiceRecordingBar dictation={dictation} /> : <VoiceInputButton dictation={dictation} />
}

export function QuestionAnswerInput({
  text, disabled, active, selected, images, allowImages, composing, onChange, onAppend, onRemove,
  contextKey, onSubmit, onReading, onActivity,
}: Props) {
  const id = useId()
  const t = useTranslation()
  const panelRef = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const [visible, setVisible] = useState(!document.hidden)
  const mobile = isTouchH5Document()
  const canAttach = allowImages && !disabled
  useEffect(() => {
    const sync = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])

  const failed = () => useUIStore.getState().addToast({ type: 'error', message: t('chat.imageLoadFailed') })
  function append(files: ComposerAttachment[]) {
    const valid = files.filter(file => file.type === 'image' &&
      (file.path ? isInlineImagePath(file.path) : /^image\/(?:jpeg|png|gif|webp)$/i.test(file.mimeType ?? '')))
    if (valid.length) onAppend(valid)
  }
  const { dragHandlers } = useComposerFileDrop({ panelRef, disabled: !canAttach, onAttachments: append, onError: failed })

  function addFiles(files: File[]) {
    if (!canAttach) return
    const accepted = files.filter(file => /^image\/(?:jpeg|png|gif|webp)$/i.test(file.type))
    if (!accepted.length) return
    onActivity()
    onReading(1)
    void filesToComposerAttachments(accepted).then(append).catch(failed).finally(() => onReading(-1))
  }

  return <div ref={panelRef} className="mt-2.5"
    onDragOver={dragHandlers.onDragOver}
    onDragLeave={dragHandlers.onDragLeave}
    onDrop={event => {
      event.preventDefault()
      event.stopPropagation()
      dragHandlers.onDragLeave(event)
      addFiles(getDataTransferFiles(event.dataTransfer))
    }}
    onPaste={event => {
      const files = getDataTransferFiles(event.clipboardData)
      if (files.length && canAttach) {
        event.preventDefault()
        addFiles(files)
      }
    }}>
    <label htmlFor={id} className="mb-1 block px-1 text-xs text-[var(--color-text-tertiary)]">
      {t(selected ? 'settings.providers.notesPlaceholder' : 'question.customResponse')}
    </label>
    {images.length > 0 && <AttachmentGallery attachments={images} variant="composer" onRemove={disabled ? undefined : onRemove} />}
    <textarea id={id} ref={field} value={text} disabled={disabled} rows={3} wrap="soft"
      onChange={event => onChange(event.target.value)}
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={() => { composing.current = false }}
      placeholder={t('question.typePlaceholder')}
      className="max-h-48 min-h-[72px] w-full resize-y rounded-[var(--radius-md)] border border-transparent bg-[var(--color-surface-container)] px-3 py-2.5 text-[13px] leading-relaxed text-[var(--color-text-primary)] transition-colors placeholder:text-[var(--color-text-tertiary)] focus:border-[var(--color-outline)] focus:bg-[var(--color-surface-container-lowest)] focus:outline-none"
    />
    <div className="flex min-w-0 items-center justify-end gap-1">
      {allowImages && <>
        <input type="file" multiple hidden ref={input} accept="image/png,image/jpeg,image/gif,image/webp" disabled={disabled}
          onChange={event => {
            addFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }} />
        <IconButton icon={<ImagePlus aria-hidden="true" size={16} />} size={mobile ? '2xl' : 'md'}
          label={t('chat.addFiles')} disabled={disabled} onClick={() => input.current?.click()} />
      </>}
      {active && visible && !disabled && isDesktopRuntime() && <QuestionDictation
        key={contextKey} contextKey={contextKey} field={field} text={text} onChange={onChange}
        onActivity={onActivity} onSubmit={onSubmit} />}
    </div>
  </div>
}
