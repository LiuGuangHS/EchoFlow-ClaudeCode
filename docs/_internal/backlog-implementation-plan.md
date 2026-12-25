---
title: 未实现功能分析与任务清单
nav_title: 实施规划
description: 基于 origin/main 独立复核的未实现功能优先级、证据、任务拆分与验证矩阵（规划稿，不含实现）。
order: 13
---

# 未实现功能分析与任务清单

核对基线：`origin/main` `e5a3f212`（2026-12-25 同步）。本文只做分析与任务规划，不含实现代码；所有结论都在该基线的真实代码上复核过，**不复用**旧派单指南的结论。

## 一、复核方法与结论可信度

- 逐条打开清单条目对应的源码、调用方与测试，确认"未实现"是否仍成立。
- 清单中有条目已经实现或部分实现，下文标注为「清单偏旧」，避免重复投入。
- 优先级判断依据：安全/数据正确性 > 已有用户可见缺陷 > 可独立交付且验证成本可控 > 需要产品决策或跨端大改。

## 二、清单复核结果（基线 `e5a3f212`）

| 清单条目 | 复核结论 | 证据 |
| --- | --- | --- |
| 会话引用读写权限分离 | **成立，且是安全缺陷** | `src/server/services/sessionCollaborationService.ts:638` 的 `accessibleSessionIds()` 把 `referencedSessionIds` 并入可达集合；`authorizeTarget()`（:671）读写共用；`send()`（:840）只过 `authorizeTarget` |
| Fable 5.2 服务端支持 | **成立** | `desktop/src/constants/modelCatalog.ts:7` 与 `src/server/services/claudeOfficialRuntime.ts:4` 已把 5.2 作为默认 fable；但 `src/utils/modelCost.ts:187` 的 `MODEL_COSTS`、`src/utils/usageAccounting.ts:127` 的 `MODEL_TIERS`、`src/constants/prompts.ts:123` 别名与 `:738` 知识截止日期均无 5.2 |
| 模型选择器完整键盘导航 | **成立** | `desktop/src/components/controls/ModelSelector.tsx:934` 未向 `SearchField` 传 `onNavigate`/`controlsId`/`activeDescendantId`；组件文件内无任何 `ArrowUp`/`ArrowDown`/`keydown` 处理 |
| 未知模型计量降级 | **清单偏旧（已实现）** | `src/utils/usageAccounting.ts:436` `estimateCostUSD` 对未知模型返回 `null`；`src/server/services/sessionService.ts:3718` 用 `hasUnknownModelCost` 标记并随统计输出 |
| `mcp.json` 导入预览 | **清单偏旧（已实现）** | `src/server/api/mcpImport.ts:43` 支持 `preview`/`apply` 并区分 `add`/`conflict`/`invalid`；`desktop/src/pages/mcp/McpImportDialog.tsx` 有逐项勾选、取消与部分成功回读 |
| Memory 外部修改刷新 | **清单偏旧（已实现）** | `MemorySettings.tsx:145` 的 `handleFileOpen` 无条件调 `openFile`，`memoryStore.ts:159` 的 `openFile` 无同路径短路 → 重选同一文件会重读；`handleRefresh`（:124）同样重读 |
| 微信 `/send`、`/transcode`、语音、通道状态面板 | **成立** | `adapters/wechat/` 无任何 `/send`、`/transcode`、`/voice`、`ffmpeg` 命中；`getChannelStatus`/`reconnectChannel` 全仓无命中 |
| 无显示器 Linux 服务入口 / 配对命令 / 部署产物 | **成立** | `src/server/` 无 standalone 入口；`src/main.tsx:4066` 的 `server` 命令在 `feature('DIRECT_CONNECT')` 内且启动的是另一套会话服务；无 `deploy/` 目录 |
| Android 应用内更新 | **清单偏旧（已实现）** | `mobile/src/core/androidUpdateDownload.ts` 已含清单校验（`sha256`）、direct/relay 双源、`identity`/`signature`/`storage`/`installer`/`expired`/`unavailable` 状态与 `no-cache`；`mobile/src/app/android-update.tsx` 有页面 |
| 自定义主题工坊 | **部分实现（后端有、桌面 UI 未接）** | `src/server/services/antigravityThemeDiyBridge.ts` 提供 `ThemeDiy` 工具（inspect/preview/save），`themeSchema.ts` 有 `themeContrast`、导入校验、`themeService.ts` 有 `ThemeService`；但 `desktop/src` 对 `themeDiy` 零命中，`ThemeRuntime.tsx` 只认 `data-custom-theme` |
| IM 项目范围提示 | **部分实现** | `adapters/common/project-selection-router.ts:17` 的 `scopeNotice` 已区分全部被过滤（:27）、非法编号（:28）、部分过滤（:29）、同名歧义（:85）；未覆盖"无项目"与"非法路径" |
| 无头服务器模型登录（手动粘贴回调） | **成立** | `src/server/services/remoteHostLogin.ts` 只有 `createRemoteLogin`（:99），无 `submitCallback`；`code#state`、回调 URL 手动提交全仓无命中 |
| 外部 Chrome CDP 连接 | **成立** | `src/server/services/systemBrowser.ts:113` 的 `createSystemBrowserDriver` 只接受 `executable`/`headless`，走 `--remote-debugging-pipe`（:122），不接受外部 CDP 地址 |
| 独立浏览器实况窗口 / 浏览器操作轨迹与回放 | **成立** | `liveView`/`popout`/`cursorTrack`/`keyframe` 在 `browserSessions.ts` 与 workbench 组件中零命中；`browserSessions.ts:161` 的 `replay` 是地址历史重放，非操作轨迹 |
| 完整技能同步 / 受限 MCP 配置同步 / 远程 MCP 预检 | **成立** | `remoteHostSync.ts:94` 把含脚本的技能包降级为"手动设置"；`:28` 明确 headers/代理凭据不传、`:53` 拒绝自由命令行；`preflight` 在 `src/server/api/mcp.ts` 与 `router.ts` 零命中 |
| 手机自动找回主机新地址 | **成立** | `mobile/src/core/hostLink.ts` 的 `Tunnel` 是 P2P 通道（:79、:163），无按已配对设备凭据查询新公网地址的端点；`cloudflareTunnel.ts` 有 `startCloudflareTunnel`（:194）但无地址迁移通知 |
| 远程主机入口整合 | **成立** | `shareThisMachine`/`pairingLink`/`qrCode`/`publicUrl` 在桌面远程主机页零命中 |
| 模型能力与不可用原因展示 | **成立** | `unavailableReason`/`disabledReason`/`capability` 在 `ModelSelector.tsx` 与 `types/settings.ts` 零命中；模型行只渲染 `name`/`description`/`badge` |
| OpenRouter 等服务商预设 | **成立，但需产品决策** | `src/server/config/providerPresets.json` 现有 10 个预设，无 OpenRouter |
| 系统浏览器驱动 / 逐标签接管 | **部分实现** | `systemBrowser.ts:11` 有 `findSystemBrowser()`、`:113` 有 `createSystemBrowserDriver`，但无用户选择与逐标签接管 |
| 文件写前写后快照 | **成立** | `snapshot` 在 `src/server/services/` 只命中 mobilePush、desktopUiPreferences、teamWatcher、boundedSessionHistory、antigravityStats，无会话文件变更快照 |
| 团队锁与异常恢复 | **部分实现** | `src/utils/swarm/teamLockLifecycle.test.ts` 已覆盖 `ECOMPROMISED` 续期失败；需核实生产路径是否"续期失败即停写、重获锁先核对已接受操作" |
| Antigravity 附件 / 延迟技能 / 执行中提问 | **成立** | `attachment`/`elicitation`/`deferredSkill` 在 `src/server/services/antigravity*.ts` 与 `src/server/backends/` 零命中 |
| 远程授权持久化、局域网直连、切换远程主机后的本地后台策略 | **需产品决策** | `src/server/publicAccess.ts` 强制 HTTPS、grants 仅内存 |

## 二之二、清单 50 条全量映射

清单共 50 条（`docs/_internal/unimplemented-features-backlog.md`），按 7 个分类。逐条统计（已用 `awk` 对状态列核对）：

- **已实现 4 条**（清单偏旧，无需投入）：未知模型计量降级、`mcp.json` 导入预览、Memory 外部修改刷新、Android 应用内更新。
- **部分实现 4 条**：自定义主题工坊（后端有、桌面 UI 未接）、IM 项目范围提示（缺"无项目"与"非法路径"）、系统浏览器驱动（缺用户选择与逐标签接管）、团队锁与异常恢复（测试已覆盖 `ECOMPROMISED`，生产路径待核实）。
- **安全缺陷 1 条**：会话引用读写权限分离（T1）。
- **数据错误 1 条**：Fable 5.2 服务端支持（T2）。
- **需产品决策 5 条**：远程授权持久化、切换远程主机后的本地后台策略、局域网/Tailscale 直连、第三方内置服务商范围、OpenRouter 预设（后者归入 D4）。
- **待实施 35 条**：含"完整协作权限矩阵"（随 T1 一并交付）。

