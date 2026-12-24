---
title: 未实现功能清单与并行派单指南
nav_title: 未实现清单
description: 核对最新 main 后仍未实现的产品功能、安全契约缺口、代码入口、验收标准与并行分派边界。
order: 12
---

# 未实现功能清单与并行派单指南

核对基线：`origin/main` `1ec329ca`。本文只列**代码中确认尚未实现或行为与契约不一致**的条目。目标是建设 EchoFlow 自己完整、可靠、易用的产品能力，**不以复刻或追平任何外部项目为完成标准**。仓库已有的排期与模块契约见 [v0.9.0 模块重构计划](v0.9.0-plan.md)（任务编号 T01～T12、模块代号 AG/SS/CH/PV/TM/GT/BR/IX/RH/MB/IM/EX/UI/DA）和[上游学习与后续功能台账](upstream-learning-ledger.md)。这些材料用于发现问题、理解用户场景和建立研究假设，不能直接当实现规格或验收结论；落地前必须按 EchoFlow 当前代码和用户需求重新设计。台账部分条目较旧，例如 Fable 5.2 已进入 `desktop/src/constants/modelCatalog.ts`，不能再按台账写“未添加模型”。

## 一、给其他代理的通用执行规则

1. 从最新 `origin/main` 拉功能分支，命名用 `feat/<模块>-<简述>` 或 `fix/<模块>-<简述>`（禁止 `codex/` 前缀），提交用 Conventional Commit。
2. **同一文件同一时刻只交给一名写入者**。下表「独占文件范围」是并行派单边界；跨任务共享文件（`conversationService.ts`、`sessionService.ts`、`ws/handler.ts`、`ws/events.ts`、`chatStore.ts`、`ChatInput.tsx`、`AppShell.tsx`、`Sidebar.tsx`、`serverRuntime.ts`、`router.ts`、Electron `main.ts`/IPC/preload）由单一集成负责人按批次合入，子任务用补丁或各自模块文件交付。
3. 新增或修改可执行代码必须带同 PR 回归测试（服务端 `src/server/**`、桌面 `desktop/src/**`、适配器 `adapters/**` 分别核对覆盖率规则）。测试用临时 `HOME`/`CLAUDE_CONFIG_DIR`、假凭据与回环/mock transport，不碰真实用户状态、不消耗真实模型额度（live 测试须单独授权）。
4. 桌面 UI 改动前先读 `DESIGN.md`，复用 `@/components/ui/` 现有组件（如 `SearchField` 已内置 `onNavigate`），补齐五语言词条（en、zh、zh-TW 及现有其余语言文件），验六主题与键盘可达性。
5. 修改 `docs/` 或 `site/` 先读 `docs/_internal/site-maintenance.md`，公开文档同步 `docs/en/` 镜像和 `site/src/content/docNavigation.js`；内部文档登记到 `docs/_internal/README.md`，公开页禁止链接 `_internal`。
6. **只学习功能和问题，禁止照抄实现**。外部项目仅用于研究用户场景、公开行为、失败案例和潜在风险。禁止复制或移植其源码、测试、补丁、界面文案、资源及配置模板，禁止把外部代码翻译、改名后当作独立实现。实施代理应先从 EchoFlow 的真实入口、数据模型、安全边界和用户工作流形成设计，再在本仓模块内独立实现并编写自己的回归测试。
7. **完成标准必须高于参照实现**。每个任务至少同时交付正常路径、异常路径、取消、重试、重启恢复和向后兼容；涉及跨端时还要验证断线、重连、迟到响应、并发操作和资源释放。不能只复现外部项目的界面或 happy path，不能用“上游也是这样”解释缺陷或省略边界。
8. **更强、更全要有可核验证据**。安全任务给出完整权限矩阵和越权反例；远程与媒体任务覆盖弱网、超时、大文件、重复请求、进程退出和敏感信息保护；界面任务复用统一组件，覆盖键盘、触屏、窄屏、五语言和可达性；部署任务覆盖全新安装、重复执行、升级、回滚、健康检查和日志诊断。测试应证明 EchoFlow 的实际行为，不得照抄外部项目断言来迎合实现。
9. 开发前先写一页以内设计说明，列清目标用户、完整工作流、EchoFlow 现状、接口与权限、失败恢复、兼容策略和验收矩阵。发现外部方案存在局限时直接提出并实现更合理的方案；涉及产品规则变化的项目单列决策，不擅自放宽安全边界。

