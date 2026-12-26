---
title: EchoFlow UI 基础整理计划
nav_title: UI 基础整理
description: 桌面、站点、移动端和 CLI 的组件调用、排版与状态映射、依赖来源及分批治理结果。
order: 14
---

# EchoFlow UI 基础整理计划

本轮交付基线为 `ac6e1482`。四端基础整理见 `f52d7f22` 至 `815c5162`，生产包启动修复与交互迁移见 `7cef6dcf` 至 `eeced223`。初始盘点来自原开发树 `20ffe2eb`，原树的 `3270581b` 至 `ba5ffa73` 对应本分支 `dc655eee` 至 `3a23aaed`。下文保留各阶段的原始计数和验收范围。

## 下一阶段

下一次先做两个互不改动对方文件的试点。选择控件先用真实调用方验证显式选值，菜单先在语音词汇设置验证编辑与删除。两项分别提交、预览和回退。共享组件的实现由一人维护，其他人可以并行补调用方回归、跑交互对照。

### 当前实现和影响面

桌面与站点都在包清单中精确固定 `@base-ui/react` 1.10.0。桌面通过子路径接入 Menu（项目、工作区添加）、Popover 和 Slider（推理强度）、Tooltip（共享提示）、useRender（提示和下拉触发器）。业务组件管理异步结果、主题、翻译和提交值。来源为 MUI Team 发布的 npm 包，MIT 许可及 Material-UI SAS 署名见[第三方许可](../../THIRD_PARTY_LICENSES.md#base-ui)。安装版本和间接依赖见[桌面锁文件](../../desktop/bun.lock)。

下表按 `ac6e1482` → `eeced223` 的生产源码统计，覆盖整个 `desktop/src`，含共享组件内部和 H5 分支。每格为直接调用处数 / 去重文件数。使用 TypeScript AST 解析调用表达式和 JSX 起始标签，排除声明、测试、开发工具、mock、fixture、stories 和测试辅助文件。条件分支分计，循环模板只计一次。

| 对象 | 基线 → 当前 | 审查范围 |
| --- | --- | --- |
| useMenuKeyboard | 5/5 → 7/7 | 打开方式、权限模式、标签栏、文件、文件树、审查和工作区标签菜单 |
| useAnchoredPosition、useDismissable | 9/9 → 7/7、38/31 → 34/27 | 关闭逻辑也服务搜索、详情和确认，逐个确认焦点归属 |
| usePickerPopover、createPortal | 0/0 → 2/2、24/24 → 20/20 | 目录和模型选择器共用前者。选区、宿主挂载和菜单分别核查 |
| Dropdown、SegmentedControl | 15/8 → 15/8、30/23 → 30/23 | 下拉有 14 处行内和 1 处 portal。分段控件有 23 处单选、7 处标签页 |
| Modal、ActionDialog、ConfirmDialog | 32/31 → 32/31、14/10 → 14/10、36/30 → 36/30 | ConfirmDialog 组合 ActionDialog，后者组合 Modal，影响面有重叠 |

显式 `role="menu"` 共 19 处，其中 3 处属于触屏底部面板、7 处已接入菜单键盘逻辑。其余 9 处分布于 Sidebar（6）、ArchivedSessionsPanel、RepositoryLaunchControls 和 VoiceVocabularySettings。另有 TaskRow 的更多操作切换到确认浮层。首轮共审查这 5 个文件的 10 处入口，逐处用键盘验证。

### 分批迁移与退出条件

| 顺序 | 入口和候选依赖 | 通过条件 |
| --- | --- | --- |
| 1A | [Dropdown](../../desktop/src/components/ui/Dropdown.tsx) 对照 Base UI Select | 现有 useRender 只组合触发器。试验中收起时打字、动态移除选项可能提交新值。先验证这两种操作零写入，再比对触发器角色、禁用跳过、循环、Tab、嵌套 Esc、portal 测量后聚焦。只有显式确认才写值一次 |
| 1B | [词汇设置](../../desktop/src/pages/settings/VoiceVocabularySettings.tsx) 试用 Menu，随后单独检查归档与 TaskRow | 键盘可进出，取消回到原行，删除后焦点有落点，命令只执行一次。侧栏坐标菜单和多级子菜单另测，触屏面板独立验收 |
| 2 | [ModelIdCombobox](../../desktop/src/components/settings/ModelIdCombobox.tsx) 对照 Autocomplete，再评估 Combobox | 保留任意自定义 ID、分组过滤、最多 100 项和业务回调。中文输入法组词时 Enter 不提前选中，清空、无匹配、异步列表更新均可继续输入 |
| 3 | 网络超时单独试 NumberField，再处理保留天数 | 保留空草稿、范围、错误关联、保存时机、键盘步长 1 和按钮步长 30，保留天数 0 可正常保存。在 264、320、480px 内容宽度检查数字、单位和反馈 |
| 4 | SegmentedControl 分别对照 RadioGroup 和 Tabs | 偏好选择保留单选语义，切换视图逐一核对 tab 与面板双向关联。跳过禁用项，Ctrl/Meta 加 Home 或 End 不写偏好 |
| 5 | 选一个只读详情弹窗试 Dialog | 在真实 Modal 嵌套菜单中检查逐层 Esc、Tab 循环、关闭后焦点、滚动恢复、触摸和卸载。通过后再评估确认与破坏性操作 |

数值输入按 `type="number"` 和 `inputMode="numeric"` 去重为 11 处、8 个文件，均使用 Input。将 GeneralSettings 内 1 处局部封装展开为 2 个调用，再加 MCP 端口和 Provider 的 2 个窗口文本输入，业务复核范围为 15 处、10 个文件。字号、缩放、时间线、宠物尺寸的 4 处 range 单列。

每批先固定现有用户动作和失败用例，再替换一个入口。对照组件测试、生产构建和真实浏览器操作，视觉变更附同内容、同宽度的前后图。若出现隐式写入、焦点丢失或需要复制整套定位与键盘逻辑，回退该入口及样式，保留行为测试。确认最后一个调用方迁移后再删除旧实现。依赖升级独立验收锁文件、许可和构建产物。

### 可并行的验证

- **阅读和动效**。轨迹详情与列表先用 SkeletonGroup，320、390、768、1366px 下检查越界、单次加载播报和减少动效。代码底栏、拖放提示和活动面板逐项验证六主题、强制颜色、降低透明度和禁用模糊。再选一个紧凑浮层做实色与液体玻璃的交互对照，长日志与正文使用实色底。
- **移动端**。同名主机仅端口不同，检查窄屏和放大字体下的区分度。搜索清除、取消收键盘、忙碌时禁止改写、失败恢复编辑分别在 iOS 和 Android 验证。Expo Web 单列结果。
- **CLI 与站点**。Ink 以 6、20、40 列检查长名称、中文、Emoji、NO_COLOR 和下一行输入位置。官网复测中英文标签的边界键、拖出取消和触屏滚动，纸张插画与正文遵循 [Wandor 规范](site-maintenance.md)。
- **宿主**。桌面 Chromium 使用隔离数据检查六主题、五语言和宽窄布局。Electron 标题栏命中、实际启动 IDE、Safari WebView 与读屏另记实测结果。

## 基于主线的交付复验

以 `ac6e1482` 为对照，保留主线的官网首页内容和内置智能体本地化。侧栏会话展开按钮沿用项目行的缩进、文字层级和点击区域。官网页头只在宽度不足时将字标分为两行。

| 范围 | 验收结果 |
| --- | --- |
| 桌面 | 冻结安装、lint、类型、生产构建通过。renderer 639 个文件共 10,642 项通过，另验 Vite 配置和玻璃样式。补测会话展开收起、同 ID 内置与自定义智能体详情。Chromium 离线启动生产包到 H5 连接页 |
| 站点 | 生产构建、类型、文档检查及 182 项测试通过。Chromium 中英文各检查 13 种宽度，覆盖 320 至 1366px 和断点两侧。英文页头在 320、390px 的横向溢出从 30、4px 降到 0。两种语言在 390、1366px 均复测两组标签的拖出取消、边界键、方向键与面板关联 |
| 移动与 CLI | 移动类型及 1,555 项测试通过，CLI 终端排版与产品身份两组共 30 项通过。原生设备与实际外部应用启动另验 |
| 增量覆盖 | 使用仓库的变更行范围和 90% 阈值，将通过的 renderer 与 CLI 定向测试 LCOV 对照基线。桌面 1,872/1,904，CLI 65/91，合计 1,937/1,995（97.09%）。后续补强 CLI 菜单调用方和轨迹消息详情 |

跨仓完整门禁由 PR 流程验证。CLI 核心路径需要维护者批准及 `allow-cli-core-change` 标签。

## 四端治理结果

下表为第一阶段历史快照，按相同目录、相同标签对照迁移前后两版。计数来自 JSX 和 TSX 的直接调用，排除测试、dev、设计系统、桌面与站点的基础 UI、移动 kit。移动字阶统计同一对象内同时出现的数值字号和行高。下文组件与调用方表保留初始盘点口径。

| 范围 | 迁移前 → 迁移后 | 统一入口 |
| --- | --- | --- |
| 桌面 components、pages、features | 原生 button 230 → 167，input 31 → 17，textarea 9 → 4 | Button、IconButton、[Field](../../desktop/src/components/ui/Field.tsx)、Checkbox。输入框、文本域、搜索框和选择框共用标签、提示与错误关联 |
| 桌面设置 | Input 103 → 110，TextArea 5 → 10，Checkbox 25 → 28（桌面上述三个目录合计） | 设置分区统一换行，聊天与终端共用 [FontSizeRow](../../desktop/src/pages/settings/FontSizeRow.tsx)。网络和运行方式移除旧复选标记 |
| 移动端 | 固定字号与行高组合 241 → 21，Group 41 → 53，Pressable 143 → 115，TextInput 15 → 5 | kit 和 palette 统一分组、字号、输入和操作。Group 透传无障碍属性，运行方式仍为单选组 |
| 站点 | 基础 UI 外原生 button 8 → 2 | 首页标签使用 Base UI Tabs；截图与下载复用共享控件。中英文正文与断点由 Wandor 维护 |
| CLI components | StatusIcon 2 → 9，Divider 20 → 23，DialogShortcutHints 0 → 8 | 用终端组件统一 MCP 状态、团队分隔线与键盘提示 |

桌面 [usePickerPopover](../../desktop/src/components/controls/usePickerPopover.ts) 负责目录和模型浮层的测量与关闭。推理强度已由 Base UI Popover 和 Slider 管理。聊天工具详情统一展开和复制操作，文件菜单按 Esc 后归还焦点。工作区共用菜单项、文件刷新状态和可换行的批量操作栏。轨迹和请求详情共用 [RawRequestDetail](../../desktop/src/components/trace/detail/RawRequestDetail.tsx)、消息块及分区，分别保留连续滚动和局部滚动。

保留专用交互时先核对焦点、键盘与手势。桌面文件选择、滑杆、组合框、整行选择、图表和窗口控制依赖具体宿主。站点首页的标签使用 Base UI Tabs，处理 Home、End 的默认滚动和指针拖出取消。移动端保留长按、拖动、消息编辑、时刻输入和独立弹层等行为。新增普通操作优先复用上表入口，评审时检查可访问名称、禁用与失败反馈、长文本和窄屏。

### 第一阶段验收记录（原开发树）

- 桌面 lint、类型和生产构建通过。Chromium 对两版的聊天外观、自动化设置分别运行六主题、五语言、390 与 1366px 共 120 组。检查主区域横向滚动和分段控件右边界，越界从 6 组降至 0 组。窄屏字体选择改为两列。
- 桌面 renderer 共 639 个文件，10,506 项通过，84 项失败，另有 1 条未处理异常。用相同依赖在基线重跑相关文件，84 个失败路径与用例名逐条相同，H5 设置的 AbortSignal 异常也可复现。
- 移动端类型、1,554 项测试与离线 Expo Web 导出通过。Chromium 使用模拟接口检查 320 和 390px 设置页。站点类型、177 项测试、文档检查与构建通过，中英文文档在 1366、900、620、390px 的抽样排版一致。首页实测键盘切换、放大后 Esc 返回及下载选择，下载清单使用模拟数据。
- CLI 用 Ink 屏幕缓冲区检查窄终端、中文宽度和 NO_COLOR。原生 Electron、外部应用启动、iOS、Android 和 Safari 15 WebView 尚缺实机证据。

## 去哪里找现有实现

| 界面 | 组件入口 | 样式与行为归属 |
| --- | --- | --- |
| 桌面与触屏 H5 | [基础控件](../../desktop/src/components/ui)、[业务组合](../../desktop/src/components/composite)、[设置页骨架](../../desktop/src/components/settings/SettingsSection.tsx) | [DESIGN.md](../../DESIGN.md) 定义组件契约，[globals.css](../../desktop/src/theme/globals.css) 管理主题。单一业务场景留在功能目录，纯 UI 与 store、API 分开 |
| 站点 | [共享控件](../../site/src/components/ui)、Base UI | [base.css](../../site/src/styles/base.css) 管理全局刻度和主题，[tokens.css](../../site/src/styles/tokens.css) 管理共享控件及挂到 body 的浮层 |
| 移动端与 Expo Web | [kit](../../mobile/src/ui/kit.tsx)、[Text](../../mobile/src/ui/Text.tsx) | [palette.ts](../../mobile/src/ui/palette.ts) 定义颜色、字阶、圆角，[theme.tsx](../../mobile/src/ui/theme.tsx) 提供主题。Expo Web 的 [导出入口](../../mobile/scripts/export-h5.ts) 对应 `/m` |
| CLI | [Ink 入口](../../src/ink.ts)、[终端组件](../../src/components/design-system) | [theme.ts](../../src/utils/theme.ts) 提供终端色彩。按字符宽度、截断、ANSI 和键盘行为验收 |

## 组件与调用方

以下为初始盘点。表中 `538/146` 表示 538 处 JSX 写法，分布在 146 个调用文件。重复渲染、页面访问量和实际可见性需要另行测量。CLI 单列直接导入模块的文件数。

| 场景 | 桌面 | 站点 | 移动端 |
| --- | --- | --- | --- |
| 操作 | Button 538/146、IconButton 136/64、CopyButton 15/14 | Button 7/5、ButtonLink 9/7、IconButton 7/6 | Button 87/39、TextButton 47/19、IconButton 5/5 |
| 输入与搜索 | Input 103/36、TextArea 5/5、SearchField 21/20 | 搜索框使用 Base UI Autocomplete | SearchField 4/4、FieldRow 6/3 |
| 选择与切换 | SelectField 39/20、Dropdown 15/8、SegmentedControl 30/23、Checkbox 25/15、Switch 17/12 | 首页 ChoiceTabs、目录 Accordion | Segmented 6/6、Switch 9/9、Checkbox 2/1 |
| 弹窗与浮层 | Modal 31/30、ConfirmDialog 36/30、ActionDialog 13/9、MobileBottomSheet 15/13、Tooltip 10/5 | Modal 4/4、PopoverPanel 2/2 | Sheet 29/22、PageSheet 5/4、ActionMenu 1/1 |
| 分组与行 | Card 44/23、SettingsGroup 75/29、SettingsRow 83/26 | 文档布局由页面 CSS 管理 | Card 12/10、Group 41/22、ListRow 18/8 |
| 状态与反馈 | Badge 141/74、StatusDot 28/22、EmptyState 66/39、ErrorState 46/29、LoadingState 36/27 | 文档提示按 info、tip、warning、danger 表达 | InlineError 69/45、Callout 57/24、EmptyState 26/18、StatusGlyph 9/3 |
| 加载与进度 | Spinner 26/24、Progress 5/4、Skeleton 10/3 | 页级加载与搜索反馈 | Spinner 38/29、Loading 24/17 |

CLI 的 Dialog 有 66 个直接导入文件，Byline 和 KeyboardShortcutHint 各 56 个，Pane 16 个，Tabs 11 个，Divider 10 个，LoadingState 6 个，StatusIcon 和 FuzzyPicker 各 3 个。通过 `src/ink.ts` 重新导出的 Box、Text 由 ThemeProvider 提供主题。

### 初始调用方与迁移路径

| 调用方 | 已有实现 | 适合复用的部分 |
| --- | --- | --- |
| [桌面设置](../../desktop/src/components/settings/SettingsSection.tsx) | SettingsPageHeader 26/22、SettingsSection 70/33、SettingsSwitchRow 31/16 | 先按页头、分区、分组、行核对层级。局部对齐问题先在调用页复现，再决定是否改共享行 |
| [桌面标签栏](../../desktop/src/components/layout/TabBar.tsx) | 两个渲染分支各有一处 OpenProjectMenu | 同一业务调用方，现用 Base UI Menu，核对标题栏拖动区与触发器命中区域 |
| [站点首页](../../site/src/pages/home/LandingControls.tsx) | ChoiceTabs 已使用 Base UI Tabs | 回归时逐项对照选中状态、焦点顺序及 tab 和面板的关联 |
| [移动设置](../../mobile/src/app/settings.tsx) | 7 处 Group、10 处 ListRow | 可对照已有分组、分隔线、行尾操作和字体缩放效果 |
| [移动运行方式](../../mobile/src/ui/compose/RunToggles.tsx) | 已复用 Group 的卡片底色、圆角和裁剪 | 检查开关、禁用说明与确认面板 |

## 排版、间距和状态

### 同一角色在各端的写法

| 角色 | 桌面 | 站点 | 移动端 |
| --- | --- | --- | --- |
| 正文与阅读 | 界面用 `--font-body`，正文常用 14、15，代码用 `--font-mono` | `--fs-base` 为 14px。Wandor 文档正文声明 16px、1.85 行高、最大 72ch，620px 及以下为 15px | `type.body` 16/23、`reading` 16/25、`sub` 14/20，保留系统字号缩放 |
| 标题与说明 | 设置页头 22 半粗、分区标题 13 半粗、行标签 13 中等、行说明 12 | 全局 `--fs-sm/md/lg/xl` 分别为 13/15/16/18px，文档标题由主题单独定义 | `headline` 16/22、`section` 13/18 半粗、`meta` 13/18 常规、`caption` 12/16 |
| 控件高度 | [Button](../../desktop/src/components/ui/Button.tsx) 的 xs/sm/base/md/lg 对应 h-5/6/8/9/10。[IconButton](../../desktop/src/components/ui/IconButton.tsx) 的 sm 为 h-7，主要触屏操作用 2xl 的 44px | [按钮样式](../../site/src/components/ui/button.css) 的常规按钮最小高度 52px，窄屏 48px，小按钮和图标按钮用 `--ui-target` 44px | kit Button 的小号、默认、大号高度分别为 34、44、50 |
| 间距与圆角 | 设置行用 `gap-x-6 gap-y-2.5`，控件组用 `gap-2`。圆角 sm/md/lg 为 6/8/12px | `--sp-1` 到 `--sp-4` 为 4/8/12/16px，圆角 sm/md/lg 为 6/10/13px | `radius.inner/group/card/sheet` 为 12/16/18/28 |

桌面字号门禁为 11、12、13、14、15、18、22、26。上表记录设置页的具体实现，评审其他页面时按页面角色选择层级。相同尺寸名在不同控件上的高度有差异，例如 Button 和 IconButton 并排时，对齐 32px 应核对 `base` 和 `md` 这一对。

初始盘点中，移动端 kit 外，直接写在同一个内联对象里的字号和行高组合有 13/18 共 38 处、14/20 共 21 处、12/16 共 21 处。13/18 同时对应次要说明和分区标题，迁移时要读上下文与字重。

站点正文和断点现由 [doc-wandor.css](../../site/src/docs/doc-wandor.css) 维护，[doc.css](../../site/src/docs/doc.css) 承担文档基础布局。修改时在同一篇中英文文档上核对计算样式、行长和换行，分别记录桌面与窄屏结果。

### 状态色与文字层级

| 语义 | 桌面 | 站点 | 移动端 | CLI |
| --- | --- | --- | --- | --- |
| 主、次、弱文字 | `--color-text-primary`、`--color-text-secondary`、`--color-text-tertiary` | `--text`、`--text-2`、`--text-3` | `ink`、`ink2`、`ink3` | `text`、`inactive`、`subtle` |
| 运行或普通提示 | 运行用 `--color-info` | 信息提示用 `--info` | 运行用 `run` | info 用 `suggestion`，loading 用弱化省略号 |
| 待处理或警告 | 待确认用 `--color-warning` | 警告用 `--warn` | `attn`，等待和卡住有不同图形 | warning 用 `warning`，pending 用弱化空心圆 |
| 成功、失败 | `--color-success`、`--color-error` | `--ok`、`--danger` | `ok`、`err` | `success`、`error` |

桌面语义底色 `--color-<tone>-container` 配 `--color-on-<tone>-container`，站点提示底色与文字分别查 `-soft` 和 `-ink`。桌面多个执行信号并存时，等待或权限优先于错误、运行和完成。移动端由 StatusGlyph 区分停止、离线、空闲等状态，CLI 以 [StatusIcon](../../src/components/design-system/StatusIcon.tsx) 的图形和颜色为准。

## 初始手写实现与例外

以下为迁移前的局部统计。桌面 `components` 内有 202 处原生 button，其中基础 UI 外有 195 处，分布在 95 个文件。外部有 28 处明确指定了 menuitem、option、tab 等角色，1 处动态指定角色，166 处未显式指定。先核对用户动作和键盘行为，再从普通操作中挑选 Button 或 IconButton 的迁移对象。

### 桌面 22 处 createPortal 的用途

| 处数 | 组件 | 处理建议 |
| ---: | --- | --- |
| 4 | Modal、MobileBottomSheet、Dropdown、Tooltip | 基础组件自身的挂载实现 |
| 4 | OpenWithMenu、ArchivedSessionsPanel、WorkspaceAddMenu、SettingsHelp | 已复用定位与关闭 hook，可对照各自的锚点和焦点约定 |
| 1 | OpenProjectMenu | 已复用定位与菜单键盘逻辑 |
| 4 | DirectoryPicker、RepositoryLaunchControls、ModelSelector、ReasoningEffortPopover | 分别涉及目录、启动方式、模型选择和滑块交互，逐项核对 |
| 4 | ContextUsageIndicator、ConversationNavigator、GlobalSearchModal、FindInPageModal | 保留详情弹窗、预览与搜索各自的焦点行为 |
| 2 | MessageList、FloatingSelectionMenu | 依赖文字选区、指针位置和拖动区域 |
| 3 | WorkspaceSurface、EchoFlowAPIOfficialLogin、MarkdownHtml | 标签栏插槽、登录宿主和 Markdown 媒体挂载 |

同一目录中 [useDismissable](../../desktop/src/hooks/useDismissable.ts) 调用 29/25，[useAnchoredPosition](../../desktop/src/hooks/useAnchoredPosition.ts) 8/8，[useRoomAbove](../../desktop/src/hooks/useRoomAbove.ts) 5/5。81 处 `getBoundingClientRect()` 还包含选区测量与虚拟列表布局。

### 其他端的重复与例外

- **站点**有 10 处原生 button，共享 UI 外 8 处、4 个文件。[DocEnhancements](../../site/src/docs/DocEnhancements.tsx) 的 portal 用于文档内容挂载。
- **移动端**有 102 个文件直接导入 kit。1,395 处内联样式中，kit 外有 1,281 处、104 个文件。kit 外的 Pressable 为 143/61、TextInput 为 15/11、Modal 为 4/4。
- **移动分组**有 6 处与 Group 相同的三项样式。RunToggles 1 处和 [TeamPlanSheet](../../mobile/src/ui/team/TeamPlanSheet.tsx) 的 4 处可逐个评估。[RunSheet](../../mobile/src/ui/compose/RunSheet.tsx) 第 295 行还承担 `radiogroup` 和可访问名称，迁移后由 Group 透传分组语义。

## 依赖升级优先级

先查待治理的组件依赖谁、当前版本是否缺少能力，再安排升级。波及范围按真实调用方和构建链判断。每次只验证一组依赖，组件改动单独验收。

### 版本基线

原开发树的依赖盘点基线为 `04686e4e`，对应[桌面](../../desktop/package.json)、[站点](../../site/package.json)、[移动端](../../mobile/package.json)、[根包](../../package.json)和各自锁文件。四处直接依赖声明与锁文件的根条目一致。下表的 npm 列来自 2026-12-25 对官方 registry 的只读查询，复核命令为 `npm view <包名>@latest version peerDependencies --json --registry=https://registry.npmjs.org`。该列用于比较发布进度，实际目标还要经过本端兼容检查。

| 范围 | 包 | 升级前锁定版本 | npm latest 快照 | 处理顺序 |
| --- | --- | --- | --- | --- |
| 桌面排版 | `@tailwindcss/typography` | 0.5.19 | 0.5.20 | 已升至 0.5.20，补丁调整兼容声明 |
| 桌面样式构建 | `tailwindcss`、`@tailwindcss/vite` | 均为 4.2.2 | 均为 4.3.5 | 已同步升至 4.3.5 |
| 站点样式构建 | `tailwindcss` | 3.4.17 | 4.3.5 | 跨主版本，先复核 PostCSS、关闭 Preflight 的配置和首页实际使用范围 |
| 站点交互 | `@base-ui/react`、`@floating-ui/react-dom` | 1.10.0、2.1.10 | 1.10.0、2.1.10 | 已对齐。前者精确固定，后者为[间接依赖](../../site/package-lock.json)。ChoiceTabs 已接入现有 Tabs |
| 桌面与站点图标 | `lucide-react` | 桌面 0.469.0、站点 1.48.0 | 1.96.0 | 两端均已升至 1.96.0，分别在 React 18 和 19 下验收 |
| 站点动画 | `gsap` | 3.15.0 | 3.15.1 | 先查 AnimatedContent 的生产可达性。当前首页使用 AmbientScene，单独导入未证明线上使用 |
| 桌面状态 | `zustand` | 5.0.12 | 5.1.1 | 涉及 store 订阅和重渲染，独立于控件排版 |
| 渲染运行时 | `react`、`react-dom` | 桌面 18.3.1、站点 19.2.8、移动 19.3.0。CLI 仅 React 19.2.4 | 均为 19.3.1 | 每端按渲染器、类型、测试工具配套验证 |
| CLI | `react-reconciler` | 0.33.0 | 0.34.0 | 新版本要求 React `^19.3.0`，需联查 [自定义渲染器](../../src/ink/reconciler.ts) 和 Ink 6.8.0 |
| 移动 | `expo`、`@expo/ui`、`react-native` | 58.0.17、58.0.22、0.88.0 | 58.1.5、58.2.1、0.89.1 | 按 Expo 配套矩阵选版本，先处理三个[版本绑定补丁](../../mobile/patches) |

### 哪些升级会影响已有组件

- **图标**。按下文口径统计，桌面 222 个文件直接导入 Lucide，共 234 个图标名及 LucideIcon 类型。跨版本核对导出名、别名、字形和可访问名称。工作区审查入口使用 SquareSplitVertical，音视频文件使用 FileAudio、FileVideo。三个旧名称仍可导入，需留意新版图形变化。
- **移动端**。当前 Expo 58.0.17 的 `bundledNativeModules.json` 覆盖 31 个直接依赖，锁定版本均满足对应范围。Router 58.0.25、Camera 58.0.12、Audio API 0.13.6 有本地补丁，更新前分别回归 Web 路径、Android 扫码和录音释放。
- **React**。桌面迁移需联动 React DOM 与类型包，先核对 [WorkspaceFileTab](../../desktop/src/components/workbench/WorkspaceFileTab.tsx) 和 [MarkdownRenderer](../../desktop/src/components/markdown/MarkdownRenderer.tsx) 的无初值 useRef。站点 Base UI 1.10.0 的 peer 范围覆盖 React 18 和 19。桌面新增 UI 库仍按 DESIGN.md 单独评估。
- **浮层**。项目菜单和工作区添加菜单由 Base UI Menu 管理定位、关闭与键盘。其余入口按[下一阶段](#下一阶段)逐个迁移。

### 先验证升级能解决什么

对比 npm 官方的 Typography 0.5.19 和 0.5.20 发布包，`src/index.js`、`src/styles.js`、`src/utils.js`、声明和测试文件逐字节一致。包清单只调整版本号和 Tailwind peer 范围，两个版本都接受桌面的 4.2.2。追查排版偏差时先对照 [MarkdownRenderer](../../desktop/src/components/markdown/MarkdownRenderer.tsx) 的 `prose-sm`、段落和行内代码规则，以及 [globals.css](../../desktop/src/theme/globals.css) 的聊天正文覆盖。

### 已验证的升级

1. **桌面构建**。Tailwind 核心和 Vite 插件从 4.2.2 同步到 4.3.5。Bun 1.4.3 冻结安装与两版 Vite 生产构建通过。两版各跑 44 个测试文件、924 项用例，覆盖主题、玻璃 CSS、Markdown、UI 原语以及项目菜单和定位。主 CSS 从 258,142 字节降至 254,526 字节。用同一份画廊和 Markdown 样例分别加载两版生产 CSS，在 Chromium 下检查六主题、1366px 和 390px 的按钮、表单、状态及正文，48 组截图逐像素一致。
2. **站点图标**。Lucide React 从 1.48.0 升至 1.96.0。新版 npm ci、生产构建、类型与文档检查、174 项测试通过。站点 49 个图标在 16px、描边 1.75 下有 5 个像素结果变化，分别为 Send、MonitorSmartphone、MousePointer2、Smartphone、MessageCircleQuestion。首页、英文文档、搜索、下载页的桌面浅色与窄屏深色共 8 组对照中，可见图标的位置、尺寸和所属按钮或链接的 aria-label 一致。浏览器使用本地静态构建、模拟下载清单和减少动效模式，搜索可由 Ctrl+K 打开、Esc 关闭。
3. **桌面图标**。Lucide React 从 0.469.0 升至 1.96.0。两版均使用桌面 React 18.3.1 渲染，234 个图标在 16px、描边 1.75 下有 92 个栅格结果变化。六主题、1366px 与 390px 共 48 组 Chromium 画廊对照中，图标按钮和表单的字形有变化，缩放工具栏与弹窗内下拉列表截图一致。所测控件位置、尺寸及 1,056 处按钮名称与状态一致。新版默认隐藏装饰性 SVG，轨迹表错误图标传入的 aria-label 仍可用。两版各通过 53 个文件的 1,021 项定向测试。升级后冻结安装、桌面 lint、类型检查和 Vite 生产构建通过。

**用量字号回退**。升级前后均复现构建丢失回退声明。已用 `@supports` 隔离容器单位，复核生产 CSS 中 `.token-hero-number` 和 `.token-hero-unit` 同时保有 120px、40px 回退与对应 cqw 表达式。

## 桌面「打开项目」菜单验收

[OpenProjectMenu](../../desktop/src/components/layout/OpenProjectMenu.tsx) 执行打开外部应用的命令，采用 menu/menuitem 语义。[Dropdown](../../desktop/src/components/ui/Dropdown.tsx) 使用 listbox/option 表达选值。

- **位置**。Base UI Menu.Positioner 使用固定定位，在标签栏下方留 6px，右对齐，视口边距 12px。长列表在可用高度内滚动。聊天区随消息滚动时菜单保持打开，窗口调整或切换项目时关闭。
- **键盘与路径**。Menu 负责焦点导航。指针打开后聚焦首项，方向键循环，Home 和 End 跳到两端，Esc 归还焦点，Tab 退出。选择目标后收起，先前的异步操作完成后不会关闭重新打开的菜单。
- **失败恢复**。首次获取应用失败时通过 IconButton 手动重试。调用应用失败时使用已有的五语言提示。[组件回归](../../desktop/src/components/layout/OpenProjectMenu.test.tsx) 覆盖上述入口及单目标直开、空路径和图标加载。
- **第一阶段浏览器实测**。Chromium 加载真实 TabBar、菜单和生产样式，模拟桌面环境与外部应用接口。1366px 宽时菜单仍为 220px。390px 宽且含长应用名时左边界从 −124px 移到 12px。390 × 250px 的 16 项列表底边从 632px 移到 238px，End 可滚至末项。六主题、五语言、两种窗口共 60 组检查通过，另测会话与草稿路径、外部点击、重复触发、窗口调整、加载重试及失败提示。原生 Electron 和实际启动 IDE 待验证。

后续视觉评审先看阅读层级、控件对齐和文字密度。桌面长内容使用不透明表面，玻璃限于紧凑的临时浮层、输入外壳和速览，检查关闭模糊与降低透明度时的回退。站点按 [Wandor 规范](site-maintenance.md) 使用纸张插画。动效围绕用户触发的状态变化，检查减少动效时的信息完整性。

## 复核口径

初始盘点使用 TypeScript AST 解析四端已提交的 JS、JSX、TS、TSX，排除测试、声明、mock、fixture 和 dev 目录。桌面原生标签与函数调用只查 `desktop/src/components` 下 356 个文件。共享组件查整个 `desktop/src`、`site/src`、`mobile/src`，按直接命名导入及其 JSX 起始标签计数，排除各自基础组件目录或 kit 文件。设置页组件单查 SettingsSection 模块。CLI 查 `src` 中设计系统目录外的直接模块导入。

函数只计实际调用，内联样式只计直接对象字面量，字号与行高只计同一对象中的数值。按调用文件去重时，同一文件不同分支合为一个文件。源码计数用于定位复核对象，视觉结论以真实渲染为准。