| # | 分类 | 条目 | 状态 | 任务号 |
| --- | --- | --- | --- | --- |
| 1 | 独立服务器与远程主机 | 无显示器 Linux 服务入口 | 待实施 | T5 |
| 2 | | 服务器配对命令 | 待实施 | T5 |
| 3 | | 服务器部署方案 | 待实施 | T7 |
| 4 | | HTTPS 反向代理模板 | 待实施 | T7 |
| 5 | | 无头服务器模型登录 | 待实施 | T8 |
| 6 | | 服务商设置页远程登录入口 | 待实施 | T8 |
| 7 | | 完整技能同步 | 待实施 | T9 |
| 8 | | 受限 MCP 配置同步 | 待实施 | T10 |
| 9 | | 远程 MCP 连接预检 | 待实施 | T10 |
| 10 | | 远程 IM 管理 | 待实施 | T11 |
| 11 | | 外部 Chrome CDP 连接 | 待实施 | T12 |
| 12 | | 远程浏览器设置 | 待实施 | T12 |
| 13 | | 独立浏览器实况窗口 | 待实施 | T13 |
| 14 | | 手机自动找回主机新地址 | 待实施 | T14 |
| 15 | | 远程主机入口整合 | 待实施 | T15 |
| 16 | 会话协作与执行 | 会话引用读写权限分离 | **安全缺陷** | **T1** |
| 17 | | 完整协作权限矩阵 | 待实施（随 T1） | **T1** |
| 18 | | Antigravity 附件能力 | 待实施 | T16 |
| 19 | | Antigravity 延迟技能 | 待实施 | T16 |
| 20 | | Antigravity 执行中提问与引导 | 待实施 | T16 |
| 21 | | 完整侧聊与 Fork | 待实施 | T17 |
| 22 | | 文件写前写后快照 | 待实施 | T18 |
| 23 | | 团队锁与异常恢复 | 部分实现 | T19 |
| 24 | | Native Swarm 与 Workflow 历史 | 待实施 | T19 |
| 25 | 项目、Git 与浏览器 | Git/PR/CI 工作台收尾 | 待实施 | T20 |
| 26 | | 系统浏览器驱动 | 部分实现 | T21 |
| 27 | | 浏览器操作轨迹与回放 | 待实施 | T13 |
| 28 | | 跨端项目与 Git 展示 | 待实施 | T22 |
| 29 | 微信与其他 IM | 微信 `/send` 文件发送 | 待实施 | T4 |
| 30 | | 微信 `/transcode` 媒体转码 | 待实施 | T4 |
| 31 | | 微信视频分析 | 待实施 | T6 |
| 32 | | 微信语音回复 | 待实施 | T6 |
| 33 | | 微信通道状态面板 | 待实施 | T23 |
| 34 | | IM 项目范围提示 | 部分实现 | T24 |
| 35 | 模型与服务商 | 模型选择器完整键盘导航 | 待实施 | **T3** |
| 36 | | 模型能力与不可用原因展示 | 待实施 | T25 |
| 37 | | Fable 5.2 服务端支持 | **数据错误** | **T2** |
| 38 | | 未知模型计量降级 | **已实现** | — |
| 39 | | OpenRouter 等服务商预设 | 需产品决策 | T26 |
| 40 | 桌面、手机与扩展 | Memory 外部修改刷新 | **已实现** | — |
| 41 | | 自定义主题工坊 | 部分实现（缺 UI） | T27 |
| 42 | | 手机端完整工作台 | 待实施 | T22 |
| 43 | | Android 应用内更新 | **已实现** | — |
| 44 | | `mcp.json` 导入预览 | **已实现** | — |
| 45 | | Windows ARM64 安装与升级 | 待实施 | T28 |
| 46 | | 六平台正式升级验收 | 待实施 | T28 |
| 47 | 需要产品决策 | 远程授权是否持久化 | 需决策 | D1 |
| 48 | | 切换远程主机后的本地后台策略 | 需决策 | D2 |
| 49 | | 局域网或 Tailscale 直连 | 需决策 | D3 |
| 50 | | 第三方内置服务商范围 | 需决策 | D4 |

## 三、优先实施的 3 项及理由

### 第 1 项：会话引用读写权限分离（P0，安全）

- **为什么最优先**：`@` 引用在提示词里被明确声明为"只读"（`src/server/services/sessionReferenceContext.ts:41`：*"Reading a reference does not authorize sending it a message or starting it."*），但代码把引用会话放进了读写共用的可达集合。模型只要拿到一个 `SendSessionMessage` 就能向用户仅引用过的会话发消息并触发其运行，这是越权写操作，且提示词与实现各说一套会持续误导模型。
- **影响面可控**：改动集中在 `sessionCollaborationService.ts` 的授权计算与两个调用点，配套 `sessionCollaborationService.test.ts`（740 行）与 `src/server/api/sessionCollaboration.test.ts` 已有可复用的 fixture 模式。
- **可验证性强**：403/200 边界可完全离线断言，不需要真实模型额度或公网。

### 第 2 项：Fable 5.2 服务端计量与提示词补齐（P1，数据正确性）

- **为什么优先**：桌面官方 runtime 的默认 fable 已是 5.2（`claudeOfficialRuntime.ts:4`），但 `MODEL_COSTS` 无该键。`sessionService.ts:3718` 会把它判为未知模型并置 `hasUnknownModelCost`；`calculateUSDCost` 经 `getModelCosts`（`modelCost.ts:254`）回退到 `getDefaultMainLoopModelSetting()`（主循环默认模型）的费率，并触发 `trackUnknownModelCost` 打点。**用户看到的是按别的模型费率算出的估算金额，同时 UI 显示"未知费用"警告**。
- **标准档费率来源**（Anthropic 官网与 Claude 平台定价页）：输入 **$8** / 输出 **$40** / 缓存读 **$0.20** 每百万 token；5m 缓存写 **$10**（1h 缓存写按官方 2× 输入价为 **$16**，但现有 `ModelCosts` 结构不区分 TTL，按 5m 计）。相比 5.1（$10/$50/缓存读 $0.25）是降价。fast 档输入/输出（$16/$80）及缓存 2 倍关系按既有 `COST_OPUS_55_FAST` 的倍数惯例推导，注释中注明推导依据。来源：`https://www.anthropic.com/claude/fable`、`https://platform.claude.com/docs/en/about-claude/pricing`、`https://platform.claude.com/docs/en/models/fable-5-2/whats-new-fable-5-2`。
- **顺带修正**：
  - 知识截止日期：`getKnowledgeCutoff`（`prompts.ts:734`）目前把 5.2 落进 `includes('claude-fable-5')` 分支，返回 **Fable 5 的 `January 2026`**（比标错更糟）。官方页未公布 5.2 cutoff，对 5.2 显式返回 `null`。
  - 环境提示词里的"最新模型"文案（`prompts.ts:716` 与 `:123`）仍写 `Fable 5.1`，与官方默认 5.2 不一致，改为 5.2（仅影响提示词文案，不改 CLI `fable` 别名默认值）。

### 第 3 项：模型选择器完整键盘导航（P2，可达性）

- **为什么优先**：纯键盘用户目前无法在选择器内移动选项——搜索框没有任何方向键处理，且无 `role="combobox"`/`aria-activedescendant`。共享组件 `desktop/src/components/ui/SearchField.tsx:31` 已内置 `onNavigate`、`controlsId`、`activeDescendantId`，属于"接线"而非新建。
- **注意**：主工作树当前正在修改 `ModelSelector.tsx`（相对 `origin/main` +42/−6，新增免费额度 Badge），实施前需与该在途改动对齐，避免同一文件冲突。

## 四、任务清单

### T1 会话引用读写权限分离

**已确认的产品语义（选法 A）**：用户 `@` 引用会话 B = 只允许 AI 看 B 的内容，**不允许** AI 向 B 发消息或借发消息把 B 跑起来。

#### 代码勘察结论（基线 `e5a3f212`）

1. **生产环境走的是 `transcriptReferenceIds` 兜底，不是 `referencedSessionIds` 依赖**：`sessionCollaborationHost.ts` 的 `sessions` 对象（:85 起）**没有注入 `referencedSessionIds`**，所以 `accessibleSessionIds()`（`sessionCollaborationService.ts:647-651`）在生产上总是走 `else` 分支调用 `transcriptReferenceIds`（:656-669），读最近 100 条历史用户消息里的 `sessionReferences` 和 `message.collaboration.sourceSessionId`（`sessionService.ts:2282-2287` 从协作信封解析）。**注意**：只有最近 100 条消息窗口内的引用会被算进去，超过 100 条更早的引用会失效（对读权限是安全方向的收敛，不放大权限）。
2. **读、写、列、等共用一套集合**：`accessibleSessionIds()`（:638）被 4 处调用——`list()`（:618）、`authorizeTarget()`（:673）、`wait()`（:889）。`authorizeTarget` 又被 `read()`（:699）和 `send()`（:840）调用。
3. **`ensureMember` 会把可达目标变成"成员"**：`send()` 在 `mutate` 里执行 `this.ensureMember(targetSessionId)`（:845），成员默认 `rootSessionId = sessionId`（:282），不会并入调用者的根组，所以下一次 `accessibleSessionIds` 不会因 `ensureMember` 而把对方算进同根组——可写性只来自 `store.messages` 里新追加的那条消息。**因此只要拦住 `send` 落盘，就不会自我授权**。
4. **自我增强风险已确认**：一旦 `send` 成功一条，双方就进入"已有消息往来"集合（:644-645），后续 `send` 永久合法。所以**必须在第一次写入前拦截**。
5. **系统内部回消息不走 `send` 的 scope**：成员完成回报走 `onSessionState` → `this.append(...)`（:1131），不经 `send()`；`pump`/`dispatch`（:1163-1190）直接调度已入队消息，不重新鉴权。因此把写权限收窄到 `send()` 不会打断系统内部回报或队列重试。
6. **工具侧会丢掉 `FORBIDDEN` 的 message**：`bridge.ts`（`callSessionBridge`）的 `expected` 白名单（约 :29）只有 `['BAD_REQUEST', 'NOT_FOUND', 'CONFLICT', 'WAIT_INTERRUPTED']`，不含 `FORBIDDEN`。服务端返回 403 `{error:'FORBIDDEN', message}` 时，模型只会看到 `Session collaboration send failed (403)`，没有原因说明。**这是必须顺手修的兼容点**，否则模型会盲目重试。
7. **跨主机 ID 碰撞面**：`transcriptReferenceIds` 和 `store.messages` 都以 `sessionId` 字符串判等；`sessionReferenceContext.ts:35` 校验 ID 正则 `^[a-zA-Z0-9_-]{1,200}$`。本项保持会话 ID 语义不变，不引入跨主机寻址重构。

#### 具体改法

**改动 1：`sessionCollaborationService.ts`（核心）**

