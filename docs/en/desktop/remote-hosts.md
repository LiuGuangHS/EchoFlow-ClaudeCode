---
title: Remote hosts
nav_title: Remote hosts
description: Share one computer with another desktop app, pair and switch to its workspace, and sync settings or sign in to model providers.
order: 10
---

# Remote hosts

**Remote hosts** lets one computer's EchoFlow AgentMates desktop app operate EchoFlow AgentMates on another computer. Tasks, files, and commands run on the host computer; the connecting computer displays the remote workspace and forwards your input.

It uses the same remote entry point as **Mobile connection** (a Cloudflare tunnel, a local restricted gateway, and per-device pairing), but it is built for another desktop app rather than a phone browser or mobile app.

## What it can and cannot do

| Capability | Scope |
|---|---|
| Remote workspace | Switch to the host's session interface; tasks, files, and commands run on the host computer |
| Pairing and host list | Save multiple hosts, rename or remove them, and switch between a host and This computer |
| Sync to host | Preview and manually select model providers, skills, MCP servers, and general settings to copy |
| Sign in to model providers | Claude, ChatGPT, Grok, and DeepSeek; tokens are exchanged and stored on the remote host |
| Messaging services | Check remote adapter status and restart messaging services (desktop-managed host server only) |
| Remote browser view | View the host's browser activity inside the remote session and take over clicks and typing |
| Not supported remotely | Editing IM platform settings, toggling Browser Use, sending desktop Computer Use input, or pairing over plain `http://` LAN URLs |

## Prerequisites and network requirements

Install EchoFlow AgentMates desktop on both computers. To make one computer reachable as the **host**, on that computer:

1. Keep it powered on, online, and running EchoFlow AgentMates.
2. Open **Settings → Mobile connection → Remote access** and turn on Cloudflare until the status reads **Connection ready**.
3. Use **Quick Tunnel** for temporary testing or a **Named Tunnel** (your own domain) for a stable address. Whether the computer stays awake during remote work depends on **Settings → General → Prevent sleep**, which is off by default.

Desktop remote pairing only accepts HTTPS links shaped like `https://<host>/remote#pair=<one-time-code>`, served through the local restricted gateway (bound to `127.0.0.1`, port `17463` by default) rather than the main server port (`3456` by default). Use the public URL shown on the Mobile connection page or an HTTPS reverse proxy pointed at the gateway; do not expose the main server port directly or turn a LAN `http://192.168.x.x` address into a pairing link.

## Step 1: Create a pairing link on the host

On the host computer:

1. Open **Settings → Mobile connection** and choose **Remote access**.
2. Confirm Cloudflare shows **Connection ready**.
3. Select **Copy** in the pairing QR area (or copy the full pairing link shown on the page) and send it over a trusted channel. The link looks like `https://<host>/remote#pair=<one-time-code>`.

The pairing code is valid for **5 minutes and can be used only once**. It shares the same pairing material as the QR code. Do not post the link in public chats or issues.

## Step 2: Pair and switch from the other computer

On the client computer (the one connecting in):

1. Open **Settings → Remote hosts** (中文界面为「设置 → 远程主机」).
2. Paste the full `https://…/remote#pair=…` link into **Pairing link** and submit.
3. On the **host computer**, open **Settings → Mobile connection** and click **Approve** on the pending device request. The same person can do both steps.
4. Once paired, the host is saved in your list. Click **Switch** to open its workspace. A top bar provides **Manage hosts** and **Return to this computer**.

After pairing, the device credential lasts **30 days**. When it expires or is revoked on the host, pair again. The credential is encrypted with the operating system's secure storage on the client. On Linux systems that only offer an unencrypted `basic_text` keyring backend, the app refuses to save it and reports that pairing details could not be saved securely.

Pairing does not switch automatically; click Switch yourself. Switching to a remote host does **not** stop a local server that is already running. On a cold start, the local server is not launched when the previously active target was remote and local phone-tunnel auto-start is off.

## Permissions for paired devices

With the host set to **This computer**, open **Settings → Remote hosts** and find **Paired device permissions**. Each paired device has three independent switches:

- **Sign in to a provider** (`login`): allow remote provider sign-in from **Manage hosts**.
- **Restart messaging services** (`im`): allow viewing adapter status and restarting messaging services.
- **Sync extensions** (`extensions`): allow syncing skills and MCP servers. Without it, skills and MCP items show as unavailable to sync.

