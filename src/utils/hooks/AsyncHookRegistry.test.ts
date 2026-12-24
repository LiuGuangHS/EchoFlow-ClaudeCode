import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import type { ExecResult, ShellCommand } from '../ShellCommand.js'
import {
  checkForAsyncHookResponses, clearAllAsyncHooks, finalizePendingAsyncHooks,
  getPendingAsyncHooks, registerPendingAsyncHook,
} from './AsyncHookRegistry.js'
import {
  clearHookEventState, registerHookEventHandler, startHookProgressInterval, type HookExecutionEvent,
} from './hookEvents.js'

const events: HookExecutionEvent[] = []
beforeEach(() => {
  events.length = 0
  registerHookEventHandler(event => events.push(event))
})
afterEach(() => {
  clearAllAsyncHooks()
  clearHookEventState()
})

function launch(id: string, timeout = 10000) {
  const result = Promise.withResolvers<ExecResult>()
  let status: ShellCommand['status'] = 'backgrounded'
  let stdout = ''
  const cleanup = mock(() => {})
  const finish = (text: string, code = 0) => {
    stdout = text
    status = 'completed'
    result.resolve({ code, stdout, stderr: '', interrupted: false })
  }
  const kill = mock(() => {
    status = 'killed'
    result.resolve({ code: 137, stdout, stderr: '', interrupted: true })
  })
  registerPendingAsyncHook({
    processId: id, hookId: id, hookName: 'fixture', hookEvent: 'Setup',
    command: 'fixture', asyncResponse: { async: true, asyncTimeout: timeout },
    shellCommand: {
      get status() { return status },
      result: result.promise, cleanup, kill,
      taskOutput: { getStdout: async () => stdout, getStderr: () => '' },
    } as unknown as ShellCommand,
  })
  return { finish, kill, cleanup }
}

test('a pending async hook times out without another query or a polling consumer', async () => {
  const hook = launch('timeout', 20)
  await Bun.sleep(65)
  expect(hook.kill).toHaveBeenCalledTimes(1)
  expect(hook.cleanup).toHaveBeenCalledTimes(1)
  expect(getPendingAsyncHooks()).toEqual([])
  expect(events).toMatchObject([{ outcome: 'cancelled' }])
  await finalizePendingAsyncHooks()
  expect(events).toHaveLength(1)
})

test('a response handler polling synchronously during timeout cannot finalize twice', async () => {
  registerHookEventHandler(event => {
    events.push(event)
    if (events.length === 1) void checkForAsyncHookResponses()
  })
  const pending = launch('reenter', 15)
  await Bun.sleep(60)
  expect(events).toHaveLength(1)
  expect(pending.cleanup).toHaveBeenCalledTimes(1)
})

test('concurrent consumers deliver a completed response once and never release it twice', async () => {
  const hook = launch('result')
  hook.finish('{"async":true}\n{"systemMessage":"ready"}\n')
  const answers = await Promise.all([checkForAsyncHookResponses(), checkForAsyncHookResponses()])
  expect(answers.flat()).toMatchObject([{ response: { systemMessage: 'ready' } }])
  await finalizePendingAsyncHooks()
  expect(hook.cleanup).toHaveBeenCalledTimes(1)
  expect(events).toMatchObject([{ outcome: 'success' }])
})

test('silent completion and concurrent shutdown release resources once', async () => {
  const silent = launch('silent')
  const pending = launch('pending')
  silent.finish('')
  await checkForAsyncHookResponses()
  expect(silent.cleanup).toHaveBeenCalledTimes(1)
  await Promise.all([finalizePendingAsyncHooks(), finalizePendingAsyncHooks()])
  expect(pending.kill).toHaveBeenCalledTimes(1)
  expect(pending.cleanup).toHaveBeenCalledTimes(1)
  expect(events).toHaveLength(2)
})

test('a replacement registered during shutdown keeps its own timer and result', async () => {
  const old = launch('reused')
  const closing = finalizePendingAsyncHooks()
  const next = launch('reused')
  await closing
  expect(old.kill).toHaveBeenCalledTimes(1)
  expect(getPendingAsyncHooks()).toHaveLength(1)
  next.finish('{"systemMessage":"next"}')
  expect(await checkForAsyncHookResponses()).toMatchObject([{ response: { systemMessage: 'next' } }])
  expect(next.cleanup).toHaveBeenCalledTimes(1)
})

test('stopping the progress interval also fences an in-flight output read', async () => {
  const pending = Promise.withResolvers<{ stdout: string; stderr: string; output: string }>()
  const began = Promise.withResolvers<void>()
  const stop = startHookProgressInterval({
    hookName: 'fixture', hookId: 'slow', hookEvent: 'Setup', intervalMs: 5,
    getOutput: () => { began.resolve(); return pending.promise },
  })
  await began.promise
  stop()
  pending.resolve({ stdout: 'late', stderr: '', output: 'late' })
  await Bun.sleep(10)
  expect(events).toEqual([])
})
