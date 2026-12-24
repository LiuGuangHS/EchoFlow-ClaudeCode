---
title: WeChat Integration
nav_title: WeChat
description: Scan a QR code in Settings to log in a WeChat bot account, then authorize individual users with a pairing code.
order: 3
---

# WeChat Integration

For people who only want to use WeChat: the whole setup is one QR scan, with no developer platform to register on. The trade-off is that permission approval is text replies rather than tappable buttons, and only private chats are supported.

Besides text, this path also accepts transcribed voice content, images, and file attachments.

## Bind the bot account

1. Open **Settings → IM Adapters** and select the **WeChat** tab.
2. Select **Scan to Bind**.
3. Scan the QR code with WeChat and confirm the login on your phone.
4. Wait for the status to read **WeChat is bound**.

Credentials are written to local configuration and the adapter restarts on its own; no separate save is needed. The tab then offers **Rescan** and **Unbind WeChat account**.

Binding the bot account is not the same as allowing every WeChat contact. Who may use it is decided in the next step.

## Authorize a user

1. Back at the top of the page, under **Pairing**, select **Generate Code**.
2. Send the six-character code to the bound bot in WeChat.
3. Once pairing is confirmed, you can send messages directly.

Codes are valid for 60 minutes, work once, and are invalidated when a new one is generated.

Known WeChat user IDs can instead be entered in **Allowed Users**, separated by commas. That suits a fixed allowlist but is less convenient than pairing.

## Projects and sessions

With **Default Project** set, the first accepted message opens a session in that directory. Without it, the bot lists recent projects; reply with a number, project name, or absolute path.

Later messages in the same chat reuse that session, and the mapping survives a Desktop restart. `/new` picks another project; `/clear` empties the context while keeping the project binding.

## Commands

WeChat has no configurable menu, so the chat box is the only entry point. After pairing, the bot suggests `/help`.

- `/help` or `帮助` — show available commands
- `/status` or `状态` — project, branch, model, run state, and task summary
- `/projects` or `项目列表` — list recent projects again
- `/new` or `新会话` — clear the current binding and choose a project
- `/new <number, project name, or absolute path>` — start directly in that project
- `/clear` or `清空` — clear context, keep the project binding
- `/stop` or `停止` — stop the current generation
- `/sessions [project]`, `/resume <number>`, `/sessions next|prev`, `/cancel` — list and resume past sessions, page, or cancel selection (same as other IM platforms; see the [IM overview](./index.md))

WeChat also has three **delivery and channel commands**, handled before any model call:

- `/channel` — report whether the WeChat channel is online, whether this chat's session is connected, the pending approval count, and the latest delivery batch.
- `/delivery [batch]` — show delivery records; without a batch ID it shows the most recent batch. The report lists counts by state (confirmed / rejected / unknown / prepared / skipped) and which item numbers can be retried. Batch IDs come from `/channel` or `/delivery`.
- `/retry [batch] [item number]` — **resend** items that definitely did not go out (`rejected` or `prepared`) **without calling the model again**. Omit the item number to retry all retryable items in the batch; add a 1-based item number (for example `/retry <batch> 2`) to retry just one.

## Approval and reply behavior

A permission request arrives as text containing a request ID. Reply with one of:

- `/allow <requestId>` — allow once
- `/always <requestId>` — persist the matching approval
- `/deny <requestId>` — deny

When there is **only one pending approval** in the chat, you can also reply with a plain-text shortcut (messages with attachments do not trigger shortcuts):

- `1` (or `y`, `yes`, `allow`) — allow once
- `2` (or `always`, `permanently allow`) — always allow matching requests
- `3` (or `n`, `no`, `deny`) — deny

When **two or more approvals are pending**, number shortcuts are ignored so you do not approve the wrong request. Use the full `/allow <requestId>` commands instead.

Messages are received through long polling and long replies are split into platform-sized messages. A typing indicator is shown while Claude thinks or runs tools. Images enter model input inline; other files are downloaded to a local temporary path. Oversized attachments are reported back in the chat.

## Returning images, files, and videos

Local files referenced in the assistant's reply are sent back to WeChat automatically; no command is needed. The adapter recognizes:

- Markdown images or links (`!` prefix means image; plain links are classified by file type)
- Links starting with `file://`
- A standalone line starting with `MEDIA: ` followed by a path or inline image data

