import { mkdir, writeFile } from 'fs/promises'
import { dirname } from 'path'
import type vm from 'vm'
import {
  getCurrentTurnTokenBudget,
  getTurnOutputTokens,
} from '../../bootstrap/state.js'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import type { SetAppState } from '../../Task.js'
import type { ToolUseContext } from '../../Tool.js'
import {
  completeWorkflowTask,
  enqueueWorkflowNotification,
  failWorkflowTask,
  isLocalWorkflowTask,
  registerWorkflowTask,
  updateWorkflowProgressBatch,
  type LocalWorkflowTaskState,
} from '../../tasks/LocalWorkflowTask/LocalWorkflowTask.js'
import { logForDebugging } from '../../utils/debug.js'
import { registerTask, updateTaskState } from '../../utils/task/framework.js'
import { emitTaskProgress } from '../../utils/task/sdkProgress.js'
import {
  WORKFLOW_PANEL_EMIT_INTERVAL_MS,
  WORKFLOW_PROGRESS_BATCH_MS,
} from '../../utils/workflows/constants.js'
import { createWorkflowSharedCounters } from '../../utils/workflows/harness.js'
import { createRunJournal } from '../../utils/workflows/journal.js'
import {
  getWorkflowTranscriptDir,
  getWorkflowScriptPath,
} from '../../utils/workflows/paths.js'
import { executeWorkflowScript } from '../../utils/workflows/runtime.js'
import { createNestedWorkflowRunner } from './runNestedWorkflow.js'
import {
  isDurableWorkflowEvent,
  type WorkflowMeta,
  type WorkflowProgressEvent,
} from '../../utils/workflows/types.js'

export type LaunchWorkflowParams = {
  taskId: string
  workflowRunId: string
  script: string
  scriptPath?: string
  args?: unknown
  meta: WorkflowMeta
  vmScript: vm.Script
  toolUseContext: ToolUseContext
  canUseTool: CanUseToolFn
  toolUseId?: string
  isResume: boolean
  runNestedWorkflow?: (nameOrRef: unknown, args: unknown) => Promise<unknown>
}

export type LaunchedWorkflow = {
  task: LocalWorkflowTaskState
  transcriptDir: string
  scriptPath: string
}

/**
 * Register the background task for a run and start executing its script.
 *
 * Returns as soon as the task exists so the tool call can hand the model a run
 * id immediately; everything after that happens on the detached promise below.
 */
