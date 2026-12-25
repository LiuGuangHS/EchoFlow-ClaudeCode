import '../../../preload.ts'
import { expect, test, spyOn, beforeAll, afterAll } from 'bun:test'
import { GuestPassesUpsell } from './GuestPassesUpsell.js'
import { ManagedSettingsSecurityDialog } from '../ManagedSettingsSecurityDialog/ManagedSettingsSecurityDialog.js'
import { TranscriptSharePrompt } from '../FeedbackSurvey/TranscriptSharePrompt.js'
import { AddWorkspaceDirectory } from '../permissions/rules/AddWorkspaceDirectory.js'
import { PermissionRuleList } from '../permissions/rules/PermissionRuleList.js'
import { OutputStylePicker } from '../OutputStylePicker.js'
import React from 'react'
import { TerminalSizeContext } from '../../ink/components/TerminalSizeContext.js'
import { renderToScreen, scanPositions } from '../../ink/render-to-screen.js'
import { AppStoreContext, getDefaultAppState } from '../../state/AppState.js'
import { createStore } from '../../state/store.js'
import { LogoV2 } from './LogoV2.js'
import { CondensedLogo } from './CondensedLogo.js'
import { createWhatsNewFeed, createGuestPassesFeed } from './feedConfigs.js'
import { BypassPermissionsModeDialog } from '../BypassPermissionsModeDialog.js'
import { ClaudeInChromeOnboarding } from '../ClaudeInChromeOnboarding.js'
import { TeleportRepoMismatchDialog } from '../TeleportRepoMismatchDialog.js'
import { DesktopUpsellStartup } from '../DesktopUpsell/DesktopUpsellStartup.js'
import { RemoveWorkspaceDirectory } from '../permissions/rules/RemoveWorkspaceDirectory.js'
import { ModelPicker } from '../ModelPicker.js'
import { TrustDialog } from '../TrustDialog/TrustDialog.js'
import { ConsoleOAuthFlow } from '../ConsoleOAuthFlow.js'
import { ComputerUseApproval } from '../permissions/ComputerUseApproval/ComputerUseApproval.js'
import { IdeOnboardingDialog } from '../IdeOnboardingDialog.js'
import { Stats } from '../Stats.js'
import * as config from '../../utils/config.js'
import { TerminalWriteProvider } from '../../ink/useTerminalNotification.js'
import * as notifications from '../../hooks/useNotifyAfterTimeout.js'
import { ElicitationDialog } from '../mcp/ElicitationDialog.js'
import { EnterPlanModeTool } from '../../tools/EnterPlanModeTool/EnterPlanModeTool.js'
import { ExitPlanModeV2Tool } from '../../tools/ExitPlanModeTool/ExitPlanModeV2Tool.js'
import * as enterPanel from '../permissions/EnterPlanModePermissionRequest/EnterPlanModePermissionRequest.js'
import * as exitPanel from '../permissions/ExitPlanModePermissionRequest/ExitPlanModePermissionRequest.js'
import * as fallbackPanel from '../permissions/FallbackPermissionRequest.js'
import { Text } from '../../ink.js'
import { PermissionRequest } from '../permissions/PermissionRequest.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const previousHome = process.env.HOME
const previousConfig = process.env.CLAUDE_CONFIG_DIR
let temporaryHome: string

beforeAll(() => {
  temporaryHome = mkdtempSync(join(tmpdir(), 'terminal-identity-'))
  process.env.HOME = temporaryHome
  process.env.CLAUDE_CONFIG_DIR = temporaryHome
})

afterAll(() => {
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
  if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfig
  rmSync(temporaryHome, { recursive: true, force: true })
})

const done = () => {}
function renderPanel(node: React.ReactElement, columns = 125) {
  const store = createStore(getDefaultAppState())
  const { screen } = renderToScreen(
    <TerminalSizeContext.Provider value={{ columns, rows: 48 }}>
      <TerminalWriteProvider value={done}>
        <AppStoreContext.Provider value={store}>{node}</AppStoreContext.Provider>
      </TerminalWriteProvider>
    </TerminalSizeContext.Provider>,
    columns,
  )
  expect(screen.height).toBeGreaterThan(0)
  return screen
}

function check(node: React.ReactElement, text: string, columns = 125) {
  const screen = renderPanel(node, columns)
  expect(scanPositions(screen, text).length).toBeGreaterThan(0)
}

test('welcome feed links to the current product changelog', () => {
  expect(createWhatsNewFeed([]).emptyMessage).toContain('AgentMates')
  expect(JSON.stringify(createGuestPassesFeed())).toContain('AgentMates')
})

