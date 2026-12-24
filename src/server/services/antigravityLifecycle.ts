import { isAbsolute } from 'node:path'
import { z } from 'zod/v4'
import type { RuntimeHost } from '../runtime/controlPlane.js'

const runtime = z.strictObject({
  executablePath: z.string().max(32768).refine(path => isAbsolute(path) && !path.includes('\0')).nullable(),
  acpFlag: z.enum(['--stdio', '--process-per-session']),
  epoch: z.number().int().nonnegative(),
  accountState: z.enum(['unknown', 'signed-in', 'signed-out']),
  accountFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  reason: z.enum(['account', 'installation', 'logout', 'login']).optional(),
})
type Installation = z.infer<typeof runtime>
type Port = {
  on(event: 'message', listener: (data: unknown) => void): unknown
  removeListener(event: 'message', listener: (data: unknown) => void): unknown
  send(data: object): unknown
}
type Control = { latest?: Installation; changing: boolean }

const controls = new WeakMap<RuntimeHost, Control>()
const unavailable: Installation = { executablePath: null, accountState: 'unknown', epoch: 0, acpFlag: '--stdio' }

export function antigravityInstallation(host?: RuntimeHost): Installation {
  const managed = host && controls.get(host)
  if (!managed) return { ...unavailable, executablePath: process.env.ECHOFLOW_AGY_EXECUTABLE || null }
  if (managed.changing || !managed.latest || managed.latest.accountState === 'signed-out') return unavailable
  return managed.latest
}

/** Only the desktop parent's IPC channel can replace the installed executable or account. */
export function listenAntigravityRuntime(host: RuntimeHost, retired: (id: string) => void, port?: Port) {
  if (!port) {
    if (!process.connected || !process.send || process.env.ECHOFLOW_AGY_IPC !== '1') return () => {}
    delete process.env.ECHOFLOW_AGY_IPC
    port = process as Port
  }
  const channel = port
  const state: Control = { changing: false }
  controls.set(host, state)
  let active = true
  let queue = Promise.resolve()

  async function apply(value: unknown) {
    const input = runtime.safeParse(value)
    if (!input.success || !active) return false
    const next = input.data
    const prior = state.latest
    if (prior && next.epoch < prior.epoch) return false
    if (prior && next.epoch === prior.epoch) {
      return prior.executablePath === next.executablePath && prior.accountState === next.accountState &&
        prior.accountFingerprint === next.accountFingerprint && prior.acpFlag === next.acpFlag
    }
    state.changing = true
    const ids = await host.disconnectDriver('antigravity-acp')
    if (!active) return false
    state.latest = next
    state.changing = false
    for (const id of ids) retired(id)
    return true
  }

  function receive(value: unknown) {
    if (!value || typeof value !== 'object') return
    const { type, requestId, snapshot } = value as Record<string, unknown>
    if (type !== 'echoflow:antigravity:runtime' || typeof requestId !== 'string' || !requestId || requestId.length > 256) return
    queue = queue.then(async () => {
      const ok = await apply(snapshot).catch(() => false)
      if (active) channel.send({ type: 'echoflow:antigravity:applied', requestId, ok })
    }).catch(() => {})
  }

  channel.on('message', receive)
  channel.send({ type: 'echoflow:antigravity:ready' })
  return () => {
    active = false
    channel.removeListener('message', receive)
    controls.delete(host)
  }
}