- 把 `accessibleSessionIds(scope)` 拆成两个方法：
  - `readableSessionIds(scope)`：保留现有逻辑不变 = 同根组成员 ∪ `store.messages` 双向对端 ∪ 引用集合（`deps.sessions.referencedSessionIds` 或 `transcriptReferenceIds`）。
  - `writableSessionIds(scope)`：同根组成员 ∪ `store.messages` 双向对端（**不调用**引用来源，因此零额外 IO）。
  - 抽一个私有 helper `groupAndPeerIds(scope)` 供两者复用，避免同组/往来规则在两处漂移。
- `authorizeTarget(sessionId, scope)` 增加第三个参数或拆成 `authorizeReadTarget` / `authorizeWriteTarget`：
  - 保留 `!scope || sessionId === scope.callerSessionId` 短路（无 scope 的 UI/内部调用行为不变）。
  - `read()`（:699）改用读鉴权。
  - `send()`（:840）改用写鉴权，403 错误 message 区分原因：目标在 `readableSessionIds` 但不在 `writableSessionIds` 时，message 写明 `Referenced sessions are read-only; the user must explicitly add this session to collaboration before messaging it.`；完全不可达时保持现有 `'Session outside the current collaboration scope'`。两者 `code` 均为 `'FORBIDDEN'`、`status` 均为 403。
- `list()`（:618）与 `wait()`（:889）保持使用 `readableSessionIds`（只读操作）。
- **并发与 TOCTOU**：`send()` 当前先 `await authorizeTarget` 再 `await this.mutate(...)`（:840-843）。授权判断不依赖易变外部状态（同组/往来均在 `this.store` 内，引用不参与写权限），因此把写权限判断放进 `mutate()` 内的同一事务检查（在 `ensureMember(targetSessionId)` 之前 throw），可避免并发入队窗口。`deps.sessions.exists` 检查保留在 `mutate` 外（只读 IO）。`mutate` 自带失败回滚（:275 `this.store = previous`），throw 后不会写盘、不会触发 `listeners`。
- **重放/重试语义**：已存在的 `messageId` 若指向不同内容，`append` 抛 409（:289），该行为在写鉴权之后执行——对仅引用会话，重试旧 messageId 也一律 403，符合选法 A。

**改动 2：`src/tools/SessionCollaborationTool/SessionCollaborationTool.ts:24`**

- `SendSessionMessage` 的 `description` 删去 `a session the user explicitly referenced,`，改为明确写出 `a member of your delegated group or a session you already exchanged messages with. Explicit @ references are read-only: use ReadSession on them and never send messages to them.`
- `ReadSession`（:22）与 `ListSessions`（:21）的 `description` 同步澄清：`ListSessions` 里 `sessions the user explicitly referenced with @` 保留（列出可读项是对的），补一句 `Referenced sessions can be read with ReadSession but not messaged with SendSessionMessage.`。

**改动 3：`src/tools/SessionCollaborationTool/bridge.ts`**

- 在 `expected` 数组里加入 `'FORBIDDEN'`，让 403 的 `message` 透传给模型（截断 1000 字符的现有保护保留）。⚠️ 主工作树改过 `bridge.ts`（品牌相关），实施时只改这一行数组，不覆盖其他改动。

**不修改的文件**：`sessionCollaborationAuth.ts`（只管身份认证与 action 白名单，不含目标鉴权）、`sessionReferenceContext.ts`（提示词原文已经与选法 A 一致）、`sessionCollaborationHost.ts`（不需注入 `referencedSessionIds`）。

#### 回归测试计划

**1. `src/server/services/sessionCollaborationService.test.ts`（service 层）**

- **修改现有测试（必须先确认失败）**：现有测试 `tool API scope: explicit references and established message relations allow cross-group access`（:59）不直接断言 `send` 到 `refd`，但需检查全文件是否还有隐含的引用可写假设。新增测试先跑一次确认**在改代码前失败**（证明复现了缺陷）。
- 新增 `read-only @ reference` 用例组，覆盖权限矩阵：

| 调用者目标关系 | list 可见 | read | wait | send | create 子会话后目标入组 |
| --- | --- | --- | --- | --- | --- |
| 仅 `@` 引用（`sessionReferences` 或 `referencedSessionIds` 依赖） | 可见 | 200/成功 | 成功 | **403 FORBIDDEN** | 不涉及（create 只建子会话） |
| 同根组成员（父子/兄弟） | 可见 | 成功 | 成功 | 成功 | 成功 |
| 已有往来对端（对方先发过 `send(..., undefined)` 或本组发过） | 可见 | 成功 | 成功 | 成功 | 成功 |
| 无关会话（`stranger`） | 不可见 | 403 | 403 | 403 | — |

- 副作用断言：对仅引用会话 `send` 被拒后，`store.messages` 数量不变、`started`/`injected` 为空、目标未出现在 `status().members`（未被 `ensureMember` 创建）、`state.json` 未新增消息记录。
- 防止自我授权：仅引用会话 `send` 失败 → 紧接着第二次 `send` 仍 403（不会因为第一次建立了往来关系而放行）。
- 生产兜底路径：不注入 `referencedSessionIds`（默认 fixture 状态），`deps.sessions.read` 返回带 `sessionReferences` 的 user 消息 → `read('refd')` 成功、`send('refd')` 403。
- `collaboration.sourceSessionId` 来源：user 消息带 `collaboration: { sourceSessionId: 'peer', messageId: 'm1' }` 时，`peer` 属于可写集合（`send` 成功）。
- 错误文案区分：仅引用目标 `send` 的 error message 含 `read-only`，无关目标含 `outside the current collaboration scope`。
- 重启恢复：用同一 `statePath` 新建 `SessionCollaborationService` 实例 → 仅引用目标仍 403；同组关系仍可读可写。
- 并发：同一 caller 并发发起 5 个 `send` 到同一仅引用目标，全部 403，`store.messages` 无新增；并发向同组成员 `send` 全部成功。
- 向后兼容：`scope === undefined` 的内部/兼容调用行为不变；`callerSessionId === targetSessionId` 仍返回 400。

**2. `src/server/api/sessionCollaboration.test.ts`（HTTP handler 层）**

- 现有 :36 用 stub 抛 403；补一条用**真实 `SessionCollaborationService`** 走 `handleSessionCollaborationApi` 的测试：`action='send'` 到仅引用会话返回 HTTP 403、`body.error === 'FORBIDDEN'`、`body.message` 非空；`action='read'` 到同一会话返回 200。

**3. `src/tools/SessionCollaborationTool/bridge.test.ts`**

- 新增回环 server 返回 `{ error: 'FORBIDDEN', message: 'Referenced sessions are read-only...' }`（status 403）→ `callSessionBridge` reject 且错误文本包含 `Referenced sessions are read-only`。
- 非 JSON 的 403（如代理页）仍只抛 `Session collaboration ... failed (403)`，不泄露 body 原文（现有 :40-46 测试保持通过）。

**4. `src/tools/SessionCollaborationTool/SessionCollaborationTool.test.ts`**

- 断言 `SendSessionMessage` 的 description 不再把 `explicitly referenced` 列为可发送目标，且包含只读提示（与 `sessionReferenceContext.ts` 提示词语义一致）。

#### T1 执行顺序与验证命令

1. 先写失败测试（步骤 1-4 的新用例），运行确认按预期失败（证明抓到真 bug）。
2. 改 `sessionCollaborationService.ts` → `bridge.ts` → `SessionCollaborationTool.ts`。
3. 跑定向测试：
   ```bash
   bun test src/server/services/sessionCollaborationService.test.ts \
     src/server/services/sessionCollaborationService.delegation.test.ts \
     src/server/services/sessionCollaborationHost.test.ts \
     src/server/api/sessionCollaboration.test.ts \
     src/server/sessionCollaborationAuth.test.ts \
     src/server/services/sessionReferenceContext.test.ts \
     src/tools/SessionCollaborationTool/
   ```
4. 跑 `bun run check:impact --files src/server/services/sessionCollaborationService.ts,src/tools/SessionCollaborationTool/SessionCollaborationTool.ts,src/tools/SessionCollaborationTool/bridge.ts`（⚠️ `src/tools/` 命中 `cliCorePrefixes`，PR 门禁会要求 `allow-cli-core-change` label，交付说明中写明）。
5. 预期路由：`check:server`、`check:agent-flow`/`check:agent-e2e`（按 impact 输出执行）。

---

### T2 Fable 5.2 计量与提示词补齐

#### 代码勘察结论（基线 `e5a3f212`）

1. **两套 fable 默认入口，互不相同**（之前规划把它们混为一谈了，这里更正）：
   - CLI / SDK 入口：`src/utils/model/model.ts:126` 的 `getDefaultFableModel()` 返回 `getModelStrings().fable5`（即 **`claude-fable-5`**，`modelStrings.ts:27` 由 `ALL_MODEL_CONFIGS` 生成）。`fable.test.ts:96-97` 显式断言了这个值，**属于既有契约，本次不改**。
   - 桌面/服务端官方 runtime 入口：`src/server/services/claudeOfficialRuntime.ts:4` 的 `CLAUDE_OFFICIAL_FABLE_MODEL_ID = 'claude-fable-5-2'`，模型选择器 `CLAUDE_MODEL_CATALOG`（`src/server/services/claudeModelCatalog.ts:22`）和桌面 `OFFICIAL_MODELS`（`desktop/src/constants/modelCatalog.ts:7`）里 5.2 排第一。**会话跑 5.2 走的就是这条线，计量却漏了它。**
