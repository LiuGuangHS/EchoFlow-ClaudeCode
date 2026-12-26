import { clearParkedComposer, composerLifetime, parkComposer, parkedComposer } from '../ui/chat/queue'
import { ChatComposer } from '../ui/ChatComposer'
import { RunSheet } from '../ui/compose/RunSheet'
import { runCapsule } from '../ui/compose/runLogic'
import { useComputerUse } from '../core/useComputerUse'
import { WherePage } from '../ui/newtask/WherePage'
import { serializeComposer, sessionTargets, type ComposerReference } from '../core/composerReferences'
import { KeyboardViewport } from '../ui/KeyboardViewport'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Platform,
  ScrollView,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { Text } from '../ui/Text'
import { useApp, useConnection } from '../state/AppContext'
import type { PermissionMode, RuntimeConfig } from '../core/types'
import { FocusedRequests } from '../core/focusedRequests'
import { ApiError, type ApiClient } from '../core/client'
import {
  newTaskRepository,
  projectChoices,
  targetSummary,
  type RecentProject,
  type RepositoryContext,
} from '../core/newTask'
import { putPendingTask } from '../core/pendingTask'
import {
  buildComposerMessage,
  validateMessageSize,
  type ComposerAttachment,
} from '../core/chatComposer'
import {
  runtimeProviderIdentity,
  runtimeSelection,
  type Model,
} from '../core/runtimeCatalog'
import { phoneId, projectDirectory } from '../core/localRuntime'
import { FieldRow, Footnote, Group, InlineError, TextButton, goBack, useColors } from '../ui/kit'
import { errorText } from '../ui/theme'
import { TargetCard } from '../ui/newtask/TargetCard'
import { simulatedPhoneChrome } from '../ui/webChrome'

const repositoryUrl = (path: string) =>
  `/api/sessions/repository-context?workDir=${encodeURIComponent(path)}`

async function checkRepository(client: ApiClient, path: string, signal: AbortSignal) {
  if (!path) return null
  try {
    return await client.get<RepositoryContext>(repositoryUrl(path), { signal })
  } catch (error) {
    if (error instanceof ApiError && [404, 405].includes(error.status)) return null
    throw error
  }
}

const unconfirmed = '任务创建结果尚未确认，请先核对这台电脑的最近会话。'

export default function NewSession() {
  const { host: hostId, dir } = useLocalSearchParams<{
    host?: string
    dir?: string
  }>()
  const { registry } = useApp()
  const id = hostId || registry.selectedId || ''
  const initialDir = typeof dir === 'string' ? dir.trim() : ''
  return <NewTask key={`${id}\n${initialDir}`} hostId={id} initialDir={initialDir} />
}

