---
title: 手机版独立运行制作方案
nav_title: 手机独立运行
description: Android 本机执行、连接电脑双模式的开发顺序、资源交付及真机验收。
order: 0
---

# 手机版独立运行制作方案

首版目标是让用户在电脑关机时，用 Android 手机新建项目、选择在线模型、审批一次文件修改，重启后继续同一个会话。用户也可以随时选择已配对电脑，处理那台电脑上的任务。

**状态**　Android 实验 APK 由 GitHub Actions 的 [Build Mobile (Dev)](../../.github/workflows/build-mobile-dev.yml) 构建。A 阶段已完成 Linux 对照实验、Android 核心交叉编译、Expo 原生工程生成和 Android JS 导出。Actions 首次运行、Kotlin 编译、APK 和真机验收待完成。研究基线为 `a46c5d4d3920` 加当时工作区改动，移动端 0.1.7、Expo 58.0.17、React Native 0.88.0、Bun 1.4.3。开发前先读[移动端维护资料](mobile-maintenance.md)、[执行与数据边界](../internals/execution-boundaries.md)和[仓库规范](../../AGENTS.md)。

## 首版怎么用

1. 新安装的用户看到「在此手机运行」和「连接电脑」。升级用户进入原来选中的电脑，可从设备列表选择「此手机」。不支持本机运行的设备仍可扫码或手动连接。
2. 第一次选择「此手机」时启动内置核心，展示启动状态。准备好后，用户选择服务商、填写 API 地址和密钥、选择模型。页面明确显示「任务在此手机执行，模型请求需要联网」，并说明哪些内容会发给服务商。
3. 用户新建项目，或通过系统文件选择器把文件复制进项目。首次导入显示副本位置，原文件由用户主动导出时更新。默认工作区在应用私有目录。
4. 用户发出「把这份会议纪要整理成待办清单，保存为 tasks.md」。界面显示执行设备、修改内容和审批动作。批准后可以查看、导出文件，拒绝后可以继续对话。
5. 切换设备时，原任务留在发起设备。待审批、草稿、会话和附件按设备区分。用户返回原设备时先同步状态，送达结果不明时由用户核对后再决定是否重试。
6. 「设置 → 运行环境」显示内置核心版本、存储占用和可用能力，提供停止、重新启动和诊断。启动失败显示失败环节、重试和「连接电脑」。只有用户选择连接后才切换设备。

## 排期与决策点

按一名熟悉仓库的开发者、已有可用 ARM64 真机和构建环境估算。下表为工程工作量，设备准备、签名授权、外部构建排队及平台方案改选单独计算。

| 阶段 | 交付物 | 预计人日 | 通过条件 |
| --- | --- | ---: | --- |
| A 内置核心实验 | 能在手机自启动的 ARM64 实验包及测量表 | 3–5 | 应用进程能启动 Server，Server 能启动 CLI，手机独立完成一次审批写入 |
| B 设备与会话 | 本机与已配对电脑切换、恢复和停止 | 3–5 | 双设备同名会话、断线及进程回收后，审批与写入归属正确 |
| C 独立工作台 | 本机模型配置、项目、文件导入和导出 | 4–6 | 全新安装后只操作手机即可完成上述用户流程 |
| D 候选验收 | 可复现的 Android 构建、升级和回归记录 | 3–5 | 无开发服务器依赖，真机证据齐全，远程模式回归通过 |
| E 可选数据包 | 下载源选择、本地导入、续传、校验和清理 | 3–5 | 同一资料包可通过链接和本地文件安装，失败时旧版本可用 |

**首个决策点在 A 结束。** 先投入 3–5 人日验证最大的技术风险。通过后再按 A–D 共 13–21 人日安排首版。E 可随首个实际资料包交付。端侧推理、Git 和通用命令环境分别验证后估时。

若内置核心能运行但安装增量过大，先测按处理器架构分发能节省多少空间。若仍需减小首次下载量，再评估从轻量版升级到同一应用的完整版。升级前核对包名、签名、版本及后续更新渠道，避免下一次常规更新移除现有本机能力。用户可下载或从本地选择经过验证的安装包，交由系统完成安装。是否维护两种包需结合实测数据单独决定。

### 已有证据和待验证项