export function launchWorkflow(params: LaunchWorkflowParams): LaunchedWorkflow {
  const {
    taskId,
    workflowRunId,
    script,
    args,
    meta,
    vmScript,
    toolUseContext,
    canUseTool,
    toolUseId,
    isResume,
  } = params

  const setAppState: SetAppState =
    toolUseContext.setAppStateForTasks ?? toolUseContext.setAppState
  const transcriptDir = getWorkflowTranscriptDir(workflowRunId)
  // A caller-supplied path is read-only: it is the user's file, and a resume
  // is supposed to pick up their edits, not overwrite them.
  const callerSuppliedPath = params.scriptPath !== undefined
  const scriptPath =
    params.scriptPath ?? getWorkflowScriptPath(workflowRunId, meta.name)

  toolUseContext.abortController?.signal.throwIfAborted()
  const task = registerWorkflowTask({
    taskId,
    script,
    scriptPath,
    args,
    summary: meta.description,
    workflowName: meta.name,
    title: meta.title,
    phases: meta.phases,
    defaultModel: toolUseContext.options.mainLoopModel,
    workflowRunId,
    ownerAgentId: toolUseContext.agentId,
    toolUseId,
  })
  // The registration and replacement must see the same task store, including
  // when a nested tool has its own getAppState but writes through to the root.
  registerTask(task, register => setAppState(prev => {
    if (prev.tasks[taskId]) throw new Error('Workflow task id is already in use')
    if (!isResume) return register(prev)
    const tasks = { ...prev.tasks }
    for (const [id, previous] of Object.entries(tasks)) {
      if (!isLocalWorkflowTask(previous) || previous.workflowRunId !== workflowRunId) continue
      if (previous.ownerAgentId !== task.ownerAgentId) throw new Error('Workflow owner does not match')
      if (previous.status === 'running' || previous.status === 'pending' || !previous.notified) {
        throw new Error('Workflow is already running or completing')
      }
      delete tasks[id]
    }
    return register({ ...prev, tasks })
  }))

  if (!callerSuppliedPath) void persistScript(scriptPath, script)

  const budgetTotal = getCurrentTurnTokenBudget()
  const spentBeforeRun = getTurnOutputTokens()
  const tokenBudget = {
    total: budgetTotal,
    getTurnSpent: () => getTurnOutputTokens() - spentBeforeRun,
  }

  const getTask = (): LocalWorkflowTaskState | undefined => {
    let active: LocalWorkflowTaskState | undefined
    updateTaskState<LocalWorkflowTaskState>(taskId, setAppState, current => {
      if (current.type === 'local_workflow' && current.abortController === task.abortController) active = current
      return current
    })
    return active
  }
  const batcher = createProgressBatcher({
    taskId,
    toolUseId,
    setAppState,
    getTask,
    fallbackDescription: task.description,
    startTime: task.startTime,
    summary: meta.description,
  })

  const signal = task.abortController!.signal
  signal.addEventListener('abort', batcher.cancel, { once: true })
  void (async () => {
    const journal = createRunJournal(workflowRunId)
    const journalSnapshot = isResume ? await journal.load() : undefined
    if (signal.aborted) return
    const shared = createWorkflowSharedCounters()
    const nestedContext = {
      ...toolUseContext,
      abortController: task.abortController ?? toolUseContext.abortController,
    }
    const onAgentController = (
      agentKey: string,
      controller: AbortController | undefined,
    ) => {
      updateTaskState<LocalWorkflowTaskState>(taskId, setAppState, current => {
        if (current.abortController !== task.abortController || !current.agentControllers) return current
        if (controller) current.agentControllers.set(agentKey, controller)
        else current.agentControllers.delete(agentKey)
        return current
      })
    }

    const outcome = await executeWorkflowScript({
      vmScript,
      toolUseContext: nestedContext,
      canUseTool,
      runId: workflowRunId,
      workflowName: meta.name,
      args,
      seedPhaseTitles: meta.phases?.map(phase => phase.title),
      tokenBudget,
      journal,
      journalSnapshot,
      shared,
      onProgress: event => batcher.push(event),
      onAgentController,
      runNestedWorkflow:
        params.runNestedWorkflow ??
        createNestedWorkflowRunner({
          toolUseContext: nestedContext,
          canUseTool,
          runId: workflowRunId,
          tokenBudget,
          journal,
          shared,
          onProgress: event => batcher.push(event),
          onAgentController,
        }),
    })

    if (signal.aborted) return
    batcher.flush()
    const settled = getTask()
    if (!settled || settled.status !== 'running') return
    const { totalTokens, totalToolCalls } = settled
    const status = outcome.error ? 'failed' : 'completed'

    if (outcome.error) {
      await failWorkflowTask(
        taskId,
        outcome.error,
        outcome.agentCount,
        outcome.logs,
        setAppState,
      )
    } else {
      await completeWorkflowTask(
        taskId,
        outcome.result,
        outcome.agentCount,
        outcome.logs,
        setAppState,
      )
    }

    enqueueWorkflowNotification({
      taskId,
      summary: meta.description,
      status,
      result: outcome.error ? undefined : outcome.result,
      error: outcome.error,
      failures: outcome.failures,
      agentCount: outcome.agentCount,
      totalTokens,
      totalToolCalls,
      durationMs: outcome.durationMs,
      toolUseId,
      transcriptDir,
      scriptPath,
      workflowRunId,
      args,
      setAppState,
    })
  })().catch(async error => {
    if (signal.aborted || getTask()?.status !== 'running') return
    const message = error instanceof Error ? error.message : String(error)
    logForDebugging(`Workflow ${workflowRunId} crashed: ${message}`)
    await failWorkflowTask(taskId, message, 0, [], setAppState)
    enqueueWorkflowNotification({
      taskId,
      summary: meta.description,
      status: 'failed',
      error: message,
      agentCount: 0,
      totalTokens: 0,
      totalToolCalls: 0,
      durationMs: Date.now() - task.startTime,
      toolUseId,
      transcriptDir,
      scriptPath,
      workflowRunId,
      args,
      setAppState,
    })
  }).finally(() => {
    signal.removeEventListener('abort', batcher.cancel)
    batcher.cancel()
  })

  return { task, transcriptDir, scriptPath }
}