## 二、可立即并行派单的任务包

下面 P0～P2 各包之间**文件范围基本不重叠**，可同时分给不同代理。每包末尾的「前置/冲突」标出必须协调的点。

### P0-1 修复「@ 引用会话」越权发消息（安全/契约缺陷）

- **证据**：`src/server/services/sessionReferenceContext.ts` 第 41 行提示词明确写 “Reading a reference does not authorize sending it a message or starting it.”；但 `src/server/services/sessionCollaborationService.ts` 的 `accessibleSessionIds()`（约 638 行）把 `referencedSessionIds` 放进可达集合，`authorizeTarget()`（约 671 行）读写共用该集合，`send()`（约 839 行）只调 `authorizeTarget`，因此模型可对用户仅 `@` 引用的会话发消息甚至启动它。
- **要做什么**：把会话可达范围拆成「可读集合」和「可写/可启动集合」。可读集合 = 同组成员 ∪ 用户引用会话 ∪ 已有消息往来的对端；可写集合 = 同组成员 ∪ 已有消息往来的对端（不含仅引用会话）。`read`、`status`/`wait` 用读权限；`send` 及 `create`/分派启动路径检查写权限。若团队对「@ 后允许回复」有产品决策，应改提示词与文档保持一致，不能代码和提示词各说一套。
- **独占文件范围**：`src/server/services/sessionCollaborationService.ts`、`sessionCollaborationService.test.ts`、`sessionCollaborationHost.ts`（如需）、`src/server/api/sessionCollaboration.test.ts`。
- **验收**：用户 `@` 会话 B 后，会话 A 可 `ReadSession` B，但 `SendSessionMessage` 到 B 返回 403 `FORBIDDEN`；同组成员与已有往来的会话仍能正常收发。建立 `read/status/wait/send/create/stop` 的完整权限矩阵，覆盖侧聊、子会话、撤销引用、历史授权、未知会话和跨主机同名 ID，确保任何入口都不能借读权限获得写能力。

### P0-2 独立无头 Linux Server：CLI 配对与公网网关启动闭环

- **证据**：`PublicAccessServer`（`src/server/publicAccess.ts`）只在 `serverRuntime.ts` 创建，默认未启用；`control()`（第 405～433 行）要求 `isLocalAccessAuthorized` 本机凭据，`enable` 才监听网关、`pairing` 才生成 5 分钟配对码。CLI 现有的 `server` 子命令在 `src/main.tsx:4066` 且包在 `feature('DIRECT_CONNECT')` 里（默认未开），启动的是另一套 `server/server.js` 会话服务，**不会启动 EchoFlow 的 `serverRuntime` + `PublicAccessServer`**，也没有 `server pair` / `token create|revoke` / `--public-url`。仓库无 `deploy/` 目录。
- **要做什么**（建议拆成两个串行小任务，本包先做 ①）：
  1. 新增无头服务入口（如 `src/server/standalone.ts` 或独立 CLI 子命令 `remote-server start/status/pair`）：复用 `serverRuntime` 启动完整服务；支持 `--port`、`--host`、`--public-url`（强制 HTTPS）、数据目录隔离；本机用受限 Unix socket 或本地控制文件凭据调用 `publicAccess.control('enable')` 与 `control('pairing')`，输出桌面「远程主机 → 添加主机」可直接粘贴的 `https://<域名>/remote#pair=...` 链接（格式见 `docs/desktop/remote-hosts.md`）。
  2. 校验非桌面环境下 `remoteHost` 协议所需依赖（凭据存储、代理、IM sidecar 缺失时的降级），保证无 Electron 也能完成配对、鉴权、会话读写。
