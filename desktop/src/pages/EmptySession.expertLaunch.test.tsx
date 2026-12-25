import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom'


const mocks = vi.hoisted(() => ({
  createSession: vi.fn(),
  appendPrompt: vi.fn(async () => ({ ok: true })),
  optimizeDraft: vi.fn(),
  listSessions: vi.fn(),
  getRepositoryContext: vi.fn(),
  getMessages: vi.fn(),
  getSlashCommands: vi.fn(),
  listSkills: vi.fn(),
  listAgents: vi.fn(),
  listReferences: vi.fn(),
  search: vi.fn(),
  browse: vi.fn(),
  getTasksForList: vi.fn(),
  resetTaskList: vi.fn(),
  getProviderAuthStatus: vi.fn(),
  wsClearHandlers: vi.fn(),
  wsConnect: vi.fn(),
  wsOnMessage: vi.fn(),
  wsSend: vi.fn(),
  wsDisconnect: vi.fn(),
  dialogOpen: vi.fn(),
  webviewDragHandlers: [] as Array<(event: { payload: unknown }) => void>,
  webviewUnlisten: vi.fn(),
  isMobile: false,
  isTauriRuntime: false,
  voiceSupported: vi.fn(() => false),
  voiceStartRecording: vi.fn(),
  voiceTranscribe: vi.fn(),
  voiceCatalog: vi.fn(async () => ({
    supported: false,
    providers: [],
    preferences: { enabled: false, providerId: 'sensevoice-local', language: 'auto', downloadSource: 'auto', correctionEnabled: false, correctionProviderId: null, correctionModelId: null },
    limits: { maxAudioSeconds: 60, maxAudioBytes: 1_000_000 },
    correction: { defaultTarget: null, target: null },
  })),
}))

vi.mock('../api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/client')>(),
  rawRecordDiagnosticEvent: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../api/sessions', () => ({
  sessionsApi: {
    create: mocks.createSession,
    appendPrompt: mocks.appendPrompt,
    optimizeDraft: mocks.optimizeDraft,
    list: mocks.listSessions,
    getRepositoryContext: mocks.getRepositoryContext,
    getMessages: mocks.getMessages,
    getSlashCommands: mocks.getSlashCommands,
  },
}))

vi.mock('@/api/voice', () => ({
  voiceApi: {
    catalog: mocks.voiceCatalog,
    transcribe: mocks.voiceTranscribe,
    providerStatus: vi.fn(),
    updatePreferences: vi.fn(),
    prepare: vi.fn(),
    cancelPrepare: vi.fn(),
    removeAssets: vi.fn(),
  },
}))

vi.mock('@/features/voiceInput/recorder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/voiceInput/recorder')>()),
  isVoiceCaptureSupported: mocks.voiceSupported,
  startRecording: mocks.voiceStartRecording,
}))

vi.mock('../api/skills', () => ({
  skillsApi: {
    list: mocks.listSkills,
  },
}))

vi.mock('../api/composerReferences', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/composerReferences')>(),
  composerReferencesApi: { list: mocks.listReferences },
}))

vi.mock('../api/agents', () => ({
  agentsApi: {
    list: mocks.listAgents,
  },
}))

vi.mock('../api/providers', () => ({
  providersApi: {
    authStatus: mocks.getProviderAuthStatus,
  },
}))

vi.mock('../api/filesystem', () => ({
  filesystemApi: {
    search: mocks.search,
    browse: mocks.browse,
  },
}))

vi.mock('../api/cliTasks', () => ({
  cliTasksApi: {
    getTasksForList: mocks.getTasksForList,
    resetTaskList: mocks.resetTaskList,
  },
}))

vi.mock('../api/websocket', () => ({
  wsManager: {
    clearHandlers: mocks.wsClearHandlers,
    connect: mocks.wsConnect,
    onConnectionState: vi.fn((_sessionId: string, handler: (state: string) => void) => {
      handler('connecting')
      return () => {}
    }),
    onMessage: mocks.wsOnMessage,
    send: mocks.wsSend,
    disconnect: mocks.wsDisconnect,
  },
}))

vi.mock('../hooks/useMobileViewport', () => ({
  useMobileViewport: () => mocks.isMobile,
}))

