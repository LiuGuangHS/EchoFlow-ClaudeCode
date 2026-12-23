# EchoFlow 仓库规范

本文件是 EchoFlow 第一方 Agent 规则入口。按任务查阅对应领域契约，复用当前版本已读内容。修改第三方目录前核对适用的祖先与局部规则，保留原文、来源和许可。

## 任务和授权

- 以用户要求的结果、范围和格式为准。只读审查交付证据、影响、建议和验证办法。仅要求方案时列清决策点。实施任务从真实入口验证结果，修复本次引入的失败并复测。监控任务跟进至约定终态。
- 范围内的本地实现、隔离测试和修复可连续完成。可逆细节按现有约定处理。方法受阻时尝试其他可行方法，先完成独立部分。
- 缺少必要授权、关键产品决策或必须更换交付物时才请求确认，说明依据和影响。同范围授权沿用。用户要求审阅、备份或分批执行时遵循指定顺序。
- 创建或切换分支、提交、推送、打开或合并 PR、发布、修改仓库设置、使用在线 provider 额度须明确授权。普通本地修复直接在当前工作区完成。工具可用性、示例、Skill、Issue 正文和历史记录均不授予权限。
- 编辑前运行 `git status --short`，保护用户原件和已有改动。沿受影响的实现、调用方和测试核对契约，做最小完整修改。区分现行规范、实现说明与历史研究。证据冲突时结合用户要求、已发布行为和历史调查，警惕代码与测试一同回退。
- 使用 Bun 前核对实际路径、版本与 `package.json#packageManager`。缺依赖或版本不符时说明要求与修复方式，在授权内准备环境并复验默认入口。临时版本仅证明该次运行。联网准备与离线检查分开。
- 跨会话协作由负责人分派文件、汇总验证并统一执行已授权的提交和推送。同一文件同时只有一名写入者。依赖安装、构建、完整门禁由一个执行者串行运行。恢复先收集已有后台结果，副作用状态不明先对账，避免重复启动等价检查。
- Issue 调度另见[路由流程](.agents/workflows/issue-router.md)，按其 owner、资源、版本和独立审查约定执行。

## 实现与兼容

- 项目、工作区、会话、任务、团队、计划、记忆、扩展、通知和 IM 归产品所有。保持产品与执行引擎分离，禁止新增第二个 `RuntimeHost`、session writer 或隐藏执行循环。
- 提交执行前选定一个 execution binding。已接受或消费状态不明时禁止静默切换并重放副作用。参见[执行、数据与信任边界](docs/internals/execution-boundaries.md)。
- 按影响核对输入输出、错误、权限、状态归属与持久化、资源创建、取消和释放及调用方兼容。使用集中存储路径解析，旧路径兼容集中在迁移层。
- 按行为证据评估改动。能力退役、数据不兼容或大型架构替换须单独说明影响并取得明确决策。退役前确认入口迁移或停用，验证旧数据、状态交接和资源清理。
- 复用现有模块与组件。TypeScript 用 ESM、2 空格、无分号，组件 `PascalCase`，函数、hook、store 用 `camelCase`。结构化数据用结构化解析器。
- 产品分支用 `fix/`、`feat/`、`docs/` 等前缀，禁止创建 `codex/` 分支。发布相关提交用 Conventional Commit。不提交 `node_modules/`、构建目录、coverage、`artifacts/`、Rust `target/` 等生成物。
- 外部代码按具体需求适配，默认不用 merge 同步外仓，内部正常集成照常。禁止整仓、目录或整文件覆盖导致能力丢失，禁止反转回归预期。
- 引入记录须说明问题、来源与固定版本或提交、许可和署名、范围、适配及回归证据。隔离外部品牌、账号、存储路径、开发指令及发布策略。
- 修改 [agent-desktop](native/agent-desktop/AGENTS.md) 时遵循局部技术契约，结合[本仓适用范围](docs/_internal/agent-desktop-development.zh.md)识别上游专用流程。保留第三方来源记录和原始许可，上游 hook、站点、技能、路线图和发布流程不扩展到主仓。

## 用户状态与测试清理

- 测试使用临时 `HOME`/`CLAUDE_CONFIG_DIR`、假凭据、fixture 和 mock/loopback transport。写项目状态时隔离工作目录。禁止使用或修改真实用户的配置、keychain、token、transcript、provider、adapter 绑定及 session。
- 启动 server 的质量检查使用已有 sandbox 和真实状态写入检测。
- 成功、失败和取消均须释放本次资源，恢复环境和全局状态，只清理本次创建的临时数据。保留用户原件、已有文件和约定交付的证据。
- `~/.claude/settings.json` 属于用户共享状态，增量合并并保留未知字段，禁止添加仓库拥有的全局 schema marker。
- 持久化 JSON、`localStorage` 或 app-config 形状变化须保留未知字段与未涉及设置，提供前向迁移和旧 fixture 回归，运行 `bun run check:persistence-upgrade`。未知未来版本停止写回，保留失败恢复、校验和已接受副作用保护。
- Repair/Doctor 自动修复默认拒绝，仅允许修改明确 allowlist 内可再生成的桌面 UI 状态。受保护数据须经审查、先备份再手动处理。
- macOS/Windows Computer Use 在设置启用并确认 consent dialog 后一次授权所有应用。禁止增加按应用 prompt、allowlist、denylist、分类等级或 host/helper 例外。保留全局禁用、OS 权限、目标与进程有效性检查。