- **独占文件范围**：新增 `src/server/standalone*.ts` 与测试；尽量不改 `src/main.tsx`（若必须加子命令，由集成负责人统一加一行路由）。
- **验收**：在无显示器的 Linux 环境一条命令启动服务并输出 `https://.../remote#pair=` 链接；桌面端粘贴该链接完成配对、看到远端会话；配对码 5 分钟过期、撤销后令牌失效。补齐重复启动、端口冲突、配置错误、进程异常退出、服务重启、Ctrl+C、令牌轮换、旧客户端能力降级和结构化日志，确保失败信息可直接指导修复；离线回环测试覆盖，不接真实公网。

### P0-3 独立无头 Server 部署产物：Docker / Compose / install.sh / systemd / 反代模板

- **前置**：依赖 P0-2 的启动入口和配对命令约定（可先按约定接口写脚本与配置模板，最后联调）。与 P0-2 文件不冲突，可并行起步。
- **要做什么**：新建 `deploy/`（`Dockerfile`、`docker-compose.yml` 示例、`.env.example`、`install.sh`、`systemd/echoflow-server.service`、`caddy/Caddyfile.example`、`nginx/echoflow.conf.example`）。要求非 root 运行、固定数据卷、只暴露反向代理端口；网关自身只绑 `127.0.0.1`（默认 `17463`），由 Caddy/Nginx 终止 TLS 并转发 WebSocket（注意网关 16 MB 请求体上限、主端口同步接口 2 MB 上限，反代 `client_max_body_size` 匹配）。提供配套文档 `docs/desktop/remote-hosts.md` 与英文镜像更新（文档改动与其他 docs 任务错开）。
- **验收**：`docker compose config` 校验通过；shell 脚本 `bash -n` 通过；在本地容器或回环环境验证 HTTPS 反代 → 配对 → WebSocket 建连。安装脚本重复执行不破坏数据，提供健康检查、升级备份、失败回滚、最小权限、只读根文件系统可行性和 secrets 注入方式，不用把令牌写进镜像或命令行历史。

### P1-1 远程主机无头 OAuth 手动粘贴回调兜底 + 服务商设置页入口

- **证据**：`src/server/services/remoteHostLogin.ts` 只起本机临时回环监听（OpenAI 固定 `1455`，其他随机端口），生成 `authorizeUrl` 后轮询等待；无 `code#state` 或回调 URL 手动提交接口。桌面入口只在「管理主机 → 登录模型服务」，不在 `ProviderSettings`。
- **要做什么**：
  - 服务端在远程登录会话状态中支持 `submitCallback({ sessionId, input })`（解析完整回调 URL 或 `code#state`，严格校验 `state`、一次性消费、TTL 过期拒绝、错误脱敏），并开放给远程已授权 scope（核对 `remoteBrowserPolicy.ts` 与 `publicAccess.ts` 白名单）。
  - 桌面登录弹窗增加「复制授权链接」和「粘贴回调链接 / 授权码」输入框；在 `ProviderSettings` 增加「在远程主机上登录」入口。
  - 如果无头服务器没有浏览器，提供用 SSH 本地端口转发 `ssh -L 1455:127.0.0.1:1455 ...` 完成回环的说明文案。
- **独占文件范围**：`src/server/services/remoteHostLogin.ts` 及测试、`src/server/api/remoteHost.ts` 及测试、`src/server/remoteBrowserPolicy.ts`、桌面远程主机管理弹窗组件、`ProviderSettings` 对应分区、五语言 i18n 文件（i18n 合并由桌面负责人收口）。
- **验收**：在模拟远端只拿到 URL、收不到回环回调的情况下，手动粘贴完整回调 URL 与 `code#state` 都能登录成功；错误 `state`、重放、过期均拒绝；`remoteHostLogin.test.ts` 覆盖。支持同时发起多个服务商登录而互不串号，取消和超时会释放监听端口与临时状态，敏感参数不进入日志、剪贴板提示和错误上报；界面明确区分等待授权、等待粘贴、已完成与可重试失败。

### P1-2 远程主机配置同步扩展与远程 IM 受限管理