2. **`prompts.ts` 的 `LATEST_CLAUDE_MODEL_IDS.fable`（:123）只影响环境提示词文案，不影响模型路由**：它只被 :716 的字符串 `"Fable 5.1: '${LATEST_CLAUDE_MODEL_IDS.fable}'"` 引用（`prompts.ts` 内部，非导出常量）。`model.ts` 的 `fable` 别名走的是 `getDefaultFableModel()`，**不读** `LATEST_CLAUDE_MODEL_IDS`。所以把 :123 改成 `'claude-fable-5-2'`、:716 文案改成 `Fable 5.2`，**只会更新提示词里的"最新模型"说明，不会改动 CLI 默认别名**。`fable.test.ts:212` 断言 `"Fable 5.1: 'claude-fable-5-1'"`，需同步更新。
3. **知识截止日期现状有 bug**：`getKnowledgeCutoff`（`prompts.ts:734`）用 `getCanonicalName(modelId)`。5.2 的 canonical 是 `'claude-fable-5-2'`（`model.ts:289`），匹配不上 :738 的 `claude-fable-5-1`，但会命中 :747 的 `includes('claude-fable-5')` → **返回 `'January 2026'`（Fable 5 的日期）**。这不是"未标注所以返回 null"，而是**张冠李戴**。官方页未给 5.2 标注具体 cutoff 月份，因此应在函数开头对 `canonical.includes('claude-fable-5-2')` 显式返回 `null`（避免落入 Fable 5 分支），并在注释说明官方未公布 cutoff。
4. **输出上限已覆盖，无需改 `context.ts`**：`src/utils/context.ts:393` 用 `m.includes('fable-5')` 匹配，`claude-fable-5-2` 命中 `defaultTokens = 64_000, upperLimit = 128_000`（与 5.1 一致；catalog 里的 `maxOutputTokens: 128_000` 是上限，不冲突）。
5. **1M 上下文已覆盖**：`modelContextWindows.ts:17`、`:64` 已含 `claude-fable-5-2`；`context.ts:67` 用 `canonical.includes('claude-fable-5')` 匹配 `modelSupports1M`，5.2 已覆盖。唯一需检查的是 `firstPartyNameToCanonical` 对 `claude-fable-5-2-20261211`（日期后缀）的匹配——`model.ts:288` 正则 `/claude-fable-5[.-]2\b/` 在 `-` 处是词边界，能命中 ✓。
6. **`sessionService` 计费与 `usageAccounting` 是两套函数，都要覆盖**：
   - 会话统计（`sessionService.ts:3718`）查 `MODEL_COSTS[canonical]` 并调 `calculateUSDCost`（`modelCost.ts:280` → `getModelCosts` → `getPromptLengthCosts`）。**这条路径支持 `usage.speed === 'fast'` 吗？** 看 `modelCost.ts:241` 的 `getModelCosts`：它只特殊判断了 `claude-opus-4-6`（:244），**对其它模型的 `speed === 'fast'` 直接走 `MODEL_COSTS[shortName]`（标准档）**！而 `sessionService.ts:3729` 传了 `speed: usage.speed`。所以只在 `usageAccounting.ts` 的 `FAST_MODE_TIERS` 加 5.2，**只能修好活动索引/统计页的费率，修不好会话详情的 `costUSD`**。必须同时让 `getModelCosts` 识别 5.2 的 fast 费率。
   - `getModelCosts` 的 fast 分支现有写法硬编码 `shortName === firstPartyNameToCanonical(CLAUDE_OPUS_4_6_CONFIG.firstParty)`（注意：注释写的是 "Opus 4.7" 但代码比对的是 `CLAUDE_OPUS_4_6_CONFIG`，且 `getOpus46CostTier` 内部还检查了全局 `isFastModeEnabled()`）。对 5.2 不要复用这个有坑的全局开关，直接按 `usage.speed === 'fast' && shortName === 'claude-fable-5-2'` 返回 `COST_FABLE_52_FAST`（与 `usageAccounting.ts:187` 的 `resolveModelCosts` 行为对齐，保证两条路径算出的钱一致）。

#### 具体改法（精确到文件与符号）

**文件 1：`src/utils/model/configs.ts`**

- 在 `CLAUDE_FABLE_5_1_CONFIG`（:56）后新增：
  ```ts
  export const CLAUDE_FABLE_5_2_CONFIG = {
    firstParty: 'claude-fable-5-2',
    bedrock: 'anthropic.claude-fable-5-2',
    vertex: 'claude-fable-5-2',
    foundry: 'claude-fable-5-2',
    azureOpenAI: 'claude-fable-5-2',
  } as const satisfies ModelConfig
  ```
- 在 `ALL_MODEL_CONFIGS`（:186）加 `fable52: CLAUDE_FABLE_5_2_CONFIG,`（放在 `fable51` 后）。`ModelStrings` 与 `ModelKey` 自动派生，无需改 `modelStrings.ts`。
- **自动触发的守门测试**：`src/utils/modelCostParity.test.ts:13` 用 `it.each(ALL_MODEL_CONFIGS)` 断言每个 `claude-` 模型都在 `MODEL_COSTS` 和 `resolveModelCosts` 中有相同费率。因此 `fable52` 一加进 `ALL_MODEL_CONFIGS`，**文件 2 和文件 3 必须同批完成**，否则 parity 测试立刻失败。这个机制正好保证两张表不会漏一张。

**文件 2：`src/utils/modelCost.ts`**

- import 中加入 `CLAUDE_FABLE_5_2_CONFIG`。
- 在 `COST_FABLE_51`（:91）后新增并导出（注释写明来源 URL 与已知 TTL 限制）：
  ```ts
  // Fable 5.2: $8 input / $40 output, $10 5m cache write, $0.20 cache read per MTok
  // (https://platform.claude.com/docs/en/about-claude/pricing). Cache write tier reflects
  // the 5m TTL; 1h writes ($16) are merged with 5m by callers and currently billed at 5m.
  export const COST_FABLE_52 = {
    inputTokens: 8,
    outputTokens: 40,
    promptCacheWriteTokens: 10,
    promptCacheReadTokens: 0.2,
    webSearchRequests: 0.01,
  } as const satisfies ModelCosts

  export const COST_FABLE_52_FAST = {
    ...COST_FABLE_52,
    inputTokens: 16,
    outputTokens: 80,
    promptCacheWriteTokens: 20,
    promptCacheReadTokens: 0.4,
  } as const satisfies ModelCosts
  ```
  （fast 档缓存写/读按标准档的 2 倍线性关系推算——与 `COST_OPUS_55` → `COST_OPUS_55_FAST`（input 4→8、cacheWrite 5→10、cacheRead 0.2→0.4）的既有惯例一致；注释说明这一点，不假装独立核实了 fast 缓存价。）
- `MODEL_COSTS`（:187）加 `[firstPartyNameToCanonical(CLAUDE_FABLE_5_2_CONFIG.firstParty)]: COST_FABLE_52,`。
- `getModelCosts`（:241）在 `const costs = MODEL_COSTS[shortName]` 之前加：
  ```ts
  if (shortName === 'claude-fable-5-2' && usage.speed === 'fast') return COST_FABLE_52_FAST
  ```

**文件 3：`src/utils/usageAccounting.ts`**

- import 加 `COST_FABLE_52`, `COST_FABLE_52_FAST`。
- `MODEL_TIERS`（:127）在 `claude-fable-5` **之前**加 `['claude-fable-5-2', COST_FABLE_52]`（虽然 `matchTier` 按最长匹配，放前面可读性更好）。
- `FAST_MODE_TIERS`（:144）加 `['claude-fable-5-2', COST_FABLE_52_FAST]`。
- `cacheCreationTokens`（:89）合并 5m/1h 的行为保持不变（由注释记录已知偏差）。

**文件 4：`src/constants/prompts.ts`**

- `LATEST_CLAUDE_MODEL_IDS.fable`（:123）改为 `'claude-fable-5-2'`。
- :716 文案 `Fable 5.1: '${LATEST_CLAUDE_MODEL_IDS.fable}'` 改为 `Fable 5.2: '${LATEST_CLAUDE_MODEL_IDS.fable}'`。
- `getKnowledgeCutoff`（:734）在 `const canonical = getCanonicalName(modelId)` 后加：
  ```ts
  // Official model page does not publish a knowledge cutoff for Fable 5.2; do not fall through to Fable 5.
  if (canonical.includes('claude-fable-5-2')) return null
  ```

**不修改**：`model.ts` 的 `getDefaultFableModel()`（保持 `fable5` 的 CLI 契约与现有测试不变）、`claudeOfficialRuntime.ts`（已是 5.2）、`modelContextWindows.ts` / `context.ts`（已覆盖 5.2）。

#### 回归测试计划

**1. `src/utils/model/fable.test.ts`（扩展或新增同目录测试块）**

- `CLAUDE_FABLE_5_2_CONFIG` 五个 provider ID 断言；`getModelStrings().fable52` 为 `'claude-fable-5-2'`。
- `firstPartyNameToCanonical` / `getCanonicalName`：对 `claude-fable-5-2`、`anthropic/claude-fable-5.2`、`us.anthropic.claude-fable-5-2-v1:0`、`claude-fable-5-2-20261211` 均归一到 `claude-fable-5-2`；`claude-fable-5-1` 仍为 `claude-fable-5-1`。
- `modelSupports1M('claude-fable-5-2') === true`；`getContextWindowForModel('claude-fable-5-2') === 1_000_000`；`getModelMaxOutputTokens('claude-fable-5-2')` 上限 128_000。
- `getDefaultFableModel()` 仍返回 `getModelStrings().fable5`（锁死 CLI 默认未被误改）。
- `computeSimpleEnvInfo('claude-fable-5-2')`：包含 `"Fable 5.2: 'claude-fable-5-2'"`；**不包含** `"Assistant knowledge cutoff is January 2026."` 与 `"Assistant knowledge cutoff is June 2026."`。
- 现有断言 `"Fable 5.1: 'claude-fable-5-1'"`（:212）更新为 5.2。

**2. `src/utils/usageAccounting.test.ts`**

