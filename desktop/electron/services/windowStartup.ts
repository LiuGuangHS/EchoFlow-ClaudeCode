export type MainWindowStartupOptions = {
  load: () => Promise<void>
  stayHidden?: () => boolean
  beforeReveal: () => void
  reveal: () => void
  onLoadFailure: (error: unknown) => void
}

export type MainWindowStartupResult =
  | { loaded: true }
  | { loaded: false, error: unknown }

export async function loadAndRevealMainWindow({
  load,
  stayHidden,
  beforeReveal,
  reveal,
  onLoadFailure,
}: MainWindowStartupOptions): Promise<MainWindowStartupResult> {
  let loaded = true
  let loadError: unknown
  try {
    await load()
  } catch (error) {
    loaded = false
    loadError = error
  }

  if (loaded && stayHidden?.()) return { loaded: true }
  beforeReveal()
  reveal()

  if (!loaded) {
    onLoadFailure(loadError)
    return { loaded: false, error: loadError }
  }
  return { loaded: true }
}