- **证据**：`src/server/services/remoteHostSync.ts` 技能含脚本/额外文件时直接不支持；MCP 同步拒绝 `env`/`headersHelper`；服务商只收公网 HTTPS API Key。`src/server/services/remoteHostIm.ts` 依赖桌面 sidecar IPC；`/api/adapters` 不在 `publicAccess.ts` 的公共网关白名单，远程改不了 IM 配置。MCP 预检为内部调用，无公开 `/api/mcp/preflight`。
- **要做什么**（按子项独立认领，彼此不要同时改 `remoteHostSync.ts`）：
  - 2a. 技能目录同步：用户明确勾选确认后打包目录（限制总大小、文件数，拒绝符号链接逃逸与路径穿越），在远端安全解压，冲突时预览并保留远端旧版本可回滚。
  - 2b. MCP 白名单与预检：允许声明过的安全 `env` 键（敏感值加密或走凭据存储，不明文落盘），提供受限的 MCP 连接预检接口；同步模型 API 格式、权限模式与推理强度选项。
  - 2c. 独立 Server 的远程 IM 管理：定义最小权限 scope 的远程 IM 只读状态查询与受限启停/配置接口，纳入公共网关白名单与审计日志；无桌面 sidecar 时用进程内 adapter 运行时。
- **验收**：技能含脚本同步后远端可执行且哈希一致；含 `env` 的 MCP 同步不明文泄露密钥；未授权 scope 调用 IM 修改返回 403。每项同步提供变更预览、冲突处理、部分失败续传、幂等重试、版本回滚和撤销后的资源清理；跨平台路径、文件名大小写、重复条目、超大目录和损坏压缩包均有明确结果。

### P1-3 远程浏览器外部 CDP 接入与远程浏览器设置授权

- **证据**：`src/server/api/sessionWorkspaceBrowser.ts`（第 83 行 `if (!local || url.pathname !== '/api/browser-use' ...)`）使远程端修改 Browser Use 开关返回 403；`sessionWorkspaceBrowser.ts` 在 `publicAccess.ts` 中固定 `local: false`。仓库不支持连接外部 Chrome CDP 地址（无 `CC_HAHA_CHROME_CDP_URL` 类配置）、无独立 Live View 弹窗与断线重连遮罩（现有画面走 `/api/sessions/:id/workspace/browser` 帧流接管，可正常用）。
- **要做什么**：支持配置外部 CDP WebSocket 地址（仅允许用户显式添加的地址，校验版本探测响应，防止 SSRF 打内网元数据接口），在远程浏览器设置中增加「连接外部 Chrome (CDP)」；明确哪些浏览器设置允许远程会话所有者修改（按设备 grant 校验，不能简单把 `local` 改成 `true`）；浏览器画面增加独立弹出窗口视图与断流遮罩。
- **注意**：远程 Computer Use 桌面 GUI 输入被公共网关明确禁止，属安全边界，**不要**顺带放开。连接生命周期必须可观察，断开、浏览器崩溃、版本不兼容、标签关闭和权限撤销均应释放 CDP 会话与订阅；画面断流后禁止继续发送操作。
- **独占文件范围**：`src/server/api/sessionWorkspaceBrowser.ts` 及测试、`src/server/services/browserSessions.ts` 相关部分、桌面 Browser Use 设置面板与 Live View 组件。

### P1-4 隧道重建后手机自动找回新地址（Quick Tunnel 地址迁移）

- **证据**：`upstream-learning-ledger.md` 与 `v0.9.0-plan.md`（MB-1）均列为待办：Quick Tunnel / cloudflared 重建换域名后，手机端必须重新扫码；目前没有按已配对主机身份找回新地址的通道。
- **要做什么**：复用 `desktop/electron/services/cloudflareTunnel.ts`、`src/server/publicAccess.ts` 和 `mobile/src/core/hostLink.ts` / `HostLink`，实现「按已配对设备凭据拉取该主机最新公网地址」的受认证查询端点 + 手机端串行更新（防旧地址回滚、防劫持到非本机：用已配对令牌做质询验证），桌面重启隧道保持旧隧道 id 幂等恢复。改完同步更新 `docs/desktop/remote.md` 中「隧道重建需重新扫码」的描述。
- **验收**：模拟隧道域名变更后，已配对手机无需重新扫码即可恢复连接；未持有设备令牌者查询不到新地址；旧推送与迟到地址更新不覆盖新地址。覆盖桌面休眠、手机换网、后台回前台、多主机、连续两次换域名、旧域名被第三方接管和长期离线，提供自动恢复进度与最终需要人工重配的明确状态。

