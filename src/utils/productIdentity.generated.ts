// GENERATED FROM brand/product.json — do not edit. Run `bun run product:identity`.

export const PRODUCT_IDENTITY = {
  brandName: "EchoFlow",
  shortName: "AgentMates",
  name: "EchoFlow AgentMates",
  slug: "agentmates",
  mobileExpoSlug: "echoflow-code",
  cliCommand: "agentmates",
  npmScope: "@echoflow",
  packages: {"root":"@echoflow/agentmates-workspace","cli":"@echoflow/agentmates","desktop":"@echoflow/agentmates-desktop","mobile":"@echoflow/agentmates-mobile","adapters":"@echoflow/agentmates-adapters","site":"@echoflow/agentmates-site"},
  storageName: "EchoFlow Code",
  configDir: "echoflow-code",
  appId: "com.echoflow.agentmates.desktop",
  mobilePackage: "com.echoflow.agentmates.mobile",
  mobileBundleId: "com.echoflow.agentmates.mobile",
  scheme: "codemobile",
  protocol: "echoflowcode",
  envPrefix: "ECHOFLOW_",
  repoUrl: "https://github.com/LiuGuangHS/EchoFlow-AgentMates",
  repoSlug: "LiuGuangHS/EchoFlow-AgentMates",
  docsUrl: "https://agentmates.echoflow.cn",
  legacyRepoUrls: ["https://github.com/LiuGuangHS/EchoFlow-ClaudeCode"],
  legacyDocsUrls: ["https://code.echoflow.cn"],
  legacyDesktopNames: ["EchoFlow Code","echoflow-code"],
  legacyDesktopPackageNames: ["claude-code-desktop"],
  legacyMobileArtifactPrefixes: ["echoflow-code-mobile"],
  legacyCliCommands: ["echoflow-code"],
  mobileArtifactPrefix: "agentmates-mobile",
  adsPublisherId: "pub-1962125033823297",
  wordmark: {"primary":"EchoFlow","accent":"AgentMates"},
} as const

export type ProductIdentity = typeof PRODUCT_IDENTITY

export const PRODUCT_NAME = PRODUCT_IDENTITY.name
export const PRODUCT_SHORT_NAME = PRODUCT_IDENTITY.shortName
export const PRODUCT_BRAND_NAME = PRODUCT_IDENTITY.brandName
export const PRODUCT_SLUG = PRODUCT_IDENTITY.slug
export const PRODUCT_CLI_COMMAND = PRODUCT_IDENTITY.cliCommand
export const PRODUCT_APP_ID = PRODUCT_IDENTITY.appId
export const PRODUCT_REPO_URL = PRODUCT_IDENTITY.repoUrl
export const PRODUCT_ENV_PREFIX = PRODUCT_IDENTITY.envPrefix
export const PRODUCT_CONFIG_DIR = PRODUCT_IDENTITY.configDir
export const PRODUCT_ALLOWED_DOCS_URLS = [PRODUCT_IDENTITY.docsUrl, ...PRODUCT_IDENTITY.legacyDocsUrls] as const
