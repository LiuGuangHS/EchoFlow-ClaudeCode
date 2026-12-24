/**
 * Provider types — preset-based provider configuration.
 *
 * Providers are stored in ~/.claude/AgentMates/providers.json as a lightweight index.
 * The active provider's env vars are written to ~/.claude/settings.json.
 */

import { z } from 'zod'

export const CLAUDE_OFFICIAL_PROVIDER_ID = 'claude-official'
export const OPENAI_OFFICIAL_PROVIDER_ID = 'openai-official'
export const GROK_OFFICIAL_PROVIDER_ID = 'grok-official'
export const DEEPSEEK_ACCOUNT_PROVIDER_ID = 'deepseek-account'
export const ECHOFLOWSIHUB_DISPLAY_NAME = 'EchoFlow SiHub'
export const PROVIDER_TOOL_SEARCH_OPT_IN_SCHEMA_VERSION = 4
export const PROVIDER_REQUEST_COMPATIBILITY_SCHEMA_VERSION = 5
export const PROVIDER_OFFICIAL_MODEL_SETTINGS_SCHEMA_VERSION = 6
export const PROVIDER_IMAGE_PROTOCOL_SCHEMA_VERSION = 7
export const PROVIDER_DEEPSEEK_ACCOUNT_MODEL_IDS_SCHEMA_VERSION = 8
export const PROVIDER_PROXY_CONFIG_SCHEMA_VERSION = 9
export const PROVIDER_ECHOFLOW_CREDENTIAL_SOURCE_SCHEMA_VERSION = 10
export const PROVIDER_ECHOFLOWSIHUB_OAUTH_SCHEMA_VERSION = 11
export const PROVIDER_ECHOFLOW_MAIN_FREE_SCHEMA_VERSION = 12
export const BUILT_IN_PROVIDER_IDS = [
  CLAUDE_OFFICIAL_PROVIDER_ID,
  OPENAI_OFFICIAL_PROVIDER_ID,
  GROK_OFFICIAL_PROVIDER_ID,
  DEEPSEEK_ACCOUNT_PROVIDER_ID,
] as const

export function isBuiltInProviderId(id: string | null | undefined): id is (typeof BUILT_IN_PROVIDER_IDS)[number] {
  return !!id && (BUILT_IN_PROVIDER_IDS as readonly string[]).includes(id)
}

export const ApiFormatSchema = z.enum([
  'anthropic',         // Native Anthropic Messages API (passthrough, no proxy)
  'openai_chat',       // OpenAI Chat Completions /v1/chat/completions
  'openai_responses',  // OpenAI Responses API /v1/responses
  'gemini',
  'google_vertex',
  'azure_openai',
  'bedrock_converse',
])
export type ApiFormat = z.infer<typeof ApiFormatSchema>

export function supportsEnvironmentAuth(format: ApiFormat | undefined): boolean {
  return format === 'google_vertex' || format === 'bedrock_converse'
}

export function hasProbeCredential(input: { apiKey: string; apiFormat?: ApiFormat }): boolean {
  return Boolean(input.apiKey.trim()) || supportsEnvironmentAuth(input.apiFormat)
}

// Per-model preset rules use the same protocols as saved providers.
export const ModelApiFormatSchema = ApiFormatSchema
export type ModelApiFormat = z.infer<typeof ModelApiFormatSchema>

export const ProviderAuthStrategySchema = z.enum([
  'api_key',
  'auth_token',
  'auth_token_empty_api_key',
  'dual_same_token',
  'dual_dummy',
])
export type ProviderAuthStrategy = z.infer<typeof ProviderAuthStrategySchema>

export const ProviderRuntimeKindSchema = z.enum([
  'anthropic_compatible',
  'openai_oauth',
  'grok_oauth',
  'deepseek_oauth',
])
export type ProviderRuntimeKind = z.infer<typeof ProviderRuntimeKindSchema>

export const ModelMappingSchema = z.object({
  main: z.string(),
  fable: z.string().optional(),
  haiku: z.string(),
  sonnet: z.string(),
  opus: z.string(),
})