- 已使用官方 `bun-linux-aarch64-android.zip` 做过临时交叉编译，SHA-256 为 `e8848b6c67769ef1dcf932c1aabafbeaefdea0dd98f715e9455424998242deda`。含 Server 和 CLI 的 ARM64 原型为 115,152,072 字节，单文件 ZIP 为 44,140,849 字节。完整 APK 体积增量及安装占用需用同条件基线实测。
- 早期 WSL 原型使用过模拟 Anthropic Messages 与 Chat Completions，待审批断线后恢复同一请求，重启恢复 10 条消息，恢复期间新增模型请求为零。本轮固定回归使用本机模拟 Anthropic Messages，覆盖允许、拒绝、等待审批时结束三种分支。持久化与重启恢复留在 B 阶段验证。
- Android 运行时属于 Bun 实验性支持。Android 进程启动、16 KiB 页面兼容、原生网络、系统回收、真实模型服务均待真机验证。iOS 另行评估内置执行和文件授权。

## A　先做一台手机能跑通的实验包

### 在 GitHub Actions 构建和下载

1. 首次在已授权的 `feat/mobile-local-runtime` 分支推送实验源码与工作流，触发 `Build Mobile (Dev)`。工作流进入默认分支后，也可在 Actions 页面选择该工作流，用 `Run workflow` 指定待测分支。
2. GitHub 的 Ubuntu 构建机按锁文件安装依赖，校验 Android Bun，运行审批回归、Expo 预构建、Kotlin 测试和 Gradle Release 打包。实验包使用 Expo 模板测试签名，内置 JS 和 ARM64 核心。正式发布另走 `Release Mobile`。
3. 在对应提交的运行页面打开 Artifacts，下载 `agentmates-localtest-arm64-<提交 SHA>`，保留期为 7 天。解压后执行 `sha256sum -c SHA256SUMS`，把 `agentmates-localtest-arm64.apk` 装到 ARM64 测试机。核心摘要见 `runtime-manifest.json`。
4. 在手机关闭外网后启动，选择「运行本机测试」。分别批准、拒绝和在待审批时结束测试。记录对应的 Actions 运行、手机型号、系统版本和各次结果。

### A0　先在开发机跑通建会话和首轮同步

在仓库根目录核对 Bun 1.4.3 和现有依赖后，运行下方命令。它让服务自己分配端口，在临时项目中创建会话，使用手机版真实的 [ApiClient](../../mobile/src/core/client.ts) 和 [SessionTransport](../../mobile/src/core/sessionTransport.ts) 等待历史与 WebSocket 状态同步。成功输出 `PASS mobile-session-ready`。这一步无需安装 Android 工具或配置模型。

示例在 WSL Linux x64 验证通过。这里借用 `lan` 的请求头构造方式，直接访问有认证的状态接口。测试范围止于会话就绪。完整编译、首轮消息、工具与清理检查见 A1。

<details>
<summary>在仓库根目录运行的隔离示例</summary>