function NewTask({ hostId, initialDir }: { hostId: string; initialDir: string }) {
  const { host, client, error: connectionError } = useConnection(hostId)
  const { drafts, phoneProject } = useApp()
  const local = hostId === phoneId
  const [project, setProject] = useState(() =>
    local && phoneProject && initialDir.startsWith(phoneProject + '/') ? initialDir.slice(phoneProject.length + 1) : ''
  )
  const colors = useColors()
  const draftKey = `${hostId}:new`
  const [draftOwner] = useState(() => composerLifetime(hostId))
  const [content, setContent] = useState(drafts.get(draftKey) ?? '')
  const [parked] = useState(() => parkedComposer(draftKey))
  const [references, setReferences] = useState<ComposerReference[]>(parked?.references ?? [])
  const [repoEpoch, setRepoEpoch] = useState(0)
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(parked?.attachments ?? [])
  const [path, setPath] = useState(initialDir)
  const [projects, setProjects] = useState<RecentProject[]>([])
  const [profile, setProfile] = useState<'standard' | 'lean'>('standard')
  const [mode, setMode] = useState<PermissionMode>('default')
  const [runtime, setRuntime] = useState<{ config: RuntimeConfig; name: string }>()
  const [team, setTeam] = useState(parked?.team ?? false)
  const [worktree, setWorktree] = useState(false)
  const [repo, setRepo] = useState<RepositoryContext | null>(null)
  const [branch, setBranch] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [whereOpen, setWhereOpen] = useState(false)
  const [runOpen, setRunOpen] = useState(false)
  const computer = useComputerUse(local ? null : client)
  const [creation] = useState(() => new FocusedRequests())
  const owner = useRef(client)
  const creating = useRef<'checking' | 'posting' | 'unknown' | undefined>(undefined)
  // A directory passed from the home filter is an explicit choice, like picking one here.
  const submitted = useRef(false)
  const leaving = useRef({ attachments, references, team })
  useEffect(() => { leaving.current = { attachments, references, team } }, [attachments, references, team])
  useEffect(() => {
    clearParkedComposer(draftKey)
    return () => { if (!submitted.current && !draftOwner.aborted) parkComposer(draftKey, leaving.current) }
  }, [draftKey, draftOwner])
  const touchedPath = useRef(Boolean(initialDir))
  const touchedRuntime = useRef(false)
  const touchedMode = useRef(false)
  useFocusEffect(
    useCallback(() => {
      owner.current = client
      creation.focus()
      if (creating.current === 'unknown') setError(unconfirmed)
      creating.current = undefined
      setBusy(false)
      return () => {
        creation.blur()
        if (creating.current === 'posting' && !submitted.current) creating.current = 'unknown'
      }
    }, [creation, client])
  )
  useEffect(() => {
    if (!client) return
    const controller = new AbortController()
    const signal = controller.signal
    if (!local) client
      .get<{ projects: RecentProject[] }>(
        '/api/sessions/recent-projects?limit=10',
        { signal }
      )
      .then((data) => {
        if (signal.aborted) return
        setProjects(data.projects)
        if (!touchedPath.current && data.projects[0])
          setPath(data.projects[0].realPath)
      })
      .catch((e) => {
        if (!signal.aborted) setError(errorText(e))
      })
    Promise.all([
      client.get<{ activeId: string | null }>('/api/providers', { signal }),
      client.get<{ model: { id: string } }>('/api/models/current', { signal }),
      client.get<{ level: string }>('/api/effort', { signal }),
      client.get<{ models: Model[] }>('/api/models', { signal }),
    ])
      .then(([provider, model, effort, catalog]) => {
        if (signal.aborted || touchedRuntime.current) return
        if (local && !provider.activeId) throw new Error('请先配置本机模型服务。')
        const current = catalog.models.find(
          (value) => value.id === model.model.id
        ) ?? { id: model.model.id, name: model.model.id }
        setRuntime({
          config: runtimeSelection(
            runtimeProviderIdentity(provider.activeId),
            current,
            effort.level,
            false
          ),
          name: current.name,
        })
      })
      .catch((e) => {
        if (!signal.aborted) setError(errorText(e))
      })
    client
      .get<{ mode: PermissionMode }>('/api/permissions/mode', { signal })
      .then((value) => {
        if (!signal.aborted && !touchedMode.current) setMode(value.mode)
      })
      .catch((e) => {
        if (!signal.aborted) setError(errorText(e))
      })
    return () => controller.abort()
  }, [client, local])
  useEffect(() => {
    if (local) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      if (path.trim() && client)
        checkRepository(client, path.trim(), controller.signal)
          .then((value) => {
            if (!controller.signal.aborted) setRepo(value ?? {
              state: 'error', currentBranch: null, branches: [], error: '电脑端暂不支持选择分支和工作树。',
            })
          })
          .catch((e) => {
            if (!controller.signal.aborted)
              setRepo({
                state: 'error',
                currentBranch: null,
                branches: [],
                error: errorText(e),
              })
          })
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [client, path, repoEpoch, local])
  const lean = profile === 'lean'
  const teamOn = team && !lean
  function changePath(value: string) {
    touchedPath.current = true
    setPath(value)
    setRepo(null)
    setBranch(null)
    setWorktree(false)
  }
  function changeMode(value: PermissionMode) {
    touchedMode.current = true
    setMode(value)
  }
  function changeProfile(value: 'standard' | 'lean') {
    setProfile(value)
    if (value !== 'lean') return
    setTeam(false)
    if (mode === 'plan') changeMode('default')
  }
  function changeContent(value: string) {
    if (draftOwner.aborted) return
    setContent(value)
    drafts.set(draftKey, value)
  }
  async function create() {
    if (
      !client ||
      (local && (!phoneProject || !runtime)) ||
      client !== owner.current ||
      client.host.id !== hostId ||
      draftOwner.aborted ||
      creating.current ||
      submitted.current ||
      busy ||
      (!content.trim() && !attachments.length && !references.length)
    )
      return
    const request = creation.begin()
    if (!request) return
    creating.current = 'checking'
    setBusy(true)
    setError('')
    try {
      const message = buildComposerMessage(serializeComposer(content, references), attachments, teamOn, sessionTargets(references, hostId))
      validateMessageSize(message, client.host.auth)
      // Refresh at submission: a checkout may have changed while this draft was open.
      const workDir = local ? projectDirectory(phoneProject!, project) : path.trim() || undefined
      const context = local ? null : await checkRepository(client, path.trim(), request.signal)
      if (!request.isCurrent() || draftOwner.aborted) return
      if (!context && (branch || worktree)) throw new Error('电脑端暂不支持选择分支和工作树，请更新电脑端。')
      const repository = newTaskRepository(context, branch, worktree)
      creating.current = 'posting'
      const result = await client.createSession({
        workDir,
        ...(lean ? { agentProfile: profile } : {}),
        permissionMode: mode,
        ...(repository ? { repository } : {}),
      })
      if (!request.isCurrent() || draftOwner.aborted) return
      if (typeof result?.sessionId !== 'string' || !result.sessionId.trim()) throw new Error(unconfirmed)
      // The team block travels inside the content; the chat page sends it unchanged.
      putPendingTask(client.host.id, result.sessionId, {
        content: message.content,
        displayText: content,
        references,
        attachments,
        runtime: runtime?.config,
      })
      submitted.current = true
      clearParkedComposer(draftKey)
      drafts.delete(draftKey)
      router.replace({
        pathname: '/chat/[id]',
        params: { id: result.sessionId, host: client.host.id },
      })
    } catch (e) {
      if (!request.isCurrent()) return
      const unknown = creating.current === 'posting' && (!(e instanceof ApiError) || !e.status || e.status >= 500)
      setError(unknown ? unconfirmed : errorText(e))
    } finally {
      if (request.isCurrent()) {
        creating.current = undefined
        setBusy(submitted.current)
      }
    }
  }
  const target = targetSummary({ path, projects, repo, branch, worktree })
  const failure =
    connectionError ||
    error ||
    (repo?.state === 'missing_workdir' ? '这个目录不存在，请重新选择。' : '')
  const run = runCapsule({
    mode,
    model: runtime?.name,
    effort: runtime?.config.effortLevel,
    disabled: busy,
  })
  return (
    <SafeAreaView
      edges={Platform.OS === 'ios' ? ['left', 'right'] : ['top', 'left', 'right']}
      style={[
        { flex: 1, backgroundColor: colors.bg },
        simulatedPhoneChrome && { paddingTop: 47 },
      ]}
    >
      <KeyboardViewport style={{ flex: 1 }}>
        <View
          style={{
            height: 56,
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: 8,
          }}
        >
          <View style={{ paddingHorizontal: 10 }}>
            <TextButton title="取消" onPress={goBack} />
          </View>
          <Text
            accessibilityRole="header"
            style={{
              flex: 1,
              textAlign: 'center',
              fontSize: 17,
              lineHeight: 22,
              fontWeight: '600',
              color: colors.ink,
            }}
          >
            新任务
          </Text>
          <View style={{ width: 60 }} />
        </View>
        <ScrollView
          style={{ flex: 1, minHeight: 0 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: 16, gap: 12, paddingBottom: 12 }}
        >
          {local ? (
            <>
              <Group>
                <FieldRow label="本机项目" placeholder="默认项目" value={project}
                  maxLength={64} onChangeText={setProject} editable={!busy} />
              </Group>
              <Footnote>输入新名称创建项目，使用已有名称可继续处理同一组文件。</Footnote>
            </>
          ) : <TargetCard
            name={target.name}
            branch={target.branch}
            status={target.status}
            worktree={worktree}
            disabled={busy}
            onPress={() => setWhereOpen(true)}
          />}
          <InlineError text={failure} />
        </ScrollView>
        <ChatComposer
          client={client}
          workDir={local ? phoneProject : path || undefined}
          runtime={runtime?.config}
          draft={content}
          onDraft={changeContent}
          references={references}
          onReferences={setReferences}
          attachments={attachments}
          onAttachments={setAttachments}
          team={teamOn}
          onTeam={setTeam}
          computer={computer}
          lean={lean}
          empty
          busy={busy}
          disabled={!client || busy || (local && (!phoneProject || !runtime)) || repo?.state === 'missing_workdir'}
          run={run}
          onOpenRun={() => setRunOpen(true)}
          onSend={() => void create()}
          onError={setError}
        />
      </KeyboardViewport>

      <RunSheet
        visible={runOpen}
        onClose={() => setRunOpen(false)}
        client={client}
        mode={mode}
        onMode={changeMode}
        runtime={runtime?.config}
        onRuntime={(value, model) => {
          touchedRuntime.current = true
          setRuntime((previous) => ({
            config: value,
            name: model?.name ?? (previous?.config.modelId === value.modelId ? previous.name : value.modelId),
          }))
        }}
        lean={lean}
        disabled={busy ? { mode: '正在创建任务。', runtime: '正在创建任务。' } : undefined}
        profile={{ value: profile, onChange: changeProfile, disabled: busy ? '正在创建任务。' : undefined }}
        workDir={local ? phoneProject : path || undefined}
      />

      <WherePage
        visible={whereOpen}
        onClose={() => setWhereOpen(false)}
        projects={projectChoices(projects, path)}
        path={path}
        onPath={changePath}
        repo={repo}
        branch={branch}
        onBranch={setBranch}
        worktree={worktree}
        onWorktree={setWorktree}
        client={client}
        hostName={host?.name}
        busy={busy}
        onRetry={() => setRepoEpoch((value) => value + 1)}
      />
    </SafeAreaView>
  )
}
