import { LoadingState } from '@/components/ui/LoadingState'
import { WorkspaceMenuItem } from '@/components/workbench/WorkspaceMenuItem'
import { useTranslation, type TranslationKey } from '@/i18n'
import { useOpenTargetStore } from '@/stores/openTargetStore'
import { buildOpenWithMenuItems } from '@/lib/openWithMenuItems'
import { getServerBaseUrl } from '@/lib/desktopRuntime'
import { openWithContextForWorkspaceFile } from '@/lib/openWithContextForHref'
import { reportOpenFailure } from '@/lib/systemFileOpen'
import { TargetIcon } from '@/components/composite/TargetIcon'
import type { OpenTarget } from '@/api/openTargets'
import { fileApplicationTargets, useWorkspaceFileOpenTargets } from '@/components/workspace/workspaceFileOpenTargets'

export function WorkspaceFileOpenWith({ absolutePath, sessionId, workspacePath, onAfterSelect, targets: suppliedTargets, loading, error, onRefresh, isDirectory = false, onPreview }: {
  absolutePath: string
  isDirectory?: boolean
  onPreview?: () => void
  sessionId?: string
  workspacePath?: string
  onAfterSelect?: () => void
  targets?: OpenTarget[]
  loading?: boolean
  error?: string | null
  onRefresh?: () => void
}) {
  const t = useTranslation()
  const discovery = useWorkspaceFileOpenTargets(suppliedTargets === undefined ? absolutePath : null)
  const targets = suppliedTargets ?? discovery.targets
  const applications = fileApplicationTargets(absolutePath, targets)
  const context = !isDirectory && sessionId && workspacePath
    ? openWithContextForWorkspaceFile(workspacePath, absolutePath, { sessionId, serverBaseUrl: getServerBaseUrl() })
    : { kind: 'file' as const, absolutePath, previewable: false }
  const actions = buildOpenWithMenuItems(context, targets, {
    sessionId: sessionId ?? '', t: (key, vars) => t(key as TranslationKey, vars),
  }).filter((item) => item.icon === 'copy' || item.id === 'in-app' || item.id === 'preview')
  // Previewing again inside an already-open file has no effect. HTML browser
  // and clipboard actions remain available because they have distinct results.
  const usefulActions = actions.filter((item) =>
    (!isDirectory || item.id === 'copy-path') && (item.id !== 'preview' || suppliedTargets === undefined),
  )
  const folders = targets.filter((target) => target.kind === 'file_manager')
  const selectTarget = (target: OpenTarget) => {
    void useOpenTargetStore.getState().openTarget(target.id, absolutePath).catch(() => reportOpenFailure(absolutePath))
    onAfterSelect?.()
  }
  const failure = error ?? discovery.error
  return (
    <>
      {(loading ?? discovery.loading) && applications.length === 0 ? <LoadingState variant="inline" size="sm" className="p-2" label={t('common.loading')} /> : null}
      {failure ? <p role="alert" className="break-words px-2 py-2 text-xs text-[var(--color-error)]">{failure}</p> : null}
      {applications.map((target) => (
        <WorkspaceMenuItem
          key={target.id}
          onSelect={() => selectTarget(target)}
          label={
            <>
              <span aria-hidden="true" className="flex h-4 w-4 shrink-0 items-center justify-center">
                <TargetIcon target={target} size={16} />
              </span>
              <span className="truncate">{target.kind === 'system_default' ? t('openWith.systemDefault') : target.label}</span>
            </>
          }
        />
      ))}
      {applications.length > 0 && (folders.length > 0 || usefulActions.length > 0 || onRefresh) ? <div className="-mx-1 my-1 border-t border-[var(--color-border)]" role="separator" /> : null}
      {folders.map((target) => (
        <WorkspaceMenuItem
          key={target.id}
          label={t('workspace.files.openContainingFolder')}
          onSelect={() => selectTarget(target)}
        />
      ))}
      {usefulActions.map((item) => (
        <WorkspaceMenuItem
          key={item.id}
          label={<span className="truncate">{item.label}</span>}
          onSelect={() => {
            if (item.id === 'preview' && onPreview) onPreview()
            else item.onSelect()
            onAfterSelect?.()
          }}
        />
      ))}
      {onRefresh ? (
        <WorkspaceMenuItem
          label={t('workspace.refresh')}
          onSelect={() => { onRefresh(); onAfterSelect?.() }}
        />
      ) : null}
    </>
  )
}