test('standard logo', () => check(<LogoV2 />, 'AgentMates'))
test('compact logo', () => check(<LogoV2 />, 'AgentMates', 55))
test('condensed logo', () => check(<CondensedLogo />, 'AgentMates'))
test('bypass confirmation', () => check(<BypassPermissionsModeDialog onAccept={done} />, 'AgentMates'))
test('browser onboarding', () => check(<ClaudeInChromeOnboarding onDone={done} />, 'AgentMates'))
test('desktop offer', () => check(<DesktopUpsellStartup onDone={done} />, 'AgentMates'))
test('repository selection', () => check(<TeleportRepoMismatchDialog targetRepo="a/b" initialPaths={['/project']} onSelectPath={done} onCancel={done} />, 'AgentMates'))
test('remove workspace', () => check(<RemoveWorkspaceDirectory directoryPath="/project" permissionContext={getDefaultAppState().toolPermissionContext} onCancel={done} onRemove={done} setPermissionContext={done} />, 'AgentMates'))

test('pass shortcut', () => check(<GuestPassesUpsell />, '/passes'))
test('transcript consent', () => check(<TranscriptSharePrompt onSelect={done} inputValue="" setInputValue={done} />, 'AgentMates'))
test('policy prompt', () => check(<ManagedSettingsSecurityDialog settings={{}} onAccept={done} onReject={done} />, 'AgentMates'))
test('output style', () => check(<OutputStylePicker initialStyle="default" onComplete={done} onCancel={done} isStandaloneCommand />, 'AgentMates'))
test('workspace admission', () => check(<AddWorkspaceDirectory onAddDirectory={done} onCancel={done} permissionContext={getDefaultAppState().toolPermissionContext} />, 'AgentMates'))
test('permission explanations', () => check(<PermissionRuleList onExit={done} initialTab="allow" />, 'AgentMates'))

test('model selection', () => check(<ModelPicker initial={null} onSelect={done} />, 'AgentMates'))
test('workspace trust', () => check(<TrustDialog onDone={done} />, 'AgentMates'))
test('console sign-in', () => check(<ConsoleOAuthFlow onDone={done} />, 'AgentMates'))
test('screen recording restart', () => check(<ComputerUseApproval request={{ tccState: { accessibility: true, screenRecording: false } }} onDone={done} />, 'AgentMates'))
test('stats loading', () => check(<Stats onClose={done} />, 'AgentMates'))
test('IDE onboarding', () => {
  const save = spyOn(config, 'saveGlobalConfig').mockImplementation(() => {})
  try {
    check(<IdeOnboardingDialog onDone={done} installationStatus={{ ideType: 'vscode' }} />, 'AgentMates')
  } finally {
    save.mockRestore()
  }
})

test.each(['url', 'form'] as const)('identifies the app requesting %s input', mode => {
  const notify = spyOn(notifications, 'useNotifyAfterTimeout').mockImplementation(done)
  try {
    const event = {
      serverName: 'fixture',
      requestId: 1,
      respond: done,
      signal: new AbortController().signal,
      params: mode === 'url'
        ? { mode, message: 'Continue', url: 'https://example.invalid', elicitationId: 'demo' }
        : { mode, message: 'Continue', requestedSchema: { type: 'object' as const, properties: {} } },
    }
    renderPanel(<ElicitationDialog event={event} onResponse={done} />)
    expect(notify).toHaveBeenCalledWith('AgentMates needs your input', mode === 'url' ? 'elicitation_url_dialog' : 'elicitation_dialog')
  } finally {
    notify.mockRestore()
  }
})

test.each([
  ['plan entry', EnterPlanModeTool, 'AgentMates wants to enter plan mode'],
  ['plan approval', ExitPlanModeV2Tool, 'AgentMates needs your approval for the plan'],
  ['unnamed tools', { userFacingName: () => '' }, 'AgentMates needs your attention'],
] as const)('identifies the requester for %s', (_, tool, message) => {
  const panel = () => <Text>Permission panel</Text>
  const enter = spyOn(enterPanel, 'EnterPlanModePermissionRequest').mockImplementation(panel)
  const exit = spyOn(exitPanel, 'ExitPlanModePermissionRequest').mockImplementation(panel)
  const fallback = spyOn(fallbackPanel, 'FallbackPermissionRequest').mockImplementation(panel)
  const notify = spyOn(notifications, 'useNotifyAfterTimeout').mockImplementation(done)
  try {
    const confirm = { tool, input: {}, onReject: done }
    check(<PermissionRequest toolUseConfirm={confirm} onDone={done} onReject={done} verbose={false} />, 'Permission panel')
    expect(notify).toHaveBeenCalledWith(message, 'permission_prompt')
  } finally {
    enter.mockRestore()
    exit.mockRestore()
    fallback.mockRestore()
    notify.mockRestore()
  }
})