vi.mock('../lib/desktopRuntime', () => ({
  isTauriRuntime: () => mocks.isTauriRuntime,
  isDesktopRuntime: () => mocks.isTauriRuntime,
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: mocks.dialogOpen,
}))

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn(async (handler: (event: { payload: unknown }) => void) => {
      mocks.webviewDragHandlers.push(handler)
      return mocks.webviewUnlisten
    }),
  }),
}))

vi.mock('@/components/composite/DirectoryPicker', () => ({
  RecentProjectsPanel: ({ value, onSelect }: { value: string; onSelect: (path: string) => void }) => (
    <button type="button" aria-label="Pick project" data-value={value} onClick={() => onSelect('/workspace/project')}>
      Pick project
    </button>
  ),
}))

// The launch controls' project editor is out of scope here; its folder field
// would pull the mocked picker module back in.
vi.mock('@/components/layout/ProjectEditorModal', () => ({
  ProjectEditorModal: () => null,
}))

vi.mock('../components/controls/PermissionModeSelector', () => ({
  PermissionModeSelector: ({ compact, value, onChange, menuAlign }: { compact?: boolean; value?: string; onChange?: (mode: string) => void; menuAlign?: string }) => (
    <button
      type="button"
      data-testid="permission-mode-selector"
      data-compact={compact ? 'true' : 'false'}
      data-menu-align={menuAlign}
      aria-label={`Permission mode: ${value ?? 'default'}`}
      onClick={() => onChange?.('auto')}
    >
      {value ?? 'default'}
    </button>
  ),
}))

vi.mock('../components/controls/ModelSelector', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    ModelSelector: React.forwardRef<{ open: () => void }, { compact?: boolean; fluid?: boolean }>(({ compact, fluid }, ref) => {
      const [open, setOpen] = React.useState(false)
      React.useImperativeHandle(ref, () => ({ open: () => setOpen(true) }), [])
      return (
        <>
          <button type="button" data-testid="model-selector" data-compact={compact ? 'true' : 'false'} data-fluid={fluid ? 'true' : 'false'}>
            Model
          </button>
          {open && <div data-testid="model-selector-dropdown">Model selector opened</div>}
        </>
      )
    }),
  }
})

import { EmptySession } from './EmptySession'
import { useChatStore } from '../stores/chatStore'
import { useProviderStore } from '../stores/providerStore'
import { useSessionRuntimeStore } from '../stores/sessionRuntimeStore'
import { useSessionStore } from '../stores/sessionStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useTabStore } from '../stores/tabStore'
import { useUIStore } from '../stores/uiStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { usePluginStore } from '../stores/pluginStore'
import { useWorkflowStore } from '../stores/workflowStore'
import type { RepositoryContextResult } from '../api/sessions'
import { getComposerText, setComposerText } from '../components/chat/composerTestUtils'
import { useVoiceInputStore } from '../stores/voiceInputStore'

function okRepositoryContext(overrides: Partial<RepositoryContextResult> = {}): RepositoryContextResult {
  return {
    state: 'ok',
    workDir: '/workspace/project',
    repoRoot: '/workspace/project',
    repoName: 'project',
    currentBranch: 'main',
    defaultBranch: 'main',
    dirty: false,
    branches: [{
      name: 'main',
      current: true,
      local: true,
      remote: false,
      checkedOut: true,
      worktreePath: '/workspace/project',
    }],
    worktrees: [{
      path: '/workspace/project',
      branch: 'main',
      current: true,
    }],
    ...overrides,
  }
}