export const OfficialProviderModelsSchema = z.object({
  [CLAUDE_OFFICIAL_PROVIDER_ID]: ModelMappingSchema.optional(),
  [OPENAI_OFFICIAL_PROVIDER_ID]: ModelMappingSchema.optional(),
  [GROK_OFFICIAL_PROVIDER_ID]: ModelMappingSchema.optional(),
  [DEEPSEEK_ACCOUNT_PROVIDER_ID]: ModelMappingSchema.optional(),
}).passthrough()

export const Model1mSupportSchema = z.object({
  main: z.boolean(),
  // Defaulted rather than required: providers saved before the Fable slot
  // existed carry no `fable` key, and a required field would reject them.
  fable: z.boolean().default(false),
  haiku: z.boolean(),
  sonnet: z.boolean(),
  opus: z.boolean(),
})

export const AutoCompactWindowSchema = z.number().int().min(16000).max(10000000)
export const ModelContextWindowsSchema = z.record(
  z.string().min(1),
  z.number().int().min(16000).max(10000000),
)
/** Per-model reply limits, keyed like `modelContextWindows` (a gateway's catalog). */
export const ModelMaxOutputTokensSchema = z.record(
  z.string().min(1),
  z.number().int().min(1024).max(10000000),
)
export const ToolSearchEnabledSchema = z.boolean()
export const DisableExperimentalBetasSchema = z.boolean()
export const SupportsNestedToolResultMediaSchema = z.boolean()

const RequestCapabilitySchema = z.enum(['auto', 'supported', 'unsupported'])
const OutputTokenBudgetSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)

// These options describe this endpoint's contract, not capabilities inferred
// from a model name. Missing fields retain automatic behavior.
export const RequestCompatibilitySchema = z.object({
  maxOutputTokens: OutputTokenBudgetSchema.optional(),
  outputTokenLimit: OutputTokenBudgetSchema.optional(),
  outputTokenField: z.enum(['auto', 'max_tokens', 'max_completion_tokens', 'omit']).optional(),
  serviceTier: z.enum(['auto', 'default', 'flex', 'priority']).optional(),
  sampling: RequestCapabilitySchema.optional(),
  reasoning: RequestCapabilitySchema.optional(),
  parallelTools: RequestCapabilitySchema.optional(),
  structuredOutput: RequestCapabilitySchema.optional(),
}).passthrough()

export type RequestCompatibility = z.infer<typeof RequestCompatibilitySchema>

export const ImageGenerationConfigSchema = z.object({
  protocol: z.enum(['openai_images', 'gemini_native', 'xai_images']).optional(),
  model: z.string().trim().min(1),
  baseUrl: z.string().trim().optional(),
  apiKey: z.string().trim().optional(),
}).passthrough()

export const ProviderProxyModeSchema = z.enum(['follow_global', 'direct', 'manual'])
export type ProviderProxyMode = z.infer<typeof ProviderProxyModeSchema>

/**
 * Per-provider network proxy override. Absent (or mode 'follow_global') means
 * the provider keeps using the global NetworkSettings proxy — built-in
 * official providers never grow this field, so they always follow the global
 * setting by construction.
 */
export const ProviderProxyConfigSchema = z.object({
  mode: ProviderProxyModeSchema,
  url: z.string().trim().optional(),
}).superRefine((config, ctx) => {
  if (config.mode === 'manual' && !config.url) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['url'],
      message: 'proxy.url is required when proxy.mode is manual',
    })
  }
})
export type ProviderProxyConfig = z.infer<typeof ProviderProxyConfigSchema>