```bash
bun --no-env-file --no-install - <<'TS'
import assert from 'node:assert/strict'
import { createQualityGateSandbox, realUserConfigDir } from './scripts/quality-gate/sandbox'

const box = createQualityGateSandbox({
  label: 'mobile-start',
  source: { PATH: process.env.PATH },
  sourceConfigDir: realUserConfigDir(),
  envOverrides: {
    PROBE_ROOT: process.cwd(),
    ECHOFLOW_LOCAL_ACCESS_TOKEN: crypto.randomUUID(),
    SERVER_AUTH_REQUIRED: '1',
    ECHOFLOW_SKIP_DOTENV: '1',
    NODE_ENV: 'test',
  },
})
try {
  const result = Bun.spawnSync([process.execPath, '--no-env-file', '--no-install', '-e', `
    import assert from 'node:assert/strict'
    import { mkdirSync } from 'node:fs'
    const root = process.env.PROBE_ROOT
    await import(root + '/preload.ts')
    const { startServer } = await import(root + '/src/server/index.ts')
    const { ApiClient } = await import(root + '/mobile/src/core/client.ts')
    const { SessionTransport } = await import(root + '/mobile/src/core/sessionTransport.ts')
    const { newStreamId } = await import(root + '/mobile/src/core/resumableStream.ts')
    const credential = process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN
    let transport
    const server = startServer(0, '127.0.0.1')
    try {
      const url = 'http://127.0.0.1:' + server.port
      const host = { id: 'probe', name: '手机测试', url, auth: 'lan' }
      const client = new ApiClient(host, credential)
      assert.equal((await client.get('/api/status')).status, 'ok')
      const workDir = process.cwd() + '/project'
      mkdirSync(workDir)
      const { sessionId } = await client.createSession({ workDir })
      assert.ok(sessionId)
      const { sessions } = await client.listSessions()
      assert.ok(sessions.some(session => session.id === sessionId))
      await new Promise((resolve, reject) => {
        transport = new SessionTransport({
          client, credential, sessionId, platform: 'native',
          socketFactory: ({ url, headers }) => new WebSocket(url, { headers }),
          newStreamId: () => newStreamId(crypto),
          onState() {},
          onConnection(state) {
            if (state === 'ready') resolve()
            if (state === 'pairing_required') reject(Error('意外进入电脑配对'))
          },
          onError: reject,
        })
        transport.start()
      })
      console.log('PASS mobile-session-ready')
    } finally {
      transport?.dispose()
      process.kill(process.pid, 'SIGTERM')
    }
  `], { cwd: box.home, env: box.env, timeout: 30_000 })
  if (!result.success) throw Error(result.stderr.toString() || '启动测试未完成')
  assert.match(result.stdout.toString(), /PASS mobile-session-ready/)
} finally {
  const changes = box.detectUserStateMutations()
  box.cleanup()
  assert.deepEqual(changes, [])
}
console.log('PASS mobile-session-ready')
TS
```

</details>

如果状态请求失败，先看启动时的实际端口和凭据是否属于同一个进程。能列出会话却一直无法进入 `ready` 时，分别核对历史请求、WebSocket 连接、会话快照和审批快照。若只在发送首条消息后失败，优先查 CLI 路径、工作目录和 SDK 连接。

### A1　准备可复现的运行核心

- [x] [离线编译入口](../../scripts/build-mobile-runtime.ts) 使用固定版本和输入摘要。输出目录包含可执行文件和 `manifest.json`，清单记录输入及产物摘要、字节数、目标和外部依赖。每次编译应使用新目录。实验入口只编译 Server、CLI 和回环模拟模型需要的模块。
- [x] [配置插件](../../mobile/plugins/withLocalRuntime.js) 在 Expo 生成的 Android 应用源集中写入已校验的 `arm64-v8a/libagentmates-sidecar.so`。[构建回归](../../mobile/plugins/localRuntimeBuild.test.ts) 覆盖缺件、架构、输入摘要、产物变更和重复生成。实验包名为 `com.echoflow.agentmates.mobile.localtest`。不设置实验路径时生成普通包，去掉实验核心。
- [x] [Kotlin 模块](../../mobile/modules/echoflow-local-runtime/index.ts) 已接入原生启动、私有测试目录、实例凭据和退出清理。Android 未配对欢迎页在检测到内置核心后显示「运行本机测试」。[测试页](../../mobile/src/ui/home/LocalRuntimeTest.tsx) 复用聊天传输和差异预览，仅允许确认固定文件。设备实测待完成。