These three grants live **in memory on the host service**. When the host server stops or restarts, every device's grants reset and must be turned on again. Revoking a device token closes its active connections and aborts its running operations.

## Sync local settings to a remote host

Once connected to a remote host, click **Manage hosts** at the top and find **Sync**:

1. Check the destination host name (the page reminds you to verify the destination before copying).
2. Click **Select** to build a preview, choose the items you want, and click **Sync selected items**.
3. Grant the client device the needed permissions on the **host computer** under **Settings → Remote hosts → Paired device permissions** first. Skills and MCP require **Sync extensions**.

Sync runs only when you trigger it, and entries with the same name on the destination are kept. Item limits:

| Type | What can sync | Skipped or shown as "Sync unavailable for this item" |
|---|---|---|
| Model providers | Third-party providers with an explicit API key and a public `https://` base URL | Official OAuth accounts, Ollama / LM Studio, Magpie, EchoFlow built-in providers, private or loopback URLs, and `http://` URLs |
| Skills | In `~/.claude/skills`: single `SKILL.md` files up to 512 KB, or market skills with `.market-meta.json` (reinstalled from source on the host) | Skill folders containing scripts or extra files; missing **Sync extensions** permission |
| MCP servers | Remote HTTP/SSE with plain `url` only; STDIO with `command` + `args` only (arguments limited to `npx`, `bunx`, or `uvx` plus one package name), with the command present on the host | Configs with `headersHelper` or custom `env` variables; missing command on the host or missing permission |
| General settings | Interface language, output style, message send behavior, thinking toggle, workflow keyword trigger, and auto-question | Default permission mode, effort level, and default working directory are not synced |

Skills with extra files and MCP entries with custom headers or environment variables **cannot be force-synced**; set them up manually on the host. Providers with matching names are treated as conflicts and skipped.

## Sign in to model providers on the remote host

You do not need to copy login tokens from your local machine:

1. On the host computer, turn on **Sign in to a provider** for this device under **Paired device permissions**.
2. On the client, click **Manage hosts** and start sign-in under **Sign in to a provider** for Claude, ChatGPT, Grok, or DeepSeek.
3. Your local browser opens the provider's authorization page. Localhost callback capture on the client (port `1455` for OpenAI, a random port for others) forwards the result to the host, and the **host computer** exchanges and stores the token.

Token exchange uses the host computer's network proxy settings. There is no "copy authorization URL" or manual callback-code input here. If the host network blocks the provider's token endpoint, configure a proxy on the host under **Settings → Network** and retry.

## Remote messaging and browser control

- **Messaging services**: under **Manage hosts → Messaging services**, **View status** and **Restart messaging services** require the `im` permission. They work only when the remote server is managed as a sidecar by the desktop app; a standalone command-line server does not expose these controls. Bind bot accounts and configure project allowlists on the host computer itself.
- **Browser view**: when a remote session uses the browser, the remote workspace shows the browser frame stream and lets you take over clicks, scrolling, keys, text input, and navigation. The Browser Use enable switch and target browser can only be changed on the host computer under **Settings → Browser Use**.
- **Computer Use**: the remote link only exposes global enabled state, grant flags, and the system permission card. It does not accept remote mouse or keyboard actions.

## Troubleshooting

| Message or symptom | Cause and fix |
|---|---|
| Pairing expired or link rejected | Pairing codes last 5 minutes and work once. Copy a fresh pairing link from the host's Mobile connection page and approve it there |
| Offline / check network and host status | Check client connectivity and confirm the host is online with Cloudflare showing Connection ready. A rebuilt Quick Tunnel has a new domain and needs a new link |
| Incompatible host protocol | App versions differ too much. Update both computers to a current release |
| Could not save pairing details securely | The system keyring is unavailable or unencrypted (common on minimal Linux sessions). Configure and unlock GNOME Keyring or KWallet, then retry |
| Skills or MCP show "Sync unavailable for this item" | **Sync extensions** is off on the host, or the item exceeds the sync limits in the table above |
| A paired device suddenly cannot sync or restart messaging | Restarting the host service clears in-memory grants. Turn them back on under **Settings → Remote hosts** on the host |
| Host never receives a pairing approval prompt | Make sure the client pasted the complete `https://…/remote#pair=…` link, and approve on the host's **Mobile connection** page |
| Remote edits to IM or Browser Use settings fail or return 403 | Both settings pages accept changes from the local desktop only. Change them on the host computer itself |

For remote entry security details, see [Phone and IM relay](./remote.md) and [Troubleshoot by symptom](../start/troubleshooting.md).