const EchoFlowTokenSourceSchema = z.object({
  kind: z.literal('echoflow-token'),
  endpoint: z.enum(['main', 'dedicated']),
  tokenId: z.string().min(1),
  tokenName: z.string().min(1),
  accountId: z.string().min(1).optional(),
  personal: z.literal(true).optional(),
})
export const EchoFlowSiHubModelSchema = z.object({
  id: z.string().trim().min(1),
  protocol: z.enum(['anthropic_messages', 'openai_responses']),
})
export const EchoFlowSiHubSourceSchema = z.object({
  kind: z.literal('echoflowsihub-app-oauth'),
  subject: z.string().min(1),
  bindingId: z.string().min(1),
  models: z.array(EchoFlowSiHubModelSchema).min(1),
})
export type EchoFlowSiHubSource = z.infer<typeof EchoFlowSiHubSourceSchema>
export const EchoFlowMainFreeSourceSchema = z.object({
  kind: z.literal('echoflow-main-free'),
  tokenId: z.string().min(1),
  tokenName: z.string().min(1),
  accountId: z.string().min(1).optional(),
  freeModels: z.array(z.string().trim().min(1)).min(1),
  /**
   * Free models the station also delivers for chat, captured when the provider
   * was configured. Absent on providers saved before this field existed, and
   * only advisory: inference revalidates against the live station list.
   */
  chatFreeModels: z.array(z.string().trim().min(1)).min(1).optional(),
})
export type EchoFlowMainFreeSource = z.infer<typeof EchoFlowMainFreeSourceSchema>
export const ProviderCredentialSourceSchema = z.discriminatedUnion('kind', [
  EchoFlowTokenSourceSchema, EchoFlowSiHubSourceSchema, EchoFlowMainFreeSourceSchema,
])
export type ProviderCredentialSource = z.infer<typeof ProviderCredentialSourceSchema>

export const SavedProviderSchema = z.object({
  id: z.string(),
  presetId: z.string(),
  name: z.string().min(1),
  apiKey: z.string(),
  credentialSource: ProviderCredentialSourceSchema.optional(),
  authStrategy: ProviderAuthStrategySchema.optional(),
  baseUrl: z.string(),
  apiFormat: ApiFormatSchema.default('anthropic'),
  runtimeKind: ProviderRuntimeKindSchema.default('anthropic_compatible'),
  models: ModelMappingSchema,
  model1mSupport: Model1mSupportSchema.optional(),
  autoCompactWindow: AutoCompactWindowSchema.optional(),
  modelContextWindows: ModelContextWindowsSchema.optional(),
  modelMaxOutputTokens: ModelMaxOutputTokensSchema.optional(),
  toolSearchEnabled: ToolSearchEnabledSchema.optional(),
  disableExperimentalBetas: DisableExperimentalBetasSchema.optional(),
  supportsNestedToolResultMedia: SupportsNestedToolResultMediaSchema.optional(),
  requestCompatibility: RequestCompatibilitySchema.optional(),
  imageGeneration: ImageGenerationConfigSchema.optional(),
  proxy: ProviderProxyConfigSchema.optional(),
  notes: z.string().optional(),
})

export const ProvidersIndexSchema = z.object({
  schemaVersion: z.number().int().positive().optional(),
  activeId: z.string().nullable(),
  providers: z.array(SavedProviderSchema),
  providerOrder: z.array(z.string()).default([]),
  officialProviderModels: OfficialProviderModelsSchema.default({}),
})

export const CreateProviderSchema = z.object({
  presetId: z.string().min(1),
  name: z.string().min(1),
  apiKey: z.string(),
  credentialSource: EchoFlowTokenSourceSchema.optional(),
  authStrategy: ProviderAuthStrategySchema.optional(),
  baseUrl: z.string(),
  apiFormat: ApiFormatSchema.default('anthropic'),
  runtimeKind: ProviderRuntimeKindSchema.default('anthropic_compatible'),
  models: ModelMappingSchema,
  model1mSupport: Model1mSupportSchema.optional(),
  autoCompactWindow: AutoCompactWindowSchema.optional(),
  modelContextWindows: ModelContextWindowsSchema.optional(),
  modelMaxOutputTokens: ModelMaxOutputTokensSchema.optional(),
  toolSearchEnabled: ToolSearchEnabledSchema.optional(),
  disableExperimentalBetas: DisableExperimentalBetasSchema.optional(),
  supportsNestedToolResultMedia: SupportsNestedToolResultMediaSchema.optional(),
  requestCompatibility: RequestCompatibilitySchema.optional(),
  imageGeneration: ImageGenerationConfigSchema.optional(),
  proxy: ProviderProxyConfigSchema.optional(),
  notes: z.string().optional(),
})