**联网准备**　从 [Oven 的 Bun 1.4.3 官方发布](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.3) 取 `bun-linux-aarch64-android.zip`，核对上文压缩包摘要，提取 `bun-linux-aarch64-android/bun`。Bun 使用 MIT 许可，随附的 JavaScriptCore、WebKit 和链接库分别按[该版本许可和署名清单](https://github.com/oven-sh/bun/blob/bun-v1.4.3/LICENSE.md)处理。正式分发前核对依赖许可、署名和重新链接材料。

**离线复验**　在有现成依赖的 Linux x64 环境，从仓库根目录执行。把 `ANDROID_BUN` 指向上述原始可执行文件的绝对路径。第一条命令自行编译 Linux 对照程序，并在隔离目录内检查真实子进程、审批前后文件、模型回复和退出结果。

```bash
bun --no-env-file --no-install scripts/quality-gate/mock-llm/mobileRuntimeSmoke.ts
bun --no-env-file --no-install scripts/build-mobile-runtime.ts "$ANDROID_BUN" artifacts/mobile-runtime-arm64
bun --no-env-file test mobile/plugins/localRuntimeBuild.test.ts mobile/modules/echoflow-local-runtime/index.test.ts
bun --no-env-file run check:mobile
```

**复现 Actions 的 Android 工程生成步骤**　在隔离副本中从仓库根目录运行，使用已安装 Expo 自带的模板。生成前核对移动目录和共享源码，保留已有原生工程。切回普通包时移除实验变量并重新生成。

```bash
export ECHOFLOW_MOBILE_TEST_RUNTIME_DIR="$PWD/artifacts/mobile-runtime-arm64"
cd mobile
EXPO_OFFLINE=1 EXPO_NO_DOTENV=1 bunx --no-install expo prebuild --platform android --no-install --template ./node_modules/expo/template.tgz
EXPO_OFFLINE=1 EXPO_NO_DOTENV=1 bunx --no-install expo export --platform android --output-dir ../artifacts/mobile-test-js
```

本轮 ARM64 核心为 112,006,344 字节，ELF 指向 `/system/bin/linker64`，两个 LOAD 段对齐为 16 KiB、64 KiB。预构建后的文件与清单摘要一致。生成的 Gradle 配置限定 ARM64、开启原生库提取并保留核心符号。以上为静态与生成结果，设备页大小和安装后的实际行为须真机确认。

- [ ] 在 Actions 核对 `:echoflow-local-runtime:testDebugUnitTest` 和 `:app:assembleRelease` 结果，检查测试签名、包名、ABI、内置 JS 和 APK 内核心的字节一致性。
- [ ] 先做 development build 调试原生模块，再制作自带 JS 的内部测试包。核对安装后的文件路径、大小、摘要、执行权限、Android 链接器、SQLite 建库与重开。关闭电脑和调试连接后冷启动，确认实际运行入口来自安装包。仅在模拟器或 Expo Go 中启动，无法完成此项验收。

### A2　把原型的三个修正变成可回归的产品行为

| 原型发现 | 计划改动与证据 |
| --- | --- |
| 候选文件名无法触发 CLI 模式 | 在 [启动器](../../src/utils/desktopBundledCli.ts) 为受控的移动打包入口解析同一可执行文件，携带 `cli` 和应用根目录。用 [CLI 启动测试](../../src/server/services/conversationService.cliRuntime.test.ts) 核对真实命令、工作目录与退出，普通二进制和桌面启动器各跑一次回归 |
| 原局域网配对验证对本机凭据返回 401 | [手机客户端](../../mobile/src/core/client.ts) 为本机连接单独验证受认证的 `/api/status` 和启动实例。健康检查只用于等待启动，局域网与远程配对沿用原验证流程 |
| 强制认证下 CLI 首轮退出 | 在 [SDK 入口](../../src/server/serverRuntime.ts) 和 [CLI 传输](../../src/cli/remoteIO.ts) 绑定本次启动的本机身份和当前会话。仅向匹配的本机 SDK 目标发送认证信息。验证 HTTP、会话 WebSocket、内部 SDK、模型代理四条通路，旧启动实例的响应不得更新新实例 |

- [x] [打包对照场景](../../scripts/quality-gate/mock-llm/mobileRuntimeSmoke.ts) 使用 [隔离环境](../../scripts/quality-gate/sandbox.ts) 和真实的手机版控制器、Server、CLI。模拟模型限定一次 Write。服务端、客户端和 CLI 回归已覆盖启动身份、会话认证和模型代理。
- [ ] 在 ARM64 真机的测试构建中使用仅本机监听的模拟模型，关闭电脑和手机外网。断言首轮有流式响应，审批前文件不存在，允许后内容一致，拒绝后目标不存在。记录手机型号、系统版本、页面大小、构建摘要、进程退出原因和请求数。测试模型只进入测试构建。
- [ ] 若提取失败，检查 APK 条目、原生库打包选项与安装后路径。若进程失败，依次定位链接、Bun 初始化、SQLite、CLI 二次启动。若系统持续阻止执行，带失败证据评估进程内适配或用户另装独立运行环境。改为外部环境会改变首次使用步骤，需要单独决定。

### A3　从「在此手机运行」到首个文件写入

第一轮在实验构建提供「运行本机测试」入口。用内置测试模型提出一次写入 `tasks.md` 的请求，用户在临时测试页审批。测试页通过[会话控制器](../../mobile/src/core/localRuntimeTest.ts)直接创建会话、选择模型并发送消息，结束或重试时清理临时项目。下表第 4–6 步列出后续正式设备选择与现有聊天路由的接入方式。

| 调用位置 | 开发动作 | 可观察结果 |
| --- | --- | --- |
| 1. Expo 原生模块 | 在 `mobile/modules/echoflow-local-runtime/` 内用 Kotlin 实现 B 节的 `start`、`stop`，以 `requireOptionalNativeModule` 加载。管理器合并并发启动，记录本次实例 ID、子进程和退出状态 | 连点两次只产生一个服务进程。退出后原实例的停止请求不会结束新实例 |
| 2. Android 进程 | 从应用原生库目录定位打包的候选程序。通过 `ProcessBuilder` 按参数数组传入 `server`、`--app-root`、应用私有资源路径、`--host`、`127.0.0.1`、`--port`、`0`、`--auth-required`。只给子进程设置私有存储和临时目录 | Android 应用启动进程成功，服务能写入并重新打开自己的 SQLite 数据库 |
| 3. Server 就绪 | [现有服务](../../src/server/serverRuntime.ts) 的 `startServer(0, '127.0.0.1')` 返回带 `port` 的服务对象。[合并入口](../../desktop/sidecars/agentmates-sidecar.ts) 目前丢弃返回值。增加仅供手机启动器读取的结构化就绪回执，包含实例 ID、实际端口和协议版本，凭据由原生端单独生成和传递 | 端口取自真实监听结果。启动超时或子进程提前退出时回收进程，界面允许重试。就绪回执不依赖解析日志 |
| 4. 本机连接 | [状态接口](../../src/server/api/status.ts) 当前只返回状态、版本和运行时长。在手机模式补充启动实例 ID，强制核对本机凭据。`useConnection` 依据设备选择创建本机客户端，验证回执与状态接口的实例 ID 相同后再显示工作区 | 启动失败可定位到认证或实例不匹配。重新启动后旧客户端、旧回执和旧端口失效 |
| 5. 发起任务 | 在 [新任务页](../../mobile/src/app/new.tsx) 使用已创建的本机项目路径。仅在确有 Git 能力时请求仓库上下文。调用 `client.createSession` 一次，沿用 [putPendingTask](../../mobile/src/core/pendingTask.ts) 暂存首条消息和模型选择，带设备 ID 与会话 ID 进入聊天页 | 刷新界面不会再次建会话。若请求结果不明，先在原设备查询会话列表 |
| 6. 首轮对话 | [聊天页](../../mobile/src/app/chat/[id].tsx) 等连接 `ready`。需要切模型时先送 `set_runtime_config`，确认成功后发送 `user_message`。沿用现有首条任务交接与审批处理。Server 通过 [ConversationService](../../src/server/services/conversationService.ts) 启动同一核心的 `cli` 模式 | 模拟模型提出写入，待审批时文件不存在。批准后只写一次，拒绝时无文件。断线重连后待审批仍归原会话 |

**从实验入口切换到正式入口。** 在 [欢迎页](../../mobile/src/ui/home/Welcome.tsx) 增加 `onLocal`。在 [AppContext](../../mobile/src/state/AppContext.tsx) 增加当前执行设备的选择状态，远程配对列表继续供通知与电脑值守使用。本机设备 ID 在首次选择时生成并持久化，启动实例 ID 每次重新生成。新任务、聊天页和路由缺省设备都从同一个选择状态取值，显式传入的设备 ID 优先。这样切换到手机时，已有电脑会话仍然能按路由打开。

**从模拟模型切换到用户模型。** 首次启动本机后提供「添加模型服务」。配置页录入协议、地址、密钥和模型 ID，由系统安全存储保存密钥，手机专用的供应商适配将凭据引用交给服务。保存成功后重新读取模型目录，选中模型，再开放创建任务。保存与联网测试分开，联网测试由用户主动触发。在线服务失败时保留草稿与原项目，显示可重试的具体原因。

## B　让「此手机」成为稳定的设备选项

- [ ] 在 [启动存储](../../src/services/storageStartup.ts) 初始化前，为本机进程绑定应用私有数据根、工作区和临时目录。配置、会话、附件、SQLite 及项目分别按现有集中路径解析。Server 继续使用原有 RuntimeHost 和会话写入路径。手机负责展示、输入和缓存。
- [ ] 在 `mobile/src/core/localRuntime.ts` 完善 A 阶段的原生启动接口。由单个原生管理器串行处理启动、停止和重试，同时启动只产生一个服务。Server 绑定 `127.0.0.1` 的系统分配端口，由原生管理器通过私有进程通道获取就绪信息。启动凭据仅在内存和受控进程间传递。
- [ ] 以 `stopped → starting → ready → stopping → stopped` 表示进程状态。失败转为 `failed` 并报告环节。用户停止时先处理活跃任务，等待 CLI 和服务退出、释放锁，再允许重新启动。系统回收后先核对旧进程和存储状态，确认可启动再恢复历史。
- [ ] 在 [AppContext](../../mobile/src/state/AppContext.tsx)、[连接层](../../mobile/src/state/api.ts)、[首页](../../mobile/src/app/index.tsx)、[欢迎页](../../mobile/src/ui/home/Welcome.tsx) 和 [设备列表](../../mobile/src/app/hosts.tsx) 增加本机入口。设备选择与联网配对分开。用户选择本机才启动核心，已配对电脑仍能独立访问。
- [ ] [现有注册表](../../mobile/src/state/storage.ts) 只接受 `lan` 和 `remote`。为本机保留稳定且无冲突的设备身份，单独保存运行位置偏好。动态端口和启动凭据不写入配对记录。覆盖旧版、未知字段、未来版本、写入失败和重新安装。旧用户首次升级继续打开原设备。
- [ ] 在 [会话通信测试](../../mobile/src/core/sessionTransport.test.ts) 和 [存储测试](../../mobile/src/state/storage.test.ts) 覆盖双端相同会话 ID、两个待审批请求、切换后迟到回执、旧通知、断线恢复和同一启动请求连点。核对实际写入次数。运行中的命令始终绑定受理它的设备。

建议的原生模块边界，面向 UI 的状态只公开设备、能力和错误，连接对象限传输层使用。

```ts
type LocalConnection = Readonly<{
  instanceId: string
  port: number
  credential: string
}>

type LocalRuntime = {
  start(): Promise<LocalConnection>
  stop(instanceId: string): Promise<void>
}
```

## C　补齐首次独立使用所需的功能

- [ ] 让 [供应商路由](../../mobile/src/app/providers.tsx) 在本机打开配置页，在远程保留原模型选择行为。复用 [Provider API](../../src/server/api/providers.ts)、[模型目录](../../mobile/src/core/runtimeCatalog.ts) 和 [模型选择器](../../mobile/src/ui/RuntimePicker.tsx)。首批覆盖 Messages 与 Chat Completions，可手填模型 ID。配置失败时保留非敏感输入，允许更正后重试。
- [ ] 在 [供应商服务](../../src/server/services/providerService.ts) 明确移动凭据所有权。由系统安全存储保管密钥，服务持有引用，执行时按需取得。核对原供应商索引、托管设置、模型代理与子进程，防止同一密钥被另存进普通配置或日志。测试密钥轮换、删除、设备暂时锁定和重启。
- [ ] [新建任务](../../mobile/src/app/new.tsx) 增加应用内创建项目和通过系统选择器导入文件。校验最终路径归属、同名冲突、空间不足和取消。没有 Git 时，普通目录可直接建会话。复用 [文件浏览](../../mobile/src/app/files.tsx)、[聊天与审批](../../mobile/src/app/chat/[id].tsx) 及现有导出能力。
- [ ] 本机首批开放文件读写、编辑审批、会话停止、恢复和导出。通过实际执行端能力约束工具注册与 UI。测试模型要求 Shell、Git 或桌面操控时应明确反馈能力不可用。外部目录只处理用户授权的导入与导出。
- [ ] 手机前台完成主要工作。切后台后按真实状态展示运行、已中断或待核对。恢复时测试等待审批、生成中、写入已确认三个时点，核对已完成修改与未完成任务。后台长任务另做设备评测。

## D　验证升级、构建与交付

- [ ] 在完整源码环境中先生成运行核心和校验清单，再把产物放入移动构建能接收的临时目录。[EAS 排除规则](../../.easignore) 会排除 desktop、adapters 和 artifacts，正式构建前核对实际上传文件清单。只随 Android 构建交付相应 ABI，缺件或摘要不匹配时终止该候选。
- [ ] [移动发布脚本](../../scripts/mobile-release.ts) 的输入扫描排除 `mobile/scripts/`，也可能漏掉独立编译入口。把 Android 核心来源、构建脚本、运行时版本、锁文件与实际传递依赖纳入可复现的构建指纹。在 [发布测试](../../scripts/mobile-release.test.ts) 证明只改 CLI 也会触发 Android 重建，纯文档变更仍可复用。区分确定性的输入指纹与当次二进制摘要。
- [ ] 比较同版本、同配置、同 ABI 的基线包与内置核心包，记录 APK 字节数、安装后占用、冷启动至首个认证请求耗时、服务与 CLI 峰值内存。覆盖常用 ARM64 真机和 16 KiB 页面环境，分别标明真机与模拟器证据。
- [ ] 验证新装、旧版升级、已有多台电脑、空项目、服务启动失败、系统回收、取消任务和资源清理。复测 Android 的扫码与远程会话，以及 iOS 和 H5 的既有连接入口。验证数据迁移前准备可恢复的测试副本。
- [ ] 关闭电脑和开发服务器，在内置 JS 的包上从首次启动走完「配置模型 → 导入纪要 → 审批写入 → 重启续聊 → 导出」。先用本机模拟模型，确定性检查通过并获得额度授权后再用专用测试账号验证在线模型，分开记录两类结果。
- [ ] 按变更运行 `bun run check:impact`、`check:mobile`、`check:provider-contract`、`check:agent-e2e` 和 `check:persistence-upgrade`。触及桌面 sidecar 或打包时补 `check:native`，调整工作流时补 `check:policy` 和可用的 actionlint。分别记录通过、失败、阻塞和未运行项。
- [ ] 交付时同步中英文移动指南、使用限制、相关首页和安装入口。实验包与正式版本分别记录证据，发布沿用单一 Expo 应用和原有移动发布流程。若须撤回本机功能，停止新任务并保留本机项目、记录、导出入口和原有电脑连接。

## E　按需下载与本地导入

用户在「运行环境」选择具体资源后，可选「官方下载」「自定义 HTTPS 链接」「从本地文件导入」。下载前显示用途、版本、下载量、所需空间和设备兼容性。首批数据包可选项目模板或离线资料，模型权重在端侧推理引擎可用后开放。

- [ ] 复用 [APK 下载器](../../mobile/src/core/androidUpdateDownload.ts) 的流式写入、Range 校验和中断处理。APK 发布源仍走专用校验。资源包单独使用可信清单，按资源 ID、版本、兼容范围、字节数、摘要和来源许可核对数据。自定义镜像和本地导入走同一校验。
- [ ] 下载写入临时文件。恢复时核对版本和偏移，服务端忽略 Range 时从头写入。校验完整后再切换生效版本。中断、文件损坏、空间不足时保留原版本，并提供重试、取消或清理。删除资源只清理对应资源目录。
- [ ] 用相同测试包覆盖三条入口、离线导入、后台中断、校验失败、取消和重装。工作区下载器有 20 MiB 内存上限，大资源使用独立的流式路径。
- [ ] Android 对应用可写目录中的原生程序有执行限制。Bun 与必需执行组件优先随安装包交付。Git、Python、Node.js、Bash 分别验证适配和分发方式。端侧模型另测飞行模式生成、内存峰值、取消、发热以及工具调用能力。

## 开工条件与待定决策

| 时点 | 建议默认方案 | 需要决定的情形 |
| --- | --- | --- |
| 首轮验证 | GitHub Actions 构建实验 APK，一台 ARM64 测试机验收 | 按仓库规范确认分支、提交、推送、移动依赖安装和测试签名授权 |
| A 完成 | 按真机结果选择内置核心，并保留远程入口 | 若必须另装执行环境、替换执行引擎或改变支持设备范围，先列出影响和选项 |
| D 完成 | 按实测体积和兼容结果决定是否默认开启 | 在线模型额度、签名、提交、推送及正式发布均按单独授权执行 |
| 后续版本 | 优先补实际用户需要的资源包 | 完全离线模型、完整开发工具链和 iOS 独立运行分别立项，以各自设备证据确定范围 |
