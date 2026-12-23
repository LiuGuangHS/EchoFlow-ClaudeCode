import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ArrowUpRight, Check, Copy, FileSearch, MousePointer2, PanelsTopLeft, X } from 'lucide-react'
import { toSiteHref } from '@/content/docs'
import { downloadPagePath } from '@/lib/releaseDownload'
import { ChoiceTabs } from './LandingControls'
import { landingContent } from './landingContent'
import type { LandingLocale, TaskSuggestion } from './landingContent'

const icons = { code: PanelsTopLeft, apps: MousePointer2, review: FileSearch }
const taskSteps = {
  zh: {
    code: ['先读项目，理解已有风格与约束', '逐步实现，保留清晰的改动记录', '运行检查，再一起审阅结果'],
    apps: ['确认目标应用、操作范围与权限', '通过 Computer Use 完成桌面操作', '查看截图与执行结果'],
    review: ['读取当前改动，整理涉及的文件', '检查逻辑与潜在影响，标注具体位置', '给出建议，由你决定下一步']
  },
  en: {
    code: ['Read the project and understand its constraints', 'Build in steps with a visible record of changes', 'Run checks and review the result together'],
    apps: ['Confirm the app, scope, and permissions', 'Work across desktop apps with Computer Use', 'Review screenshots and the outcome'],
    review: ['Read the changes and map the affected files', 'Check behavior and flag specific lines', 'Review suggestions and choose what comes next']
  }
}

type TaskPreviewProps = {
  task: TaskSuggestion
  locale: LandingLocale
  onClose: () => void
}

function TaskPreview({ task, locale, onClose }: TaskPreviewProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const en = locale === 'en'

  useEffect(() => {
    const dialog = ref.current!
    const opener = document.activeElement
    const overflow = document.body.style.overflow
    dialog.showModal()
    document.body.style.overflow = 'hidden'
    return () => {
      dialog.close()
      document.body.style.overflow = overflow
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  async function copy() {
    try {
      await navigator.clipboard.writeText(task.prompt)
      setCopied(true)
      setError('')
    } catch {
      setCopied(false)
      setError(en ? 'Select the task text above to copy it.' : '请选择上方任务文字手动复制。')
    }
  }

  return (
    <dialog
      ref={ref}
      className="wander-dialog"
      aria-labelledby="task-preview-title"
      onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="wander-dialog__head">
        <h2 id="task-preview-title">{task.label}</h2>
        <button className="wander-icon" onClick={onClose} aria-label={en ? 'Close preview' : '关闭预览'}>
          <X size={20} />
        </button>
      </div>
      <p>{en ? 'Example steps. Run this task in the desktop app with your own model.' : '这里预览任务步骤。连接模型后，可在桌面端运行任务。'}</p>
      <blockquote>{task.prompt}</blockquote>
      <ol>{taskSteps[locale][task.category].map(step => <li key={step}>{step}</li>)}</ol>
      <div className="wander-dialog__actions">
        <button className="wander-secondary" onClick={copy}>
          {copied ? <Check size={17} /> : <Copy size={17} />}
          {copied ? (en ? 'Copied' : '已复制任务') : (en ? 'Copy task' : '复制任务')}
        </button>
        <a className="wander-primary" href={toSiteHref(downloadPagePath(locale))}>
          {landingContent[locale].downloads.desktop}<ArrowUpRight size={17} />
        </a>
      </div>
      <p role="status">{error || (copied ? (en ? 'Task copied to clipboard.' : '任务已复制到剪贴板。') : '')}</p>
    </dialog>
  )
}

export default function TaskDemo({ locale }: { locale: LandingLocale }) {
  const [active, setActive] = useState(0)
  const [preview, setPreview] = useState(false)
  const tasks = landingContent[locale].taskSuggestions
  const task = tasks[active]
  const en = locale === 'en'

  return (
    <div className="wander-demo">
      <ChoiceTabs
        id="task"
        label={en ? 'Example tasks' : '任务示例'}
        options={tasks.map(item => ({ label: item.label, icon: icons[item.category] }))}
        selected={active}
        onSelect={setActive}
      />
      <div className="wander-demo__prompt" role="tabpanel" id="task-panel" tabIndex={0} aria-labelledby={`task-${active}`}>
        {task.prompt}
      </div>
      <button className="wander-demo__preview" onClick={() => setPreview(true)} aria-haspopup="dialog">
        {en ? 'Preview steps' : '预览步骤'}<ArrowRight size={18} />
      </button>
      {preview && <TaskPreview locale={locale} task={task} onClose={() => setPreview(false)} />}
    </div>
  )
}
