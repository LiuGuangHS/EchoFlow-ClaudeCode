import { requireOptionalNativeModule } from 'expo'

export type LocalConnection = Readonly<{
  instanceId: string
  port: number
  credential: string
  workDir: string
  providerId: string
}>

export type LocalRuntime = {
  readonly available: boolean
  start(): Promise<LocalConnection>
  stop(instanceId: string): Promise<void>
}

export const localRuntime = requireOptionalNativeModule<LocalRuntime>('EchoFlowLocalRuntime')
