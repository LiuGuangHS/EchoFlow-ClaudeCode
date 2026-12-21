/**
 * What the dsh ACP and Host drivers actually exercise through each transport.
 *
 * The default is `unsupported`: a capability is claimed only after a test
 * drives it. "Try it and see" turns an unsupported request into a silent
 * downgrade, which the contract forbids.
 */
import type { Capability, CapabilityState, RuntimeCapabilities } from './contract.js'

function cap(state: CapabilityState, note?: string): Capability {
  return { state, source: 'protocol-baseline', ...(note === undefined ? {} : { note }) }
}

const native = (note?: string) => cap('native', note)
const unsupported = (note?: string) => cap('unsupported', note)

export function dshHostCapabilities(): RuntimeCapabilities {
  const capabilities = sharedDshCapabilities()
  // The Host facade already exposes a durable session list and retains an
  // existing native session by id. Keep these claims separate from the ACP
  // baseline because the ACP driver has not exercised either operation.
  capabilities.session.list = { state: 'native', source: 'extension' }
  capabilities.session.resume = { state: 'native', source: 'extension' }
  capabilities.prompt.queue = { state: 'native', source: 'extension' }
  return capabilities
}

export function dshBaselineCapabilities(): RuntimeCapabilities {
  const capabilities = sharedDshCapabilities()
  capabilities.config.model = native('session/set_config_option, configId "model"')
  capabilities.config.reasoningEffort = native('session/set_config_option, configId "reasoning_effort"')
  capabilities.approval.tool = native()
  capabilities.extensions.mcpStdio = native('session/new mcpServers; ACP requires stdio support')
  capabilities.extensions.mcpHttp = unsupported('claimed only when the handshake advertises mcpCapabilities.http')
  return capabilities
}

function sharedDshCapabilities(): RuntimeCapabilities {
  return {
    session: {
      list: unsupported(),
      resume: unsupported(),
      fork: unsupported(),
      close: native(),
      delete: unsupported(),
    },
    prompt: {
      text: native(),
      image: unsupported(),
      embeddedResource: unsupported(),
      steer: unsupported(),
      queue: unsupported(),
    },
    config: {
      model: unsupported(),
      reasoningEffort: unsupported(),
      permissionMode: unsupported(),
    },
    approval: {
      tool: unsupported(),
      command: unsupported(),
      fileChange: unsupported(),
      userInput: unsupported(),
      network: unsupported(),
    },
    commands: {
      catalog: unsupported(),
      execute: unsupported(),
    },
    subagent: {
      delegate: unsupported(),
      control: unsupported(),
    },
    jobs: {
      list: unsupported(),
      output: unsupported(),
      kill: unsupported(),
    },
    checkpoints: {
      session: unsupported(),
      files: unsupported(),
    },
    extensions: {
      mcpStdio: unsupported(),
      mcpHttp: unsupported(),
      hooks: unsupported(),
      skills: unsupported(),
      plugins: unsupported(),
      schedule: unsupported(),
      teams: unsupported(),
    },
    observability: {
      usage: native('dsh emits usage_update only when the provider reports usage'),
      cost: unsupported(),
      diffs: unsupported(),
      contextPressure: native('usage_update carries the used/size context window'),
      stats: unsupported(),
    },
  }
}
