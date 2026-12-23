import { useState } from 'react'
import { Shrink, ZoomIn } from 'lucide-react'
import { Button } from './ui/Button'
import { Modal } from './ui/Modal'
import './image-viewer.css'

export default function ImageViewer({ image, locale, onClose }) {
  const [actualSize, setActualSize] = useState(false)
  const en = locale === 'en'
  const previewLabel = en ? 'Image preview' : '图片预览'
  const actualSizeLabel = en ? 'Actual size' : '原始尺寸'
  const fitLabel = en ? 'Fit to screen' : '适应屏幕'
  const SizeIcon = actualSize ? Shrink : ZoomIn

  return (
    <Modal
      title={image.alt || previewLabel}
      closeLabel={en ? 'Close image' : '关闭图片'}
      onClose={onClose}
      finalFocus={() => image.opener}
      className="doc-image-dialog"
      actions={
        <Button
          type="button"
          aria-pressed={actualSize}
          variant="soft"
          size="small"
          onClick={() => setActualSize(current => !current)}
        >
          <SizeIcon size={18} aria-hidden="true" />
          {actualSize ? fitLabel : actualSizeLabel}
        </Button>
      }
    >
      <div
        className="doc-image-viewer__image"
        data-actual={actualSize}
        role="region"
        aria-label={actualSize ? actualSizeLabel : previewLabel}
        tabIndex={actualSize ? 0 : undefined}
      >
        <img src={image.src} alt={image.alt || ''} />
      </div>
      <p className="doc-image-viewer__hint">
        {en ? 'Press Esc to close' : '按 Esc 关闭预览'}
      </p>
    </Modal>
  )
}