```text
MEDIA: ./output/report.pdf
MEDIA: ./screenshots/result.png
```

Rules and limits:

- Images, regular files, and videos (such as MP4) are supported. Images go as images, videos go as WeChat video messages (not voice bubbles), and other types go as files.
- **Must stay inside the session working directory:** real paths (after resolving symlinks) outside the project folder are refused. Use an absolute path inside the project or a path relative to it.
- **Size limits:** images up to 10 MB (including `data:image/...;base64` inline images); regular files and videos up to 30 MB.
- **Remote URLs are not fetched:** `http://` and `https://` file URLs are never downloaded and re-uploaded (ordinary web links stay in the text body).
- Repeating the same source in one reply sends it only once. Unsupported formats, missing files, or oversized files are marked `skipped`; `/delivery` shows a hint about them.

## Connection state, restarts, and resending

Every reply and permission notice is written to a local delivery journal (under `wechat-delivery/` in EchoFlow AgentMates's internal config directory) before sending to WeChat. The journal is written atomically and keeps the **19 most recent** regular batches, plus any unfinished approval batches across restarts.

- **Marked `unknown` before sending:** Right before calling WeChat's send API, an item is persisted as `unknown` (handed to the channel, no success receipt yet). If the process crashes or restarts, a message that may already have arrived is **never treated as unsent and replayed automatically**.
- **Unknown items are locked:** `/delivery` reports "Missing a valid receipt; check WeChat history. Unknown items are locked." Locked items cannot be blindly resent with `/retry`. Check your WeChat history first, then ask the assistant to restate anything missing.
- **Retry scope:** `/retry` only resends `rejected` (explicitly refused by the API) or `prepared` (never sent) items. An approval batch can be retried only while it is still pending and has no `unknown` items.
- **Attachments are not blindly resumed across restarts:** Attachment files are read and validated from disk at send time. After a restart, if a file was moved, deleted, or now exceeds size or directory limits, that item is marked `skipped` rather than sending stale cached bytes. Ask the assistant to output it again if needed.

## Channel status in Settings

The WeChat tab in Settings shows account binding state with **Scan to Bind / Rescan** and **Unbind** buttons. It does **not** have a live "reconnecting / expired" status card or a standalone **Reconnect** button. To check live channel state, send `/channel` in the paired WeChat chat.

## Unbind

Two levels:

- **Unbind WeChat account** clears the bot credentials and this platform's authorization lists. Binding again means scanning again.
- **Unbind** next to a name under **Paired Users** revokes only that person. They need a fresh pairing code afterwards.

## Development

Packaged Desktop starts the sidecar automatically. Run it by hand only when working from source:

```bash
cd adapters
bun install
bun run wechat
```

Optional overrides:

```bash
export WECHAT_ACCOUNT_ID="..."
export WECHAT_BOT_TOKEN="..."
export WECHAT_BASE_URL="https://ilinkai.weixin.qq.com"
export WECHAT_USER_ID="..."
export ADAPTER_SERVER_URL="ws://127.0.0.1:3456"
```

Normal Desktop use needs none of these; QR binding writes the local configuration.

## Troubleshooting

**Still unauthorized after a successful scan.** That is the expected flow. Scanning only stores bot credentials; the individual user still has to send a pairing code or appear in **Allowed Users**.

**The QR code expired.** Select **Scan to Bind** again. WeChat login QR codes are short-lived.

**The adapter reports a missing WeChat account.** Neither the environment variables nor `wechat.accountId` / `wechat.botToken` in `~/.claude/adapters.json` took effect. Complete QR binding in Settings first.

**No replies.** Confirm Desktop is running, the tab reads **WeChat is bound**, the sender is paired or allowlisted, and `~/.claude/adapters.json` is writable. When running from source, also confirm `ADAPTER_SERVER_URL` points at the running Desktop server.

**Session not restored after a restart.** Verify that `~/.claude/adapter-sessions.json` is writable and that the session still exists in Desktop.

## Source

`index.ts`, `protocol.ts`, and `media.ts` under `adapters/wechat/`, plus `pairing.ts`, `session-store.ts`, `ws-bridge.ts`, and `http-client.ts` under `adapters/common/`.