### P1-5 微信高级媒体、语音与通道状态面板

- **证据**：`adapters/wechat/` 无 `/send <路径>`、无 `/transcode`（无 FFmpeg/`WECHAT_FFMPEG_PATH` 配置，视频直接当文件发）、无 `/voice` `/speak` 语音合成回复；视频在 `media.ts` 只按普通文件下载，无抽帧/语音转写分析。`desktop/src/pages/AdapterSettings.tsx` 只有扫码绑定/解绑状态卡，没有通道实时状态（在线/重连中/认证失效/最近收发时间）与「重新连接」按钮（后端目前只有 `/channel` 文本查询）。另外 `IM-1` 项目范围提示（区分真空列表、全部过滤、部分过滤、同名歧义、非法路径）在 `project-selection-router.ts` / `session-selection.ts` 待补齐。
- **建议拆 3 个互不冲突的子任务**：
  - 5a. `/send` 出站文件命令 + `/transcode`（复用 `outbound.ts` 的 `loadWechatUpload`，可选 FFmpeg 转码；转码失败保留原文件发送并提示，不阻断）。文件：`adapters/wechat/commands.ts`（按实际命令文件）、`outbound.ts` 及测试。
  - 5b. 微信通道状态面板 + 「重新连接」按钮：adapter 暴露结构化 `getChannelStatus()` / `reconnectChannel()`，服务端加桌面本地接口（注意 `/api/adapters` 仍不放进公共网关），桌面 `AdapterSettings.tsx` 加状态卡片。文件：`adapters/wechat/runtime.ts`（状态查询部分）、`src/server/api/` 适配器状态路由、`AdapterSettings.tsx`。
  - 5c. 视频分析（FFmpeg/ffprobe 抽帧 + 复用 `src/server/services/voice/` 语音识别 STT 提取音轨文字）与 `/voice`/`/speak` TTS（需先做跨平台 TTS 选型说明，不能照搬上游仅 Windows `System.Speech` 的实现）。
- **验收**：`/send` 发送超限/不存在路径有明确错误且不泄露本地路径；`/transcode` 无 FFmpeg 时优雅降级；通道状态在断网/重连/认证失效间切换正确；五语言 UI 与 adapter 离线测试通过。补齐上传进度、取消、超时、重复消息去重、部分投递查询、重启恢复、临时文件清理和可取消转码；长视频按预算抽帧和分段转写，失败不得阻塞普通文字对话。

### P2-1 模型选择器纯键盘导航

- **证据**：`desktop/src/components/controls/ModelSelector.tsx` 第 934 行 `<SearchField>` 未传 `onNavigate`；而共享组件 `desktop/src/components/ui/SearchField.tsx` 已内置 `onNavigate?: (direction: 'up' | 'down') => void`、`controlsId`、`activeDescendantId`（combobox 模式）。`3428d624` 大改过 `ModelSelector.tsx`，基线已含新代码，但键盘导航仍缺。
- **要做什么**：接入 `SearchField` 的 `onNavigate` 与 `activeDescendantId`：搜索框内按 `↓` 高亮第一个可选项，`↑/↓` 循环或边界停留移动高亮并滚入可视区，`Enter` 选中当前高亮项并关闭弹窗、焦点回到触发按钮；输入新搜索词时重置高亮；不改变鼠标悬停行为。桌面展开的分组/服务商项也要纳入扁平键盘索引。
- **独占文件范围**：`desktop/src/components/controls/ModelSelector.tsx`、`ModelSelector.test.tsx`。
- **验收**：不碰鼠标完成「打开选择器 → 输入 deep → ↓↓ → Enter 选中并关闭」，Esc 关闭且焦点归还；组件测试与无障碍属性断言通过。覆盖空结果、长列表、分组、禁用模型、输入法组合键、Home/End、触屏和屏幕阅读器状态播报；选择后同步显示模型能力、来源和不可用原因。

### P2-2 Fable 5.2 服务端计量与知识截止日期补齐