- `resolveModelCosts('claude-fable-5-2')` 返回标准费率（input 8 / output 40 / cacheWrite 10 / cacheRead 0.2）。
- `resolveModelCosts('claude-fable-5-2', 'fast')` 返回 fast 费率（16 / 80 / 20 / 0.4）；传 `'normal'` 或 `undefined` 回标准档。
- `estimateCostUSD`：固定 `PricedTokens` 下 5.2 算出的金额精确等于手算值（如 input 1M + output 1M + cacheRead 1M = $8 + $40 + $0.2 = **$48.20**）。
- 5.1（`COST_FABLE_51`，cacheRead 0.25）与 Fable 5（`COST_TIER_10_50`）费率断言逐位不变。
- 未知第三方模型仍返回 `null`（不被误归到 5.2）。

**3. `src/utils/modelCost.test.ts` 与 `src/utils/modelCostParity.test.ts`（两文件均已存在）**

- `MODEL_COSTS['claude-fable-5-2']` 存在。
- `calculateUSDCost('claude-fable-5-2', usage)` 与 `usageAccounting.estimateCostUSD` 在非 fast、fast 两种模式下结果一致（验证两条路径不再分叉）。
- 不触发 `setHasUnknownModelCost()`（可 spy 或检查 bootstrap state）。
- `src/utils/modelCostParity.test.ts` 的 `it.each` 价格表里补一行 `['claude-fable-5-2', 8, 40, 0.2]`（保留 5.1 的 `[10, 50, 0.25]` 与 5 的 `[10, 50, 1]` 不变）。

**4. `src/server/__tests__/session-inspection-usage-only.test.ts`（已确认是现有覆盖 `hasUnknownModelCost` 的测试文件）**

- 构造含 `model: 'claude-fable-5-2'` 的 transcript usage 行 → 统计结果 `hasUnknownModelCost === false` 且 `totalCostUSD` 非零、等于按 $8/$40 计算的值。
- 同一会话混入未知模型 → `hasUnknownModelCost === true`（既有逻辑不回退）。

#### T2 执行顺序与验证命令

1. 先写测试并运行确认 5.2 用例失败（当前 `MODEL_COSTS` 无 5.2、cutoff 误为 January 2026）。
2. 按文件 1→2→3→4 顺序修改。
3. 定向测试：
   ```bash
   bun test src/utils/model/fable.test.ts \
     src/utils/usageAccounting.test.ts \
     src/utils/modelCost.test.ts \
     src/utils/modelCostParity.test.ts \
     src/utils/__tests__/context.test.ts \
     src/utils/model/modelContextWindows.test.ts \
     src/constants/prompts.agentProfile.test.ts \
     src/server/services/sessionModelCatalog.test.ts \
     src/server/services/claudeModelCatalog.test.ts \
     src/server/services/claudeOfficialRuntime.test.ts \
     src/server/__tests__/local-index-activity-parity.test.ts \
     src/server/__tests__/session-inspection-usage-only.test.ts
   ```
4. `bun run check:impact`（注意：`src/utils/`、`src/utils/model/`、`src/constants/` 中 `src/utils/` 命中 `cliCorePrefixes`，`src/utils/model/` 命中 `providerContractPrefixes` → 会路由 `check:provider-contract`）。

### T3 模型选择器完整键盘导航

#### 代码勘察结论（基线 `e5a3f212`）

1. **`SearchField` 已支持大半 ARIA 属性，但 `onKeyDown` 有顺序细节**：`SearchField.tsx:81` 先拦截 `ArrowDown`/`ArrowUp`（`preventDefault` + 调 `onNavigate`），**随后仍调用传入的 `onKeyDown`**（:86）。所以 `Home`/`End`/`Enter`/`Esc` 通过 `SearchField` 透传的 `onKeyDown` 处理即可，不碰共享组件；`ArrowUp`/`ArrowDown` 用 `onNavigate`。注意 IME 组合键期间 `SearchField` 的 `ArrowDown` 拦截**没有检查 `event.nativeEvent.isComposing`**——若输入法候选框用方向键，会被误触发，这是共享组件的一个边界缺口，需在 `onNavigate` 内无法拦截（已 preventDefault）或在 `SearchField.tsx` 加 `!event.nativeEvent.isComposing` 判断（一处小改，带测试）。
2. **弹窗内选项当前全是 `<button>`，共 81 处测试用 `getByRole('button')` 查模型项**（`ModelSelector.test.tsx` 约 27 处 scoped 到 dropdown）。DESIGN.md（:126）规定 `listbox` 内放 `option` 不放 `button`。**折中且合规的做法**：保留 `<button>` 元素（保留原生焦点/点击行为，不破坏触屏），显式加 `role="option"`、`aria-selected={isSelected}`、`tabIndex={-1}`、`id={optionDomId}`——显式 `role` 会覆盖隐式 button role，因此 `ModelSelector.test.tsx` 中针对模型选项的 `getByRole('button')` 要改为 `getByRole('option')`（触发器、Effort 按钮、Configure provider 按钮保持 `button` 不动）。这样不引入额外焦点停靠点（aria-activedescendant 模式下输入框保持焦点，符合 ARIA 1.2 combobox 契约）。
3. **两种渲染分支都要覆盖**：`isRuntimeScoped`（:973-1070，按 `filteredProviderChoices` 分组，模型行在 `choice.models` 里，`onClick` 调 `handleRuntimeSelect` 并计算 `nextEffort`）与非 runtime（:1074-1104，扁平 `filteredAvailableModels`，`onClick` 调 `onChange`/`setModel` 并 `setOpen(false)`）。键盘 Enter 选中**必须复用同一个 `selectModelRow` 函数**，不能写两套选择逻辑导致推理档位或 fast mode 丢失。
4. **Escape 焦点归还现状缺失**：`useDismissable`（:505-511）的 `onDismiss: closeSelector` 只 `setOpen(false)`，焦点还留在即将卸载的 `<SearchField>` 里 → 关闭后焦点掉到 `document.body`。触发器主按钮当前没有独立 ref（外层容器 `ref` 是 `<div>`，`dropdownRef` 是面板）。需给触发器 `<button>`（:1175）加 `triggerButtonRef`，`closeSelector` 在关闭时把焦点还给 `triggerButtonRef.current`（除非关闭是因为切换到 Effort 弹层——`setEffortOpen(!effortOpen)` 那条路径要排除，否则抢 Effort 按钮的焦点）。
5. **底部 `MobileBottomSheet` 也渲染同一个 `searchField` 和 `dropdownContent`**（:1110-1122）：改动会同时作用于桌面弹层与手机底部面板，不重复写逻辑。窄屏 `overflow-y-auto` 容器内的选项用 `scrollIntoView?.({ block: 'nearest' })`（可选调用，jsdom 无此方法，参考 `Dropdown.tsx:145`）。
6. **可复用参考实现**：`desktop/src/components/ui/Dropdown.tsx:140-202` 已有 `activeIndex`、`step(delta)` 跳过禁用项、`Home`/`End`、`scrollIntoView?.` 的成熟写法，按其思路实现（不复用组件本身，因 ModelSelector 是分组模型列表而非扁平 `DropdownItem[]`）。
7. **无"禁用模型"数据字段**：当前 `ModelInfo` 行没有 `disabled` 属性（`ModelSelector.tsx:101` 的 `disabled` 是整个选择器的 prop），所以 T3 阶段跳过逻辑主要针对"空列表"与"分组标题"（分组标题本就不是可选项，不进扁平索引）。"不可用原因/禁用项"归 T25。
8. **主工作树冲突提醒**：`ModelSelector.tsx` 在主工作树有 +42/−6 的在途改动（加免费额度 `Badge`），只改了 `buildProviderModels`、`modelMatchesSearch`（搜索词多查 `badge`）和两处 JSX 行渲染，**不触碰键盘状态或 `searchField`**。实施时以包含 Badge 改动的版本为基线即可，两者逻辑正交。

#### 具体改法

**改动 1：`desktop/src/components/ui/SearchField.tsx`（仅 1 行防误伤）**

- `handleKeyDown`（:81）条件改为 `if (onNavigate && !event.nativeEvent.isComposing && (event.key === 'ArrowDown' || event.key === 'ArrowUp'))`。
- 同步更新 `desktop/src/components/ui/` 下 `SearchField` 的测试文件（先 `rg --files desktop/src | rg -i 'SearchField'` 定位），补 `isComposing: true` 时不触发 `onNavigate` 的用例。

**改动 2：`desktop/src/components/controls/ModelSelector.tsx`**

- 新增 `useId()` 派生的 `listboxId` 与选项 DOM id 生成函数 `optionId(index: number) => `${listboxId}-${index}``。
- 新增 `triggerButtonRef = useRef<HTMLButtonElement>(null)` 挂到主触发 `<button>`（:1175）。
- 新增扁平可选项索引（`useMemo`）：
  - runtime 分支：`flatMap((choice) => choice.models.map(model => ({ key: `${choice.providerId ?? 'official'}:${model.id}`, model, choice, onSelect: () => selectModelRow(choice, model) })))`（过滤后列表 `filteredProviderChoices` 顺序即扁平顺序，与视觉顺序一致）。
  - 非 runtime 分支：`filteredAvailableModels.map(model => ({ key: model.id, model, onSelect: ... }))`。
- 状态：`const [activeIndex, setActiveIndex] = useState(-1)`。
  - `useEffect(() => setActiveIndex(-1), [searchQuery, open])`：搜索词变化或重新打开时重置高亮；`open` 变 false 时也重置，下次打开无残留。
  - 滚动副作用（照 `Dropdown.tsx:141`）：`useEffect(() => { if (!open || activeIndex < 0) return; listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[activeIndex]?.scrollIntoView?.({ block: 'nearest' }) }, [open, activeIndex])`（`listRef` 挂到包两组列表的外层滚动容器 :969）。
  - 越界保护：`activeIndex >= flatOptions.length` 时按 `-1` 处理（过滤后列表变短不会指向越界项）。
