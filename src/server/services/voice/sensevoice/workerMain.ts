/** Development entry for the SenseVoice worker; packaged builds use `agentmates-sidecar --voice-worker`. */
import { runVoiceWorker } from './worker.js'

try {
  await runVoiceWorker()
  process.exit(0)
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exit(1)
}
