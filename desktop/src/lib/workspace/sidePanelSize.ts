export const WORKSPACE_SIDE_DEFAULT_WIDTH = 860
export const WORKSPACE_SIDE_MIN_WIDTH = 420
// Reject nonsensical saved sizes. Actual layout limits come from the row.
export const WORKSPACE_SIDE_MAX_WIDTH = 16384

export function clampWorkspaceSideWidth(width: number) {
  if (!Number.isFinite(width)) return WORKSPACE_SIDE_DEFAULT_WIDTH
  return Math.max(WORKSPACE_SIDE_MIN_WIDTH, Math.min(WORKSPACE_SIDE_MAX_WIDTH, Math.round(width)))
}

export function workspaceSideBounds(rowWidth: number) {
  if (!Number.isFinite(rowWidth) || rowWidth <= 0) return null
  // The compact chat needs 400 layout pixels and the separator needs one.
  const max = Math.max(0, Math.floor(Math.min(rowWidth * 0.7, rowWidth - 401)))
  return { min: Math.min(max, WORKSPACE_SIDE_MIN_WIDTH, Math.floor(rowWidth * 0.54)), max }
}

export function constrainWorkspaceSideWidth(width: number, bounds: ReturnType<typeof workspaceSideBounds>) {
  const requested = Number.isFinite(width) ? Math.round(width) : WORKSPACE_SIDE_DEFAULT_WIDTH
  return bounds ? Math.min(bounds.max, Math.max(bounds.min, requested)) : clampWorkspaceSideWidth(requested)
}

export function measureWorkspaceSidePanel(panel: HTMLElement | null, fallback: number) {
  const bounds = workspaceSideBounds(panel?.parentElement?.offsetWidth ?? 0)
  const rendered = panel?.getBoundingClientRect().width ?? 0
  const width = panel?.offsetWidth || rendered || fallback
  const scale = rendered > 0 && width > 0 ? rendered / width : 1
  return { bounds, width, scale }
}