export const UpdateProviderSchema = z.object({
  name: z.string().min(1).optional(),
  apiKey: z.string().optional(),
  credentialSource: EchoFlowTokenSourceSchema.nullable().optional(),
  authStrategy: ProviderAuthStrategySchema.optional(),
  baseUrl: z.string().optional(),
  apiFormat: ApiFormatSchema.optional(),
  runtimeKind: ProviderRuntimeKindSchema.optional(),
  models: ModelMappingSchema.optional(),
  model1mSupport: Model1mSupportSchema.nullable().optional(),
  autoCompactWindow: AutoCompactWindowSchema.nullable().optional(),
  modelContextWindows: ModelContextWindowsSchema.nullable().optional(),
  modelMaxOutputTokens: ModelMaxOutputTokensSchema.nullable().optional(),
  toolSearchEnabled: ToolSearchEnabledSchema.optional(),
  disableExperimentalBetas: DisableExperimentalBetasSchema.optional(),
  supportsNestedToolResultMedia: SupportsNestedToolResultMediaSchema.optional(),
  requestCompatibility: RequestCompatibilitySchema.nullable().optional(),
  imageGeneration: ImageGenerationConfigSchema.nullable().optional(),
  proxy: ProviderProxyConfigSchema.nullable().optional(),
  notes: z.string().optional(),
})

export const TestProviderSchema = z.object({
  baseUrl: z.string().url(),
  apiKey: z.string(),
  modelId: z.string().min(1),
  authStrategy: ProviderAuthStrategySchema.optional(),
  apiFormat: ApiFormatSchema.default('anthropic'),
  supportsNestedToolResultMedia: SupportsNestedToolResultMediaSchema.optional(),
  requestCompatibility: RequestCompatibilitySchema.optional(),
  /**
   * Preset the config derives from, so an unsaved test resolves the same per-model
   * protocol rules and upstream headers the proxy would. Only an id crosses the
   * wire — the rules themselves stay server-side.
   */
  presetId: z.string().optional(),
  proxy: ProviderProxyConfigSchema.optional(),
}).refine(hasProbeCredential, { path: ['apiKey'], message: 'API key is required for this protocol' })

export const ReorderProvidersSchema = z.object({
  // A permutation of the display provider ids, including built-in official providers.
  // The legacy saved-provider-only permutation is still accepted by ProviderService.
  orderedIds: z.array(z.string().min(1)).min(1),
})

// TypeScript types
export type ModelMapping = z.infer<typeof ModelMappingSchema>
export type OfficialProviderModels = z.infer<typeof OfficialProviderModelsSchema>
export type Model1mSupport = z.infer<typeof Model1mSupportSchema>
export type ImageGenerationConfig = z.infer<typeof ImageGenerationConfigSchema>
export type SavedProvider = z.infer<typeof SavedProviderSchema>
export type ProvidersIndex = z.infer<typeof ProvidersIndexSchema>
// Internal service callers can omit the runtime kind, as legacy records and the form do.
export type CreateProviderInput = Omit<z.infer<typeof CreateProviderSchema>, 'runtimeKind'> & { runtimeKind?: ProviderRuntimeKind }
export type UpdateProviderInput = z.infer<typeof UpdateProviderSchema>
export type TestProviderInput = z.infer<typeof TestProviderSchema>
export type ReorderProvidersInput = z.infer<typeof ReorderProvidersSchema>

export interface ProviderTestStepResult {
  success: boolean
  latencyMs: number
  error?: string
  modelUsed?: string
  httpStatus?: number
}

export interface ProviderTestResult {
  /** Step 1: Basic connectivity — API reachable, key valid, model exists */
  connectivity: ProviderTestStepResult
  /** Step 2: Proxy pipeline when the provider requires local request handling */
  proxy?: ProviderTestStepResult
}
