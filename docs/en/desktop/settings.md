---
title: Settings guide
nav_title: Settings
description: Choose the settings needed for a first session, then find advanced options by task.
order: 6
---

# Settings guide

Click **Settings** at the bottom of the sidebar. For your first session, connect a model in **Model Settings**, check permissions and language in **General**, then follow [Your first session](../start/first-session.md). Open the other tabs when a task calls for them.

## Model Settings

Model access. The **Official sign-in** tab signs you in to Claude, ChatGPT, Grok, or DeepSeek with an account (no API key required); **Add Model** at the top right adds any Anthropic- or OpenAI-compatible service with an API key.

You'll come here once during setup and rarely again. Full steps in [Connecting a model](../start/models.md).

## General

General covers four areas: appearance and replies, how the agent works, notifications and sleep, and local data. Check the first two before your first session; adjust the others when you need them.

![Settings → General: theme, interface language, and font settings](../../images/app/en/settings-general.webp)

### Before your first session: permissions and replies

| Setting | What to choose | When it takes effect |
|---|---|---|
| Default session permissions | Keep the default **Ask for permission** at first. Inspect the target file or command before approving edits or higher-risk commands. You can change any session separately with the composer control; see [the five modes](./sessions.md#the-five-permission-modes). | Default for new chat sessions; change an existing session in its composer. |
| Response language | Choose a language if you want consistent replies in it. This is independent of the interface language and is unset by default. | Subsequent replies; earlier messages are unchanged. |
| Output style | **Default** is concise; **Explanatory** explains implementation choices; **Learning** asks you to write small pieces. Installed custom styles can also appear here. | New sessions, sessions resumed in a new process, or restarted sessions. A running session keeps its current prompt. |
| Effort level and Thinking Mode | Start with the supported model default. Adjust for speed, cost, or provider compatibility; disabling thinking sends a non-thinking parameter to compatible providers that require one. | Defaults for new sessions; available effort levels depend on the selected model. |

**Try it:** Choose a disposable Git project and ask: “List the files you plan to change, make one small edit, then tell me how to verify it.” Inspect any permission prompt, then [review the Diff](./workspace.md#diff-review-leaving-a-note-on-a-line) file by file.

### Appearance and input

- **Color theme:** Pure White, Paper, Warm Classic, Celadon, Ink Night, or Ink Blue. **Follow the system** lets you choose separate light and dark themes.
- **Language:** changes only the interface, with English, Simplified and Traditional Chinese, Japanese, and Korean choices. It does not set the response language.
- **UI Zoom:** scales the whole window. Use `⌘+` / `⌘-` on macOS or `Ctrl+` / `Ctrl-` on Windows; press `0` to reset to 100%.
- **Message sending:** defaults to Enter to send and Shift+Enter for a newline. If you write long prompts, choose `Ctrl/Cmd+Enter` to send.
- **Default editor:** chooses which detected local editor appears as the default under a file's **Open with** menu.

### For more involved agent workflows

| Setting | When to use it |
|---|---|
| Ultracode | On by default. A standalone keyword triggers dynamic Workflow orchestration; the same text in code blocks, quotes, or paths keeps its literal meaning. |
| Agent Teams | On by default. Turning it on warns that it uses a lot of tokens, runs slower, and does not suit every task. Use it when a larger task needs several agents working together. New sessions pick it up; existing sessions do after an app restart. See [Subagents](./agents.md) first. |
| Auto-answer questions | Off by default. After 1, 5, 10, or 30 minutes without an answer to an agent's multiple-choice question, it can choose a recommended option. If it cannot choose reliably, it keeps waiting. Use only when you want unattended work to continue. |
| Auto-dream | Off by default. After enough sessions have accumulated, it can organize auto-memory in the background, using additional model calls and tokens. |
| Agent Trace | On by default. New sessions write raw request, response, and status events to a local traces directory. To investigate a failure, open an assistant line in the session's **Trajectory** and switch to its **Raw request** tab; turning it off stops new records, while old ones remain readable. |

In versions that use one data root, Agent Trace writes JSONL files to `<data-root>/echoflow-code/traces` by default, with auxiliary indexes in `<data-root>/echoflow-code/db`. `ECHOFLOW_TRACE_DIR` remains compatible with the legacy environment alias and can select an absolute directory inside the data root. An external path identifies legacy data; after migration, Trace uses the destination inside the root. An external path that has not been migrated produces an error instead of silently switching to an empty directory. Older releases default to a legacy traces directory inside the config directory and allow the variable to write directly to a directory outside it.

### Network, web search, and notifications

- **System Notifications** are off by default. Enable them and grant OS permission when you need alerts for permission requests, completed replies, or scheduled tasks away from the app.
- **Network** proxy mode, AI request timeout, WebFetch preflight, and WebSearch read and write the same settings as the separate **Network** tab in the sidebar (saving here updates both). See [Network](#network) for details.

### Prevent Sleep

- **Prevent system sleep while running tasks** is off by default. When enabled, EchoFlow AgentMates keeps the computer awake while running tasks or waiting for approval; the **display can still turn off**. Normal sleep settings resume when tasks finish or the app quits. Turn it on before using **Mobile connection** or **Remote hosts** away from the computer.
- **AI request timeout** defaults to 1800 seconds and accepts at least 30 seconds. Raise it only when the first model response or connection test really times out. For a local model that thinks for a long time, you can enter 14400 seconds (four hours).
- **WebFetch preflight** skips the upstream domain check by default to avoid false failures with third-party providers or restricted networks. Turn this off only when you specifically want the upstream check.
- **WebSearch** defaults to **Auto**: Claude models try native search first, then Tavily or Brave on failure or with non-Claude models. You can force Claude, Tavily, Brave, or Off. Tavily and Brave require your own API keys and a click on **Save**.

### Local data: check the effect before changing it

- **Session retention** defaults to 365 days and accepts 0–3650 days. Reducing it immediately removes older records; setting 0 removes all existing records and stops recording session contents. The UI previews and confirms the change. This is not a backup system.
- **Data Storage Location** uses one data root: `%LOCALAPPDATA%/EchoFlow AgentMates` on Windows, `~/Library/Application Support/EchoFlow AgentMates` on macOS, or `${XDG_DATA_HOME:-~/.local/share}/echoflow-code` on Linux. Portable mode or `CLAUDE_CONFIG_DIR` selects the complete root; Desktop profiles, CLI, IM, and logs cannot use separate locations. The root must be outside the app installation directory. Changing roots requires a full quit and restart. Old directories undergo ownership, quiescence, content, and recovery checks; existing target data must not be overwritten on same-name conflicts. Migration is complete only after the new root passes validation and the old sources are safely cleaned up. Backups and migration records stay inside the new root. Other shared Claude data and the OS credential store are not taken over or deleted wholesale.

Product screenshots in this guide consistently use the **Pure White** theme so the interface can be compared without palette changes.

## Runtime management

Manage the runtimes available to EchoFlow AgentMates: runtime behavior options, agent automation, discovery of installed Claude Code versions (choose bundled or system-installed), and the DeepSeek Harness connection. Keep defaults unless your toolchain requires a specific local CLI path.

## Network

This tab and the network block in **General** read and write the same settings; saving in either updates both.

- **Proxy mode:** defaults to **System proxy** (system proxy or PAC rules). **Direct** bypasses system and process proxies; **Manual** accepts an HTTP/HTTPS URL such as `http://user:password@127.0.0.1:7890`. Click **Save**. New requests use the new route; requests already in flight keep their old route. Model services, account sign-in, MCP, agent tools, and Cloudflare tunnels use this setting. App updates have a separate proxy under **About**.
- **AI request timeout:** defaults to 1800 seconds (minimum 30). Raise it only when first-token or connection tests genuinely time out; local models thinking for a long time may need 14400 seconds (4 hours).
- **WebFetch preflight:** skips the upstream domain preflight by default to avoid false failures on third-party providers or restricted networks. Turn this off only if you explicitly need the upstream preflight.
- **WebSearch:** defaults to **Auto** — native search for Claude models, falling back to Tavily or Brave. You can pin Claude, Tavily, or Brave (the latter two require your own API key and **Save**), or turn search off.

## Data & Storage

Manage the location of the single data root and run storage migration (same root rules as **General → Data retention and storage**). It offers a wizard to preview the target directory, copy and verify data, and restart into the new location. If `CLAUDE_CONFIG_DIR` pins the data root, the page explains that an environment variable controls it. Close other instances using the same data root and back up important data before migrating. Retention cleanup (days to keep session history) stays under **General**.

## Voice Input

Turn speech into text locally on this computer. Optional **AI correction** uses your own model to fix misheard technical terms; correction sends text only, never audio.

- **Microphone:** pick an input device and test levels. The page warns when no microphone is available or permission is denied.
- **Transcription test:** record a short clip and inspect the transcript to verify the model and microphone.
- If model downloads or initial setup stall, check **Settings → Network** for proxy settings.

## Remote hosts

Connect to EchoFlow AgentMates on another computer, or share this computer with another desktop app:

- **Switch host:** switch between **This computer** and saved remote hosts, and rename or delete entries. After switching to a remote host, the window shows its workspace with **Manage hosts** and **Return to this computer** in the top bar.
- **Pairing link:** paste `https://<host>/remote#pair=…` from the remote host to request pairing, then approve the device on the host's **Mobile connection** page. Paired credentials last 30 days.
- **Paired device permissions** (visible when **This computer** is active): toggle **Sign in to a provider**, **Restart messaging services**, and **Sync extensions** per device. These grants live in memory; **grant access again after the host service stops**.
- Full steps for sync, remote sign-in, messaging status, and troubleshooting are in [Remote hosts](./remote-hosts.md).

## Browser Use

Allow built-in Claude and Antigravity to open pages, read content, click, and type, and let you take over a tab in chat.

- Turning on **Allow browser use** shows a consent dialog explaining that page text and screenshots are sent to the active model. Turning it off stops current browser actions immediately.
- **Target browser** switches between the built-in browser and system Chrome/Chromium, based on what this computer actually has available. On a headless Linux host without a graphical desktop, system Chromium runs headless in the background.
- Paired remote devices can view and take over browser frames in a remote workspace, but enabling Browser Use or changing the target browser works only **on the local computer**.

## Phone connection

Open Settings → Phone connection to continue the same session in the phone app or a browser. Use a direct LAN connection on the same Wi-Fi, or choose Cloudflare Quick connection or Fixed domain while away. Connections are off by default and must be enabled; remote connections also require approving the phone's pairing request on the computer. See [Phone (H5) and IM](./remote.md) for the steps.

## IM Adapters

Talk to Claude from WeChat, DingTalk, WhatsApp, Telegram, Feishu, WeCom, QQ, or Slack, and manage paired users. See [Phone (H5) and IM](./remote.md) and [IM integrations](../im/index.md).

## Terminal

A real host shell embedded in the app, for installing plugins, skills, MCP servers, and anything else that needs a command line. The desktop app bundles `agentmates`, so anywhere the docs say `claude <args>` you can run `agentmates <args>`.

On Windows you can also choose the startup shell (system default, PowerShell 7, Windows PowerShell, Command Prompt, or a custom executable) and set a Bash path — used when a tool calls Unix commands like `grep` or `sed`, usually pointing at Git Bash.

## MCP

External tools and data sources. STDIO, Streamable HTTP, and SSE transports are supported, and the scopes match the CLI:

- **Local** — only for you, but bound to one project.
- **Project** — written to the project's `.mcp.json` and shared with the team.
- **User** — written to your global config, active in every project.

The three numbers at the top are total servers, currently connected, and needs attention. STDIO commands run directly on your machine, so runtimes like Node, Python, and Bun must be installed and on your `PATH`.

## Agents

Browse installed agents and create your own. See [Subagents](./agents.md).

## Skills

Every skill available on this machine, grouped by source, with the prose and source files readable in place. See [Skills and the Skills Market](./skills.md).

## Memory

View and edit the Markdown memory files Claude keeps per project. Pick a project on the left, a file in the middle, then edit or preview the rendered output. The files live in `<data-root>/projects/<project>/memory/` and are loaded by the CLI at runtime. See [Environment Variables](../cli/env.md#local-runtime-and-privacy) for the data root location.

`/memory` in any session jumps straight here. For how memory is written and recalled, see [Memory system](../internals/memory.md).

## Plugins

A plugin bundles skills, agents, hooks, and MCP servers together. This tab shows installed plugins, their health, and what capabilities each one exposes, with enable, disable, update, and uninstall — including multi-select for bulk operations.

After enabling or disabling anything, click **Apply changes** to push the change into the running runtime.

## Pets

A little robot floating on your desktop. Off by default. See [Desktop pet](./pets.md).

## Computer Use

Let Claude read the screen, click, and type. Enable it, confirm the global consent, and satisfy the OS permission checks; setup steps vary by platform. See [Computer Use](./computer-use.md).

## Trace

Lists model API call traces across sessions: call counts, failures, timing breakdown (model time, tool time, wall time), models used, and per-call request, response, and status. Open an entry to inspect slow or failed calls. Use the filters and delete controls at the top to clean up old records. This cross-session list works together with **Settings → General → Agent Trace**, which controls whether raw request payloads are recorded.

## Token usage

![Settings → Token usage: the default EchoFlow AgentMates profile before any usage is recorded](../../images/app/en/settings-usage.webp)

The screenshot uses example conversation records with zero token usage; no online model was run.

A usage dashboard computed from the Claude Code session records on this machine. Everything is calculated locally and nothing is uploaded.

- At the top: your avatar, name and project link, with the lifetime token total beside them. English counts in k / M / B, Chinese in 万 and 亿; hover a number for the exact value and the other notation (24.1B = 241 亿).
- Below: the last 90 days as one column per day, stacked by model on a zero baseline, so height is that day's tokens. A color belongs to a model (the four biggest models get one each; the rest share a gray "Other models"), and the peak day is labelled. Point at a day for its total and what each model spent (models in the gray are named one by one, with any past three summed into one row); click it to open a card with how it compares to the peak and the average day, its rank, the model mix, and its sessions, messages and tool calls. Click the day again, the × or press Esc to close it. Then the longest task, current and longest streak, and cache hit rate.
- A heatmap with daily, weekly, and cumulative views. Hover a day for its sessions and tokens.
- Model details list each model's share, tokens, and estimated cost. Estimated cost excludes models with no known price, and the UI says how many were skipped. The most-used skills and connectors come last.
- **Share image** at the top right turns this into a PNG in portrait, square, or wide. The image follows the current theme unless you pick another, and the avatar and name, model details, and project link can each be switched off. Estimated cost stays off the image unless you turn it on. The image is drawn on this machine; copy it to the clipboard or save it.

## Diagnostics

Where to go when something breaks. Logs server and CLI startup, provider, and session runtime errors.

- Across the top: log size, event count, warnings in the last 24 hours, retention policy.
- **Recent events** lists the actual errors, each with an event ID you can copy on its own.
- **Export Bundle** / **Copy error summary** / **Copy issue report** — use the latter two when filing an issue; they're already formatted.
- **Doctor** — checks user and current-project configuration state, read-only, returning a healthy / not configured / missing / invalid list. `/doctor` in a session opens it directly.
- **Reset safe UI state** — clears only regenerable interface keys like open tabs, theme, and zoom. Chat history, model config, skills, MCP, IM, and OAuth are always protected and never touched.
- **Local index** — status and size of the derived SQLite index, with a rebuild button. Rebuilding only affects the index; source conversations are never deleted.

:::info
Issue reports and exported bundles are redacted on a best-effort basis — chat contents, file contents, full environment variables, and API keys are omitted. Still give them a read before sharing, in case an internal hostname, username, or path slipped through.
:::

## About

Version, changelog, GitHub repo, feedback link.

**App Updates** checks GitHub Releases, downloads, and restarts to install. Updates use their own proxy setting, separate from the model and tool proxy in **Settings → Network** — if updates stall on a corporate network, configure the advanced update proxy here.