- 选择动作抽取：把 runtime 选项 `onClick` 里的 effort 归一化逻辑（:995-1035）抽成 `selectRuntimeModel(choice, model)`，把非 runtime 的选择抽成 `selectAvailableModel(model)`；点击 `onClick` 与键盘 Enter 都调用它们，保证行为完全一致。
- 键盘处理函数 `handleSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>)`：
  - `if (event.nativeEvent.isComposing) return`（IME 组字期间 `Enter` 是确认候选词，绝不能选中模型）。
  - `ArrowDown`/`ArrowUp` 由 `SearchField` 的 `onNavigate` 走 `moveActive('down' | 'up')`：`flatOptions.length === 0` 时不动作；`activeIndex < 0` 时 `'down'` → 0、`'up'` → `length - 1`（首项向下进、向上跳到末项，符合 `Dropdown.tsx` 的循环惯例）；之后 `(current + delta + length) % length` 循环。
  - `Home`：`preventDefault`（阻止光标跳输入框开头）→ `setActiveIndex(0)`。
  - `End`：`preventDefault` → `setActiveIndex(flatOptions.length - 1)`。
  - `Enter`：`preventDefault`（阻止触发表单提交）→ `flatOptions[activeIndex]?.onSelect()`（无高亮时不动作，仅搜索不过滤选中）。
  - `Escape`：不在这里处理（交给 `useDismissable` 统一关两层），但 `useDismissable` 的 `onDismiss` 改为 `handleDismiss`：先 `setOpen(false)`，再用 `queueMicrotask` 或 `requestAnimationFrame` 检查 `document.activeElement` 已不在可见弹层内时执行 `triggerButtonRef.current?.focus()`（避免与 Effort 弹层切换冲突）。更稳妥的简单做法：`closeSelector` 中若关闭原因是 Esc/外部点击/选中项（用 `lastCloseReasonRef` 区分，默认 `'dismiss'`），则在 `setOpen(false)` 后聚焦 `triggerButtonRef.current`；Effort 切换分支不调用 `closeSelector`（它直接 `setOpen(false)`），天然不触发焦点归还。
- `SearchField` 调用（:934）增加：
  ```tsx
  onNavigate={moveActive}
  onKeyDown={handleSearchKeyDown}
  controlsId={listboxId}
  activeDescendantId={validActiveIndex >= 0 ? optionId(validActiveIndex) : undefined}
  ```
- 列表容器：runtime 与非 runtime 两个分支的外层容器加 `role="listbox"`、`id={listboxId}`、`aria-label={t('model.configuration')}`（复用已有词条，无需新增 i18n key；若要专门"可选模型列表"词条再补五语言）。每个模型 `<button>` 加 `role="option"`、`id={optionId(index)}`、`aria-selected={isSelected}`、`tabIndex={-1}`（保留原 `onClick` 与 `aria-current`，`isSelected` 高亮样式不变）。注意 `aria-activedescendant` 指向的选项需要有清晰的视觉高亮：在 `className` 中当 `index === validActiveIndex` 时叠加 `bg-[var(--color-surface-hover)]`（或现有 token），**不改鼠标悬停逻辑**（`onMouseEnter` 不改 `activeIndex`，与之前规划"不改变鼠标悬停行为"一致，避免鼠标停在旧位置导致键盘索引乱跳）。

#### 回归测试计划

**1. `desktop/src/components/controls/ModelSelector.test.tsx`（先改既有查询角色，再加新用例）**

- 用脚本或手动核对：把查询**下拉面板内模型行**的 `getByRole('button'...)` / `findByRole('button'...)`（含 `dropdown.getByRole`、`menu.getByRole` 指向模型选项的）替换为 `'option'`，保留触发器、Effort、Configure 按钮为 `'button'`。这一步在改代码后跑全量现有测试验证无漏改。
- 新增 `keyboard navigation` describe：
  - `打开 → 搜索框自动聚焦（非 mobileBrowser）→ ↓ 高亮首项（aria-activedescendant 指向其 id，aria-selected 不变只标当前选中）→ ↓↓ 移动 → Enter 选中并关闭弹窗、焦点回到触发按钮`。
  - `↑` 在无高亮时跳到末项；首项按 `↑` 循环到末项（或按选定契约边界停留——选定循环并在注释/测试中固定）；长列表触发 `scrollIntoView`（在测试里 mock `Element.prototype.scrollIntoView` 断言被调用，因 jsdom 没有实现）。
  - `Home` 跳到首项、`End` 跳到末项，且输入框光标不被移走。
  - 输入新搜索词（`fireEvent.change`）后 `activeDescendantId` 清空；空结果时按 `↓`/`Enter` 不报错、不关闭弹窗、不触发 `onChange`。
  - IME 组合键：`fireEvent.keyDown(input, { key: 'Enter', isComposing: true })` 与 `keyDown(..., { key: 'ArrowDown', isComposing: true })` 不选中、不移动高亮。
  - `Esc` 关闭弹窗且 `document.activeElement` 回到触发按钮；在 Modal 内打开时一次 Esc 不连 Modal 一起关（`stopEscapePropagation` 契约）。
  - runtime scoped 分支（`filteredProviderChoices` 跨两个 provider 分组）：`↓↓` 跨过分组标题落到第二个分组的模型，Enter 调用 `onRuntimeSelectionChange` 且携带正确的 `providerId`/`modelId`/推理档位。
  - 鼠标 `onClick` 选项行为与键盘 Enter 完全一致（断言同一回调载荷）。
  - 窄屏/移动分支（`isMobileBrowser` 或 bottom sheet 渲染分支，参考现有测试如何触发）键盘操作同样有效。

**2. `SearchField` 测试**

- `isComposing: true` 的 `ArrowDown` 不调用 `onNavigate`；普通 `ArrowDown` 仍调用且 `preventDefault`。

#### T3 执行顺序与验证命令

1. 先读 `DESIGN.md` 与 `SearchField.tsx`、`Dropdown.tsx`。
2. 改 `SearchField.tsx` + 测试，跑通 `SearchField` 测试。
3. 改 `ModelSelector.tsx`，同步更新 `ModelSelector.test.tsx` 的 option 角色查询与新增键盘测试。
4. 运行：
   ```bash
   cd desktop && bunx vitest run src/components/controls/ModelSelector.test.tsx src/components/ui/SearchField.test.tsx
   cd desktop && bun run check:desktop
   ```
5. 真实渲染证据（布局/浮层改动按 AGENTS.md 与 DESIGN.md 要求补视觉证据）：`cd desktop && bun run dev` 后开 `/gallery.html` 或用浏览器工具（Playwright MCP 可用）在 1280px 与窄视口（375px）截图验证键盘高亮态可见、六主题对比度不破。若未跑浏览器验证，交付说明里必须如实标"未做真实浏览器渲染验证"。

### T4 微信 `/send` 文件发送 + `/transcode` 媒体转码

**现状**：`adapters/wechat/` 无 `/send`、`/transcode`；命令路由在 `adapters/common/chat-runtime.ts:315` 的 `tryHandleCommand`（集中处理 `/help`、`/status`、`/projects`、`/new`、`/stop`、`/clear`）；出站上传入口 `adapters/wechat/outbound.ts:44` 的 `loadWechatUpload`；媒体类型 `adapters/wechat/media.ts:9` 只分 `image`/`file`，视频按普通文件下载（:34）。

**文件范围**：`adapters/wechat/outbound.ts`、`adapters/wechat/media.ts`、`adapters/common/chat-runtime.ts`（新增命令分支）、`adapters/wechat/__tests__/`。⚠️ 主工作树已改 `adapters/wechat/__tests__/delivery-runtime.test.ts` 与 `migration.test.ts`，实施前需对齐。

**验收点**

- `/send <路径>`：大小校验（复用 `media.ts:80` 的 `IMAGE_MAX_BYTES`/`FILE_MAX_BYTES`）、上传进度、取消、超时、失败原因；**错误信息不泄露本地绝对路径**。
- `/transcode`：FFmpeg 可选；缺依赖或转码失败时保留原文件发送并明确提示，不阻断；转码可取消；临时文件在成功/失败/取消三条路径都要清理。
- 重复消息去重（复用 `adapters/common/message-dedup.ts`）、部分投递查询、重启恢复。
- 不存在的路径、超限、目录、符号链接、无读权限各有明确结果。
- 离线测试：mock transport，不连真实微信。

### T5 无显示器 Linux 服务入口 + 服务器配对命令

**现状**：`src/server/` 无 standalone 入口；`src/main.tsx:4066` 的 `server` 命令包在 `feature('DIRECT_CONNECT')` 内且启动另一套会话服务，不启动 `serverRuntime` + `PublicAccessServer`；`src/server/publicAccess.ts:405` 的 `control()` 要求 `isLocalAccessAuthorized` 本机凭据，`:429` 的 `pairing` 生成 5 分钟配对码（`PAIR_TTL`）。⚠️ 主工作树已改 `src/server/publicAccess.ts` 与 `src/main.tsx`。

**文件范围**：新增 `src/server/standalone*.ts` 及测试；`src/main.tsx` 只加一行子命令路由（由集成负责人统一加）。

**验收点**

- 一条命令启动完整服务并输出桌面「远程主机 → 添加主机」可直接粘贴的配对链接（格式见 `docs/desktop/remote-hosts.md`）。
- `--port`、`--host`、`--public-url`（强制 HTTPS）、独立数据目录。
- 无 Electron 环境下降级：凭据存储、代理、IM sidecar 缺失时的明确行为。
- 重复启动、端口冲突、配置错误、进程异常退出、Ctrl+C、服务重启、令牌轮换、旧客户端能力降级、结构化日志。
- 配对码 5 分钟过期；撤销后令牌失效；离线回环测试，不接真实公网。

### T6 微信视频分析 + 语音回复

**现状**：视频按普通文件下载（`adapters/wechat/media.ts:34`），无抽帧/音轨/转写；`/voice`、`/speak` 零命中；仓库已有语音服务 `src/server/services/voice/`（含 transcribe、catalog、preferences）。

**文件范围**：`adapters/wechat/` 新增分析模块、`src/server/api/voice.ts`（复用，不改契约）、跨平台 TTS 选型说明。

**验收点**