describe('EmptySession expert launch', () => {
  const initialSessionState = useSessionStore.getInitialState()
  const initialChatState = useChatStore.getInitialState()
  const initialTabState = useTabStore.getInitialState()
  const initialWorkspaceState = useWorkspaceStore.getInitialState()
  const initialRuntimeState = useSessionRuntimeStore.getInitialState()
  const initialUiState = useUIStore.getInitialState()
  const initialPluginState = usePluginStore.getInitialState()
  const initialProviderState = useProviderStore.getInitialState()
  const initialWorkflowState = useWorkflowStore.getInitialState()

  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => ({ x: 0, y: 0, top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0, toJSON: () => ({}) }) },
    })
    useVoiceInputStore.setState({ catalog: null, loading: false, error: null })
    useSettingsStore.setState({ locale: 'en', activeProviderName: null, permissionMode: 'default', leanModeEnabled: false })
    useSessionStore.setState(initialSessionState, true)
    useChatStore.setState(initialChatState, true)
    useTabStore.setState(initialTabState, true)
    useWorkspaceStore.setState(initialWorkspaceState, true)
    useSessionRuntimeStore.setState(initialRuntimeState, true)
    useUIStore.setState(initialUiState, true)
    usePluginStore.setState(initialPluginState, true)
    useProviderStore.setState(initialProviderState, true)
    useWorkflowStore.setState(initialWorkflowState, true)

    mocks.createSession.mockResolvedValue({ sessionId: 'expert-session' })
    mocks.getRepositoryContext.mockResolvedValue(okRepositoryContext())
    mocks.listSessions.mockResolvedValue({ sessions: [], total: 0 })
    mocks.getMessages.mockResolvedValue({ messages: [] })
    mocks.getSlashCommands.mockResolvedValue({ commands: [] })
    mocks.listSkills.mockResolvedValue({ skills: [] })
    mocks.listAgents.mockResolvedValue({ activeAgents: [], allAgents: [] })
    mocks.listReferences.mockResolvedValue({ plugins: [], skills: [] })
    mocks.search.mockResolvedValue({ currentPath: '/workspace/project', parentPath: null, query: '', entries: [] })
    mocks.browse.mockResolvedValue({ currentPath: '/workspace/project', parentPath: null, entries: [] })
    mocks.getTasksForList.mockResolvedValue({ tasks: [] })
    mocks.resetTaskList.mockResolvedValue(undefined)
    mocks.getProviderAuthStatus.mockResolvedValue({ hasAuth: true, source: 'agentmates-provider' })
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('prefills input from pendingExpertLaunch without auto-sending and submits /agent with displayContent', async () => {
    render(<EmptySession initialWorkDir="/workspace/project" />)
    act(() => {
      useUIStore.getState().requestExpertLaunch({ agentType: 'legal-team', prompt: 'Review this contract', displayName: 'Legal' })
    })

    await waitFor(() => expect(getComposerText()).toContain('Review this contract'))
    expect(useUIStore.getState().pendingExpertLaunch).toBeNull()
    expect(mocks.createSession).not.toHaveBeenCalled()
    expect(mocks.wsSend).not.toHaveBeenCalled()

    const runButton = screen.getByRole('button', { name: /Run/i })
    await waitFor(() => expect(runButton).not.toBeDisabled())
    fireEvent.click(runButton)

    await waitFor(() => {
      expect(mocks.wsSend).toHaveBeenCalledWith('expert-session', expect.objectContaining({
        type: 'user_message',
        content: '/agent legal-team Review this contract',
      }))
    })
    expect(mocks.createSession).toHaveBeenCalled()
    expect(mocks.createSession.mock.calls[0]?.[0]).not.toHaveProperty('agentProfile', 'lean')
    expect(mocks.appendPrompt).toHaveBeenCalledWith({ sessionId: 'expert-session', display: 'Review this contract' })
    const messages = useChatStore.getState().sessions['expert-session']?.messages ?? []
    expect(messages.find(m => m.type === 'user_text')).toMatchObject({ content: 'Review this contract' })
  })

  it('clears agent binding when input is manually cleared so next send is plain', async () => {
    render(<EmptySession initialWorkDir="/workspace/project" />)
    act(() => {
      useUIStore.getState().requestExpertLaunch({ agentType: 'solo-bot', prompt: 'Initial prompt', displayName: 'Solo' })
    })
    await waitFor(() => expect(getComposerText()).toContain('Initial prompt'))
    act(() => {
      setComposerText('', 0)
    })
    setComposerText('fresh question', 'fresh question'.length)
    const runButton = screen.getByRole('button', { name: /Run/i })
    await waitFor(() => expect(runButton).not.toBeDisabled())
    fireEvent.click(runButton)
    await waitFor(() => {
      expect(mocks.wsSend).toHaveBeenCalledWith('expert-session', expect.objectContaining({ content: 'fresh question' }))
    })
  })
})
