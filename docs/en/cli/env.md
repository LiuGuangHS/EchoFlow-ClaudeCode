---
title: Environment Variables
nav_title: Env Vars
description: Authentication, model, Azure, and local-runtime variables, plus the real precedence order.
order: 2
---

# Environment Variables

EchoFlow AgentMates has two configuration paths:

- Desktop users should select, test, and activate a provider under **Settings → Providers**. The app manages authentication, model mappings, and protocol translation.
- When running the CLI from source, use a repository `.env`, shell variables, or Claude Code `settings.json`.

Do not store the same API key in several places. When troubleshooting, first check whether a Desktop provider is active.

## Common variables

### Anthropic-compatible endpoints

| Variable | Required | Description |
|----------|----------|-------------|
| `ANTHROPIC_API_KEY` | Choose one authentication variable | Sent in the `x-api-key` request header |
| `ANTHROPIC_AUTH_TOKEN` | Choose one authentication variable | Sent as `Authorization: Bearer` |
| `ANTHROPIC_BASE_URL` | No | Base URL of an Anthropic Messages-compatible endpoint |
| `ANTHROPIC_MODEL` | No | Default model for the session |
| `ANTHROPIC_DEFAULT_FABLE_MODEL` | No | Fable model slot; configure it only when the provider supports it |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL` | No | Haiku model slot |
| `ANTHROPIC_DEFAULT_SONNET_MODEL` | No | Sonnet model slot |
| `ANTHROPIC_DEFAULT_OPUS_MODEL` | No | Opus model slot |
| `API_TIMEOUT_MS` | No | API request timeout in milliseconds; defaults to `600000` |

The correct authentication variable depends on the header required by the service. Do not infer it from the provider name alone. For a `401` response, check the provider documentation and the authentication strategy selected in Desktop.

### Azure OpenAI

Azure OpenAI uses a dedicated Responses API path:

| Variable | Required | Description |
|----------|----------|-------------|
| `CLAUDE_CODE_USE_AZURE_OPENAI` | Yes | Set to `1` to enable Azure OpenAI |
| `AZURE_OPENAI_BASE_URL` | Yes | Azure resource base URL; `AZURE_OPENAI_ENDPOINT` is also accepted |
| `AZURE_OPENAI_API_VERSION` | No | API version; defaults to `2025-04-01-preview` |
| `AZURE_OPENAI_API_KEY` | Yes | Azure OpenAI API key |
| `AZURE_OPENAI_CODEX_DEPLOYMENT` | Model-dependent | Azure deployment name for Codex models |

Example:

```ini
CLAUDE_CODE_USE_AZURE_OPENAI=1
AZURE_OPENAI_BASE_URL=https://your-resource.cognitiveservices.azure.com
AZURE_OPENAI_API_VERSION=2025-04-01-preview
AZURE_OPENAI_API_KEY=your_azure_openai_key
AZURE_OPENAI_CODEX_DEPLOYMENT=your_codex_deployment
```

### Local runtime and privacy

| Variable | Description |
|----------|-------------|
| `CLAUDE_CONFIG_DIR` | Select one absolute data root shared by Desktop, CLI, and IM, overriding the platform defaults below. An empty value uses the default; useful for portable mode and isolated tests |
| `ECHOFLOW_TRACE_DIR`（兼容旧 `CC_HAHA_TRACE_DIR`） | Select an absolute Trace directory. In versions that use one data root, it defaults to `<data-root>/echoflow-code/traces` and external paths require migration. Older releases such as v0.7.7 allow writing directly to an external directory. See [Settings](../desktop/settings.md) |
| `CLAUDE_CODE_FORCE_RECOVERY_CLI` | Set to `1` to use the simplified Recovery CLI |
| `CLAUDE_CODE_SHELL_PREFIX` | Prefix Bash tool commands, for example `wsl -e bash -lc` on Windows |
| `DISABLE_TELEMETRY` | Set to `1` to disable telemetry |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | Set to `1` to disable non-essential network requests |

In this guide, `<data-root>` means the single data root, with these platform defaults:

| Platform | Default data root |
|---|---|
| Windows | `%LOCALAPPDATA%/EchoFlow AgentMates` |
| macOS | `~/Library/Application Support/EchoFlow AgentMates` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/echoflow-code` |

`CLAUDE_CONFIG_DIR` selects the complete data root, not its `echoflow-code` subdirectory. Old `~/.claude` and `cc-haha` paths are migration inputs only. A project's `.claude` directory remains workspace configuration, not the user data root.

See [Local Server](../internals/server.md) for `SERVER_HOST`, `SERVER_PORT`, `SERVER_AUTH_REQUIRED`, and related variables.

## Configuration methods

### Desktop providers

Desktop stores the provider index at:

```text
<data-root>/echoflow-code/providers.json
```

Provider-managed environment data is written to the product configuration within the same data root. You do not need to copy it into the shared `~/.claude/settings.json`. When the CLI finds an active provider, it reuses its credentials, models, and protocol settings. Providers using `openai_chat` or `openai_responses` automatically use a loopback proxy.

See [Third-Party Models](../start/models.md) for the setup flow.

### Repository `.env`

The source `bin/echoflow-code` launcher loads a `.env` file from the repository root when it exists:

```bash
cp .env.example .env
```

Minimal example for an Anthropic-compatible endpoint:

```ini
ANTHROPIC_AUTH_TOKEN=sk-example
ANTHROPIC_BASE_URL=https://provider.example.com/anthropic
ANTHROPIC_MODEL=provider-model
ANTHROPIC_DEFAULT_HAIKU_MODEL=provider-model
ANTHROPIC_DEFAULT_SONNET_MODEL=provider-model
ANTHROPIC_DEFAULT_OPUS_MODEL=provider-model
```

The repository `.env` is only for source launches. CLI processes created by Desktop skip it so a stale key cannot replace the active provider.

### `settings.json`

EchoFlow user settings live at `<data-root>/settings.json`:

```json
{
  "env": {
    "ANTHROPIC_AUTH_TOKEN": "sk-example",
    "ANTHROPIC_BASE_URL": "https://provider.example.com/anthropic",
    "ANTHROPIC_MODEL": "provider-model"
  }
}
```

A project can also contain `.claude/settings.json` or `.claude/settings.local.json`. These files are workspace input. Use them only in trusted projects, especially when they define `PATH`, `LD_PRELOAD`, proxy endpoints, or authentication variables.

## Effective precedence

There is no reliable three-step rule such as “shell > `.env` > settings”:

1. `bin/echoflow-code` first lets Bun load the repository `.env`.
2. CLI initialization merges enabled user, project, local, command-line, and managed setting sources.
3. An active Haha provider overrides provider-routing values from ordinary Claude settings so the two clients do not contaminate each other.
4. Runtime values injected by the Desktop host are protected from same-name fields in `settings.json`.
5. Enterprise policy and `--setting-sources` can also change the effective result.

Keep one primary provider configuration source. Desktop users should use the Providers page; CLI-only users should choose either `.env` or user-level `settings.json`.

## Security guidance

- Never commit `.env`, provider configuration, or a `settings.json` containing secrets.
- Do not expose full tokens in screenshots, issues, logs, or diagnostic archives.
- Use `CLAUDE_CONFIG_DIR` to isolate tests from real user configuration.
- `--print` skips the workspace trust dialog and must only run in trusted directories. See [CLI Reference](./reference.md).
- Do not treat CORS as authentication when exposing the local server. Enable an H5 token or explicit authentication.