/**
 * Coalesce progress events before they touch AppState.
 *
 * A 40-agent run emits thousands of token-count updates; applying each one
 * would re-render the whole task list per event. Batching on a short timer
 * keeps the view live without making the UI the bottleneck.
 */
function createProgressBatcher(params: {
  taskId: string
  toolUseId?: string
  setAppState: SetAppState
  getTask: () => LocalWorkflowTaskState | undefined
  fallbackDescription: string
  startTime: number
  summary?: string
}) {
  let pending: WorkflowProgressEvent[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastPanelEmit = 0
  let cancelled = false

  const drain = (): void => {
    timer = undefined
    if (cancelled || pending.length === 0) return
    const before = params.getTask()
    if (before?.status !== 'running') return
    const batch = pending
    pending = []
    updateWorkflowProgressBatch(params.taskId, batch, params.setAppState)
    const current = params.getTask()
    if (current && current.progressVersion !== before.progressVersion) emitPanelProgress(batch, current)
  }

  const emitPanelProgress = (batch: WorkflowProgressEvent[], task: LocalWorkflowTaskState): void => {
    const durable = batch.filter(isDurableWorkflowEvent)
    if (durable.length === 0) return
    if (task.status !== 'running') return

    const lastAgent = [...durable]
      .reverse()
      .find(event => event.type === 'workflow_agent')
    // Token-count churn is throttled; anything else (an agent finishing, a new
    // phase) goes out immediately so the panel is never visibly behind.
    const onlyTokenChurn = durable.every(
      event => event.type === 'workflow_agent' && event.state === 'progress',
    )
    const now = Date.now()
    if (onlyTokenChurn && now - lastPanelEmit < WORKFLOW_PANEL_EMIT_INTERVAL_MS) {
      return
    }
    lastPanelEmit = now

    emitTaskProgress({
      taskId: params.taskId,
      toolUseId: params.toolUseId,
      description:
        lastAgent?.type === 'workflow_agent'
          ? lastAgent.phaseTitle
            ? `${lastAgent.phaseTitle}: ${lastAgent.label}`
            : lastAgent.label
          : params.fallbackDescription,
      startTime: params.startTime,
      totalTokens: task.totalTokens,
      toolUses: task.totalToolCalls,
      lastToolName:
        lastAgent?.type === 'workflow_agent' ? lastAgent.label : undefined,
      summary: params.summary,
      workflowRunId: task.workflowRunId,
      workflowProgress: task.workflowProgress.filter(isDurableWorkflowEvent),
      ownerAgentId: task.ownerAgentId,
    })
  }

  return {
    push(event: WorkflowProgressEvent): void {
      if (cancelled) return
      pending.push(event)
      if (!timer) {
        timer = setTimeout(drain, WORKFLOW_PROGRESS_BATCH_MS)
        timer.unref?.()
      }
    },
    flush(): void {
      if (timer) clearTimeout(timer)
      drain()
    },
    cancel(): void {
      cancelled = true
      if (timer) clearTimeout(timer)
      timer = undefined
      pending = []
    },
  }
}

async function persistScript(path: string, script: string): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, script, 'utf8')
  } catch (error) {
    logForDebugging(
      `Failed to persist workflow script to ${path}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}