- **证据**：`desktop/src/constants/modelCatalog.ts` 已有 `claude-fable-5-2`（Fable 5.2），但 `src/utils/usageAccounting.ts` 第 127 行计费表只有 `claude-fable-5-1`（`COST_FABLE_51`）和 `claude-fable-5`，`src/constants/prompts.ts` 的 fable 别名仍指 `claude-fable-5-1`、知识截止日期判断（约 738 行）也只认 `claude-fable-5-1`。
- **要做什么**：先核对 Anthropic 官方 Fable 5.2 定价、1M 上下文/128K 输出与知识截止日期事实（无官方来源前价格不得瞎填，可先用与 5.1 相同的已声明费率并注释来源），把 `claude-fable-5-2` 加进 `usageAccounting.ts` 费率表与模型别名映射（保留 `claude-fable-5-1` 显式 ID 不变）；检查 `prompts.ts` 默认 fable 别名是否应指向 5.2。
- **独占文件范围**：`src/utils/usageAccounting.ts` 及测试、`src/constants/prompts.ts` 相关行。
- **验收**：发送 `claude-fable-5-2` 的用量记录能计入正确费率而非 0 或未知模型；`claude-fable-5-1` 旧账单结果不变。覆盖别名、提供商前缀、大小写、缓存历史记录与价格缺失降级，未知模型不能被静默计成零成本。

### P2-3 服务商预设扩展（OpenRouter 等）

- **证据**：`src/server/config/providerPresets.json` 现有 Claude Official、EchoFlow SiHub、DeepSeek、Zhipu GLM、Kimi、MiniMax、OpenCode Go、LM Studio、Ollama、Custom 等，没有 OpenRouter 内置预设（用户目前能用 Custom 接入）。
- **要做什么**：产品确认后新增 OpenRouter 预设（HTTPS `https://openrouter.ai/api/v1`、API Key 鉴权、模型列表拉取与合理默认模型、推理强度映射）。注意 `v0.9.0-plan.md` 把「第三方预设及默认设置」列为产品待决策项，动手前确认产品同意，不要顺带加个人品牌或赞助配置。
- **独占文件范围**：`src/server/config/providerPresets.json`、`desktop/src/config/providerPresets.test.ts`、相关模型/推理配置测试。

### P2-4 其余已在 v0.9.0 计划中登记、但尚未闭环的大块能力

这些在 `docs/_internal/v0.9.0-plan.md` 有研究记录和初步契约，代码里只有部分基础，尚未全部完成。派单时把对应小节和下面的最新状态作为**研究材料**发给代理，代理仍需按本文通用规则重新确认 EchoFlow 的产品行为、完整边界和验收矩阵，不能机械执行外部项目的功能列表：

每项完成后还应回答“相比研究对象多解决了什么问题”，并把答案落实为可观察行为和测试，例如更清晰的权限提示、更快的断线恢复、更完整的跨端状态、更好的错误恢复或更低的资源占用，不能只写宣传性结论。