- 视频抽帧 + 音轨提取 + 语音转写；**长视频按预算抽帧与分段转写**，失败不得阻塞普通文字对话。
- TTS 需先做跨平台选型说明（不得照搬上游仅 Windows `System.Speech` 的做法）；五语言 UI 词条。
- 可取消、可超时；临时文件清理；缺 FFmpeg 时清晰降级。

### T7 服务器部署产物

**依赖**：T5 的启动入口与配对命令约定。

**文件范围**：新增 `deploy/`（`Dockerfile`、`docker-compose.yml`、`.env.example`、`install.sh`、`systemd/echoflow-server.service`、`caddy/Caddyfile.example`、`nginx/echoflow.conf.example`）；`docs/desktop/remote-hosts.md` + `docs/en/` 镜像 + `site/src/content/docNavigation.js`。

**验收点**

- `docker compose config` 通过；`bash -n` 通过；回环环境验证 HTTPS 反代 → 配对 → WebSocket 建连。
- 非 root 运行、固定数据卷、只暴露反代端口；网关只绑 `127.0.0.1`；反代 `client_max_body_size` 匹配网关 16 MB 与主端口 2 MB 上限。
- 安装脚本**重复执行不破坏数据**；健康检查、升级备份、失败回滚、只读根文件系统可行性、secrets 注入方式；令牌不写进镜像或命令行历史。

### T8 无头服务器模型登录（手动粘贴回调）+ 服务商设置页入口

**现状**：`src/server/services/remoteHostLogin.ts:99` 的 `createRemoteLogin` 只起本机临时回环监听并轮询等待，无 `submitCallback`；`code#state`、回调 URL 手动提交全仓零命中。

**文件范围**：`src/server/services/remoteHostLogin.ts` + 测试、`src/server/api/remoteHost.ts` + 测试、`src/server/remoteBrowserPolicy.ts`、桌面远程主机管理弹窗、`ProviderSettings` 对应分区、五语言 i18n。

**验收点**

- 完整回调 URL 与 `code#state` 两种输入都能登录成功；**错误 state、重放、过期均拒绝**。
- 同时发起多个服务商登录互不串号；取消与超时释放监听端口与临时状态。
- 敏感参数不进日志、剪贴板提示与错误上报；界面区分等待授权 / 等待粘贴 / 已完成 / 可重试失败。
- 提供 SSH 端口转发方案文案。

### T9 完整技能同步

**现状**：`src/server/services/remoteHostSync.ts:94` 把含脚本/额外文件的技能包降级为"手动设置"。

**文件范围**：`src/server/services/remoteHostSync.ts` + 测试（⚠️ 与 T10 同一文件，串行合入）。

**验收点**

- 用户明确勾选确认后打包；限制总大小与文件数；**拒绝符号链接逃逸与路径穿越**。
- 远端安全解压；冲突预览并保留远端旧版本可回滚；失败续传、幂等重试、撤销后资源清理。
- 跨平台路径、文件名大小写、重复条目、超大目录、损坏压缩包均有明确结果；同步后哈希一致且可执行。

### T10 受限 MCP 配置同步 + 远程 MCP 连接预检

**现状**：`remoteHostSync.ts:28` 明确 headers/代理凭据不传，`:53` 拒绝自由命令行；`preflight` 在 `src/server/api/mcp.ts` 与 `router.ts` 零命中。

**文件范围**：`src/server/services/remoteHostSync.ts`（与 T9 串行）、`src/server/api/mcp.ts` + 测试。

**验收点**

- 允许声明过的安全 `env` 键；**密钥不明文落盘、不同步**。
- 预检覆盖命令、依赖、环境变量、网络与连接结果。
- 变更预览、冲突处理、部分失败续传、幂等重试、版本回滚、撤销后清理。
- 未授权 scope 返回 403。

### T11 远程 IM 管理

**现状**：`/api/adapters` 不在 `publicAccess.ts` 公共网关白名单，远程改不了 IM 配置；`remoteHostIm.ts` 依赖桌面 sidecar IPC。

**文件范围**：`src/server/services/remoteHostIm.ts`、`src/server/publicAccess.ts` 白名单、`src/server/api/adapters*.ts` + 测试。

**验收点**

- 最小权限 scope 的只读状态查询与受限启停/配置接口；纳入网关白名单与审计日志。
- 无桌面 sidecar 时用进程内 adapter 运行时；未授权 scope 返回 403。

### T12 外部 Chrome CDP 连接 + 远程浏览器设置授权

**现状**：`src/server/services/systemBrowser.ts:113` 的 `createSystemBrowserDriver` 只接受 `executable`/`headless`，走 `--remote-debugging-pipe`（:122），不接受外部 CDP 地址；`src/server/api/sessionWorkspaceBrowser.ts` 使远程端修改 Browser Use 开关返回 403，且在 `publicAccess.ts` 中固定 `local: false`。

**文件范围**：`src/server/api/sessionWorkspaceBrowser.ts` + 测试、`src/server/services/browserSessions.ts`、`src/server/services/systemBrowser.ts`、桌面 Browser Use 设置面板。

**验收点**

- 仅允许用户显式添加的 CDP 地址；校验版本探测响应；**防 SSRF 打内网元数据接口**。
- 按设备 grant 校验可远程修改的设置项（不得简单把 `local` 改成 `true`）。
- 连接生命周期可观察：断开、浏览器崩溃、版本不兼容、标签关闭、权限撤销均释放 CDP 会话与订阅。
- **远程 Computer Use 桌面 GUI 输入仍被公共网关禁止，不得顺带放开**。

### T13 独立浏览器实况窗口 + 操作轨迹与回放

**现状**：`liveView`/`popout`/`cursorTrack`/`keyframe` 零命中；`browserSessions.ts:161` 的 `replay` 是地址历史重放，不是操作轨迹。

**文件范围**：`src/server/services/browserSessions.ts`、桌面 workbench 浏览器组件、跨端状态。

**验收点**

- 弹出实时画面、断线遮罩、自动重连；**画面失效后禁止继续发送操作**。
- 光标轨迹、实时小窗、关键帧回放；跨端一致状态。

### T14 手机自动找回主机新地址

**现状**：`mobile/src/core/hostLink.ts` 的 `Tunnel` 是 P2P 通道（:79、:163），无按已配对设备凭据查询新公网地址的端点；`desktop/electron/services/cloudflareTunnel.ts:194` 有 `startCloudflareTunnel` 但无地址迁移通知。

**文件范围**：`desktop/electron/services/cloudflareTunnel.ts`、`src/server/publicAccess.ts`、`mobile/src/core/hostLink.ts`、`docs/desktop/remote.md`（改"隧道重建需重新扫码"描述）+ 英文镜像。

**验收点**

- 已配对手机无需重新扫码即可恢复；**未持设备令牌者查不到新地址**。
- 旧推送与迟到地址更新不覆盖新地址；桌面休眠、手机换网、后台回前台、多主机、连续两次换域名、旧域名被第三方接管、长期离线均有明确状态。
- 自动恢复进度与最终需人工重配的明确提示。

### T15 远程主机入口整合

**现状**：`shareThisMachine`/`pairingLink`/`qrCode`/`publicUrl` 在桌面远程主机页零命中。

**文件范围**：桌面远程主机页组件、五语言 i18n。

**验收点**：远程主机页直接提供共享本机、复制配对链接、二维码、自定义公开地址；窄屏可用、键盘可达。

### T16 Antigravity 附件 / 延迟技能 / 执行中提问

**现状**：`attachment`/`elicitation`/`deferredSkill` 在 `src/server/services/antigravity*.ts` 与 `src/server/backends/` 零命中。

**文件范围**：`src/server/services/antigravityLocalTools.ts`、`antigravitySessionReferences.ts`、`src/server/backends/`、相关测试。

**验收点**

- 图片及其他允许附件的上传、传递、恢复与失败提示。
- 按会话能力发现和调用技能；**恢复会话后保持一致**。
- 多问题交互、逐题附件、执行中补充指令、取消。

### T17 完整侧聊与 Fork

**现状**：`src/server/services/sideChatRegistry.ts` 存在但未完整接入 ACP 分派。

**文件范围**：`src/server/services/sideChatRegistry.ts`、`src/server/api/sideChats.ts`、`src/server/ws/handler.ts` + 测试。

**验收点**：侧聊固定父上下文与文件根；Fork 使用独立身份、计量与持久化记录。

### T18 文件写前写后快照

**现状**：`snapshot` 在 `src/server/services/` 只命中 mobilePush、desktopUiPreferences、teamWatcher、boundedSessionHistory、antigravityStats，无会话文件变更快照。

**文件范围**：新增快照服务 + `src/server/api/` 路由 + 测试。

**验收点**：会话文件变更快照、查看、恢复；**非 Git 目录场景**；存储上限与清理策略。

### T19 团队锁与异常恢复 + Native Swarm 与 Workflow 历史

**现状**：`src/utils/swarm/teamLockLifecycle.test.ts` 已覆盖 `ECOMPROMISED` 续期失败；生产路径是否"续期失败即停写、重获锁先核对已接受操作"需核实。

**文件范围**：`src/utils/swarm/`、`src/server/services/teamService.ts`、`src/server/services/teamWatcher.ts` + 测试。

**验收点**：锁续期失败停止写入；重新获得锁后先核对已接受操作，**避免重复执行**；统一成员事件、暂停恢复、历史重建、归档去重、跨端终态。

### T20 Git/PR/CI 工作台收尾

**现状**：`pullRequest`/`checkRun`/`ciStatus` 在 `src/server/api/` 零命中。

**文件范围**：`src/server/api/` Git 相关路由、桌面 Git 工作台组件 + 测试。

**验收点**：统一分支、提交、PR、检查运行与部分 Diff 状态；**及时处理切分支与仓库初始化**。

### T21 系统浏览器驱动与逐标签接管

**现状**：`systemBrowser.ts:11` 有 `findSystemBrowser()`、`:113` 有 `createSystemBrowserDriver`，但无用户选择与逐标签接管。