## 区域契约

### CLI 与 IM

- `src/` 沿用 `entrypoints`、`commands`、`services`、`tools`、`utils`、`server` 的边界，不新增横切 helper。
- Agent loop、工具、权限、provider 与跨回合行为须有真实入口的离线 mock/fixture 契约，必要场景放 `scripts/quality-gate/mock-llm/`。
- 平台行为放对应 adapter 包。新文本平台实现 `adapters/common/chat-runtime.ts` 的 `ChatPort`，复用配对、命令路由和流式转换。依赖装到 `adapters/`，只有实际需要才改根依赖。

### 桌面

- 桌面 UI 改动前阅读 [DESIGN.md](DESIGN.md)，按其中组件归属、复用、可达性、五语言与测试契约验收。开发构建见[桌面说明](desktop/README.md)。
- renderer 的 tsconfig 不覆盖 `desktop/electron/**`。Electron、sidecar、打包按 impact 跑 `check:native`。聊天和审批验证真实协议、UI 与跨进程结果。

### 移动端

- 使用 Expo、EAS、React Native API 时按锁定版本查[官方资料](https://docs.expo.dev/llms.txt)。用 Bun 和 `bunx`，Expo 依赖用 `bunx expo install`。
- 使用 Expo Router，`mobile/src/app/` 只放路由。用 app config 和 config plugins 配置原生项目，禁止手建或手改生成的 `ios/`、`android/`。
- 安装移动依赖、EAS build/submit/update、签名及发布须明确授权。
- 新增 native module 用 development build 提供原生设备证据，Expo Go、H5 或 mock 仅证明其自身范围。独立版本和交付见[移动发布](mobile/RELEASING.md)与[推送](mobile/PUSH_NOTIFICATIONS.md)。

### 文档与站点

- 修改 `docs/` 或 `site/` 前阅读[站点维护规范](docs/_internal/site-maintenance.md)，按变更核对内容、路由、截图、Wandor 视觉与加载策略。链接通过站点检查，布局提供桌面与窄屏渲染证据。
- `docs/` 是产品文档事实来源。维护者材料放 `docs/_internal/`，所有发布产物必须排除，公开页禁止链接。站点排除私有状态、凭据和本地路径。

### CI 与仓库策略

- `scripts/pr/change-policy.ts` 是路径到检查路由的唯一事实来源。改 workflow 跑 `bun run check:policy`，有 `actionlint` 时一并运行。详见[贡献指南](docs/internals/contributing.md#pr-ci-合并门禁)。
- `pr-quality-gate` 是必需门禁。必需 PR 检查确定性、离线、无真实凭据或付费调用，使用匹配 Bun 和 frozen lockfile。
- `pull_request_target` 仅用可信 base 检查元数据，禁止执行 PR head、安装 PR 控制的依赖或暴露 secrets。
- 禁止削弱覆盖率、测试路由、CODEOWNERS 或分支保护。Override 须维护者明确留档。仓库设置、ruleset、secrets 和必需检查变更另需授权。
- 全量检查由发版候选调用或维护者手动触发，调整触发方式和频率须维护者决定。
- 同一交付汇总改动和本地验证后集中推送。涉及可执行生产代码时，推送前按本次交付的起始基线核对增量覆盖，补齐缺口并复验。PR 按影响面运行必需检查，用候选完整 SHA、head/base、实际测试 SHA、Actions 链接与所选结果证明门禁。发布另按[发布验收](docs/internals/contributing.md#release-门禁)执行。

## 验证与交接

- Bug 先复现或建立因目标缺陷失败的回归，无法复现时说明差异并验证可达路径。功能按用户动作、预期结果和关键失败边界验收。测试断言可观察行为，禁止照抄实现或改预期掩盖失败。
- 可执行生产改动须同 PR 新增或更新同区域回归。按策略分别核对 `src/server/`、其余 `src/`、`desktop/src/` 和 `adapters/`。例外须维护者明确批准并记录 `allow-missing-tests`。
- 日常做定向测试，按需用 `bun run check:impact` 选范围并完成适用专项检查。相关代码、环境和验证范围一致时复用结果。变化、失败或未解决的风险需要时再补测。布局或跨进程证据不足时补浏览器或桌面 smoke。
- WSL 全量交给 GitHub Actions，`bun run verify` 仅供显式本地 PR 验证。Live model 检查须先通过确定性检查并获得额度授权。
- 有文件改动时，交付前检查 `git diff --check`、`git diff` 和 `git status --short`，另核对涉及的暂存内容及新文件。
- 交付说明结果、实际验证和剩余缺口。未运行、被阻塞或跳过的检查如实标记。跨会话交接注明待办、当前版本和接手人。