| 模块（计划代号） | 最新代码里已具备 | 仍未实现/未闭环的部分 | 计划位置 |
| --- | --- | --- | --- |
| Antigravity 工作台（AG-3） | ACP 文本、思考、工具、审批、停止、基础只读引用 | 附件图片原生协商、延迟技能、ACP 提问（elicitation）、执行中排队引导、侧聊（`sideChatRegistry` 尚未完整接入 ACP 分派 `SS-3`）、独立 Fork 身份、写前写后文件快照与恢复 | `v0.9.0-plan.md` 的 `AG`、`SS-3` |
| 团队与 Native Swarm（TM-1～3） | 单成员监督、暂停/部分恢复/勾选改模入口、消息唤醒 | 锁续期失败停写与重获锁先查回执（TM-2）、Native Swarm 事件映射到工作台与 Workflow 历史重建、队长信箱完整边界（TM-3） | `v0.9.0-plan.md` 的 `TM` |
| Git/PR/CI 工作台（GT-2～3） | 会话/工作区/分支 Diff 审查、工作树识别 | 只读 PR/CI 状态合并查询与切分支/git init 失效（部分已做需按测试核对）、提交前与部分 Diff 完整性标注、跨端 PR 状态展示验收 | `v0.9.0-plan.md` 的 `GT` |
| Browser Use 双驱动与回放（BR-2～3） | 内置 webview 标签归属、远端帧流接管 | ACP 恢复会话重建 Browser Use 桥接、系统浏览器驱动、光标轨迹/小窗/关键帧回放跨端展示（BR-3） | `v0.9.0-plan.md` 的 `BR` |
| 工作台体验与主题扩展（UI-1～3） | 草稿优化服务（`promptOptimizeService.ts` 已存在）、六主题、插件市场 | 草稿优化绑定主机/会话/代次与撤回的前端接线核对、按标题导出 Markdown、Memory 磁盘变更后刷新正文（`MemorySettings.tsx` 重选同文件不重读）、自定义主题工坊（ThemeDiy）与自然语言改主题、开机隐藏/完成音/侧栏换边等细节验收 | `v0.9.0-plan.md` 的 `UI` |
| 手机跨端与应用内更新（MB-2～3） | 手机审批、编辑预算、增量补收、P2P 基础 | 手机端 AGY 技能/输入优化/Workflow/Git/浏览器完整展示（MB-2）、Android 应用内 APK 更新清单与同签名续传校验（MB-3） | `v0.9.0-plan.md` 的 `MB` |
| 插件与连接器统一入口（EX-1～2） | `connectorService`、扩展市场、`pluginStore` | `mcp.json` 逐项预览导入（冲突/无效/新增）与取消后部分注册回滚（EX-2）、逐工具禁用与首轮技能发现核对 | `v0.9.0-plan.md` 的 `EX` |
| 原生安装与发布验收（DA-2、T10～T12） | NSIS 回环更新、冷恢复、迁移事务 | Windows ARM64 停写清单与原生验证、v0.7.7 → 0.9.0 六平台真实安装包直升、签名/公证与线上更新源验收 | `v0.9.0-plan.md` 的 `DA`、`FIX-13` |

## 三、需要产品决策后再派单的项（不要直接派代理改）

1. **远程 `grants` 是否持久化**：目前远程主机的三项授权（文件/设置/控制类 grants）只存内存、重启清零，UI 与文档均明示如此。若要持久化属产品契约变更，须先决定。
2. **桌面切到远程时是否停掉本地后台服务**：当前 `RemoteHostManager.select` 只关本地浏览器窗口、保留本地 server 运行。若要「切远程后本机无任务则停本地服务」需明确产品语义（避免打断本机后台定时任务）。
3. **局域网 / Tailscale 直连 `http://` 或自定义监听**：远程配对网关目前强制 `https://` 且只绑 `127.0.0.1`，这是安全边界；若要支持局域网直连，应先设计 TLS 证书或受信 overlay 方案，不能简单放开明文 HTTP。
4. **`magpie` 品牌命令集成**：上游有 `magpie cc-haha` CLI 集成，本仓对应 EchoFlow 品牌命名与外部 CLI 兼容范围需维护者确认。
5. **OpenRouter 等第三方内置预设**：见 P2-3，需产品确认第三方默认预设范围。

## 四、并行批次建议（最多同时 6～8 个代理）

- **第一批（完全无共享文件冲突）**：P0-1（协作越权修复）、P0-2（无头 server 入口）、P1-1（远程 OAuth 粘贴回调）、P1-5a（微信 `/send` 与 `/transcode`）、P2-1（模型选择器键盘导航）、P2-2（Fable 5.2 计量补齐）。
- **第二批（等第一批中相关前置完成后并入）**：P0-3（依赖 P0-2 启动约定，可提前并行写 Dockerfile/模板）、P1-2a/b/c（拆给三人但串行合入 `remoteHostSync.ts`）、P1-3（远程 CDP）、P1-4（隧道地址找回）、P1-5b/c（微信状态面板与视频语音）。
- **集成纪律**：所有代理只跑定向测试；`bun install`、全量构建、`check:impact`、提交合并与推送由单一集成负责人串行执行。推送前按起始基线跑 `bun run check:coverage --changed-base <起始提交>`（变更行覆盖率 ≥90%）。