**文件范围**：`src/server/services/systemBrowser.ts`、桌面浏览器设置 + 测试。

**验收点**：支持用户选择的系统浏览器；逐标签接管；标签归属与资源释放。

### T22 手机端完整工作台 + 跨端项目与 Git 展示

**现状**：`mobile/src/app/` 已有 `changes.tsx`、`diff.tsx`、`files.tsx`、`hosts.tsx`、`models.tsx`、`providers.tsx`、`schedule/`，无技能、输入优化、Workflow、Git、浏览器、远程主机的完整展示。

**文件范围**：`mobile/src/app/`（只放路由）、`mobile/src/core/`、组件。

**验收点**：手机端可查看项目、工作树、分支、Diff、PR、CI 结果；补齐技能、输入优化、Workflow、Git、浏览器与远程主机。**安装移动依赖须明确授权**；Expo 依赖用 `bunx expo install`。

### T23 微信通道状态面板

**现状**：`getChannelStatus`/`reconnectChannel` 全仓零命中。

**文件范围**：`adapters/wechat/runtime.ts`、`src/server/api/` 适配器状态路由、`desktop/src/pages/AdapterSettings.tsx`、五语言 i18n。

**验收点**：显示在线、重连中、认证失效、最近收发时间与错误原因；支持手动重新连接；**`/api/adapters` 仍不放进公共网关**；断网/重连/认证失效状态切换正确。

### T24 IM 项目范围提示补齐

**现状**：`adapters/common/project-selection-router.ts:17` 的 `scopeNotice` 已区分全部被过滤（:27）、非法编号（:28）、部分过滤（:29）、同名歧义（:85）；**未覆盖"无项目"与"非法路径"**。

**文件范围**：`adapters/common/project-selection-router.ts`、`adapters/common/session-selection.ts` + 测试。

**验收点**：补齐无项目、非法路径两类，并提供可操作的修复指引。

### T25 模型能力与不可用原因展示

**现状**：`unavailableReason`/`disabledReason`/`capability` 在 `ModelSelector.tsx` 与 `types/settings.ts` 零命中；模型行只渲染 `name`/`description`/`badge`。

**文件范围**：`desktop/src/components/controls/ModelSelector.tsx`、`desktop/src/types/settings.ts`、五语言 i18n（⚠️ 与 T3 同一文件，建议合并实施）。

**验收点**：选择器中清楚显示模型来源、能力、限制及不可选原因；选择后同步显示。

### T26 服务商预设扩展（OpenRouter 等）

**前置**：**需产品确认第三方默认预设范围**（决策 D4）。

**文件范围**：`src/server/config/providerPresets.json`、`desktop/src/config/providerPresets.test.ts`。

**验收点**：内置预设、模型发现、鉴权、推理参数映射；不夹带个人品牌或赞助配置。

### T27 自定义主题工坊（桌面 UI 接线）

**现状**：后端已具备 `ThemeDiy` 工具（`antigravityThemeDiyBridge.ts`，inspect/preview/save）、`themeSchema.ts` 的 `themeContrast`（:96）与导入校验、`themeService.ts` 的 `ThemeService`（:142）；**桌面 UI 零命中**，`ThemeRuntime.tsx` 只认 `data-custom-theme`。

**文件范围**：`desktop/src/features/theme/`、新增主题工坊组件、`desktop/src/dev/ComponentGallery.tsx`、五语言 i18n。

**验收点**：主题预览、自然语言编辑、导入导出、撤销、对比度检查、跨主机隔离；六主题可解析、对比度 ≥4.5:1（`theme/contrast.test.ts`）；键盘可达、窄屏可用。

### T28 Windows ARM64 安装与升级 + 六平台正式升级验收

**现状**：需核实停写清单与原生安装现状。

**文件范围**：`desktop/scripts/`、`desktop/build/`、`scripts/pr/windows-installer-*.test.ts`、发布文档。

**验收点**：停写清单、原生安装、旧版升级、恢复验证；六平台（Windows/macOS/Linux 各架构）全新安装、旧版升级、数据保留与正式更新源。**发布相关操作须明确授权**。

### 需产品决策的项（决策前不派单）

- **D1 远程授权是否持久化**：`publicAccess.ts` 的 grants 仅存内存、重启清零，UI 与文档均明示如此。持久化属产品契约变更。
- **D2 切换远程主机后的本地后台策略**：是否在本机无任务时停止本地服务（避免打断本机后台定时任务）。
- **D3 局域网或 Tailscale 直连**：远程配对网关强制 HTTPS 且只绑 `127.0.0.1`，这是安全边界；支持明文 HTTP 需先设计证书或受信 overlay 方案。
- **D4 第三方内置服务商范围**：见 T26。

## 五、验证与交付约定

- 定向测试先行，再跑 `bun run check:impact` 路由出的相关检查；WSL 不跑全量 `bun run verify`。
- **测试环境前提（已核实）**：独立工作树 `/home/zjx/WorkSpace/echoflow-backlog-plan` **没有 `node_modules`**（根、`desktop/`、`adapters/` 都没有），直接跑 `bun test` 会缺依赖；而主工作树 `/home/zjx/WorkSpace/EchoFlow-ClaudeCode` 已有完整依赖（`node_modules` 442 个包，`desktop/`、`adapters/` 也有），且两边 `bun.lock` 逐字节一致（`package.json` 只差包名、bin 和 scripts，**依赖声明相同**）。离线跑测试的零安装做法：在独立工作树执行 `ln -s /home/zjx/WorkSpace/EchoFlow-ClaudeCode/node_modules node_modules`（`desktop/`、`adapters/` 同理软链），不跑 `bun install`、不联网下载依赖。若后续改了 `package.json` 依赖，必须重新评估，不能沿用主工作树依赖。
- 测试一律使用临时 `HOME`/`CLAUDE_CONFIG_DIR`、假凭据与 mock/回环，不触碰真实用户状态，不消耗真实模型额度。
- 交付前检查 `git diff --check`、`git diff`、`git status --short`。
- 不 commit、不 push、不建分支、不合并，除非用户明确授权。
- 如实区分通过 / 失败 / 跳过 / 未验证；live 模型检查与真实公网联调属"未验证"。

## 五之二、批次编排与并行边界

**同一文件同一时刻只有一名写入者。** 下列文件被多个任务共享，必须串行或由集成负责人统一合入：

| 共享文件 | 涉及任务 |
| --- | --- |
| `src/server/services/sessionCollaborationService.ts` | T1（独占） |
| `desktop/src/components/controls/ModelSelector.tsx` | T3、T25 → **建议合并为一次实施** |
| `src/server/services/remoteHostSync.ts` | T9、T10 → 串行 |
| `src/server/publicAccess.ts` | T5、T11、T14（⚠️ 主工作树在途改动） |
| `src/main.tsx` | T5（只加一行路由，由集成负责人加） |
| `src/server/services/browserSessions.ts` | T12、T13 → 串行 |
| `src/server/services/systemBrowser.ts` | T12、T21 → 串行 |
| `adapters/common/chat-runtime.ts` | T4（新增命令分支） |
| `adapters/wechat/*` | T4、T6、T23 → 串行（⚠️ 主工作树已改测试） |
| 五语言 i18n | T3、T8、T15、T23、T25、T27 → 由桌面负责人收口 |

### 批次划分

- **第 1 批（无共享文件冲突，可并行）**：T1（安全，最高优先）、T2（计量）、T24（IM 范围提示补齐）、T19（团队锁）、T18（文件快照）。
- **第 2 批（依赖第 1 批或需串行）**：T3+T25（模型选择器合并）、T4（微信 `/send`）、T8（远程登录）、T20（Git/PR/CI）、T27（主题工坊 UI）。
- **第 3 批（跨端或需前置）**：T5（无头服务入口）→ T7（部署产物）；T9 → T10（远程同步串行）；T12 → T13（浏览器串行）；T14（隧道地址找回）、T15（远程主机入口）、T16、T17、T21、T22、T23、T26、T28。
- **决策阻塞**：D1–D4 未定前，T26 不实施；D1 影响 T11、T14 的授权模型；D3 影响 T5 的 `--public-url` 约束。

### 每批的验证入口

- 服务端改动：`bun test <定向文件>` → `bun run check:impact`。
- 桌面改动：`cd desktop && bun run check:desktop`（含 lint、test、build）。
- 适配器改动：`cd adapters && bun test`。
- 跨端或持久化形状变化：`bun run check:persistence-upgrade`。
- 部署产物：`docker compose config`、`bash -n`、回环联调。
- WSL 不跑全量 `bun run verify`，交给 GitHub Actions。

## 六、风险与待确认

1. **T1 语义已定为选法 A（只读）**：用户 `@` 引用一个会话 = 只允许 AI 看它的内容，不允许 AI 往里发消息或把它跑起来。`send` 到仅引用会话返回 403 且无任何副作用；`SessionCollaborationTool.ts:24` 的 `SendSessionMessage` 描述须同步删掉"用户明确引用过的会话"，与 `sessionReferenceContext.ts:41` 的提示词一致。已确认，后续若要放开再单独决策。
2. **T2 别名一致性**：`prompts.ts:123` 的 `fable` 别名与 `claudeOfficialRuntime.ts:4` 的官方默认 fable 不一致（5.1 vs 5.2）。本项只保证两处不再矛盾，具体指向由实现时按"官方默认 fable 为 5.2"统一。
3. **T2 缓存写 1h TTL 低估**：现有 `ModelCosts` 结构无法区分 5m/1h 写入价，按 5m 计价会低估 1h 写入成本。已在 T2 步骤 2 记为已知偏差，不在本次扩大改动面。
4. **T3 与在途改动冲突**：主工作树正在改 `ModelSelector.tsx`（相对 `origin/main` +42/−6），实施前需确认以哪一侧为基线。
5. **本规划基于 `origin/main` `e5a3f212`**，主工作树的未提交改动未纳入分析；实施前需确认这些改动是否已包含相关修复。
