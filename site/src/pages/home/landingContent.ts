export type LandingLocale = 'zh' | 'en'
export type TaskCategory = 'code' | 'apps' | 'review'
export type FeatureId = 'teams' | 'computer-use' | 'models' | 'workbench' | 'skills'

// Mobile distribution is not verified for EchoFlow; link to availability documentation.
export const MOBILE_LINKS = {
  android: 'https://agentmates.echoflow.cn/desktop/remote',
  testFlight: 'https://agentmates.echoflow.cn/en/desktop/remote'
}

export interface TaskSuggestion {
  label: string
  prompt: string
  category: TaskCategory
}

export interface LandingFeature {
  id: FeatureId
  tab: string
  title: string
  body: string
  route: string
  alt: string
}

export interface LandingContent {
  screenshotNote: string
  hero: {
    headline: string
    accent: string
    description: [string, string]
    desktopAlt: string
    phoneAlt: string
  }
  overview: { tab: string; title: string; body: string; route: string }
  downloads: {
    desktop: string
    android: string
    iphone: string
    androidLabel: string
    iphoneLabel: string
    requirement: string
  }
  mobile: {
    description: string
    abilities: { title: string; body: string }[]
    connection: string
    docs: string
    route: string
    screens: { caption: string; alt: string }[]
  }
  taskSuggestions: TaskSuggestion[]
  features: LandingFeature[]
  workflowSteps: { title: string; body: string; route: string }[]
  faqs: { question: string; answer: string }[]
}

export const landingContent: Record<LandingLocale, LandingContent> = {
  zh: {
    screenshotNote: '截图使用合成会话、录制结果与本地演示，非在线执行或原生端验收证据。手机画面均为 H5 浏览器。',
    hero: {
      headline: '把 AI 编程工作台',
      accent: '装进口袋',
      description: ['用熟悉的模型并行开发，逐行审阅改动。', '离开电脑，手机扫码就能审批、派任务。'],
      desktopAlt: 'EchoFlow AgentMates 桌面端：合成的欢迎会话，展示录制结果',
      phoneAlt: 'EchoFlow AgentMates 中文 H5 浏览器：合成的待审批请求，尚未批准或执行'
    },
    overview: {
      tab: '概览',
      title: '项目在电脑上，进度在手边。',
      body: '打开本地项目，说出你要做的改动。Agent 读代码、改文件、跑检查。你可以在桌面审阅差异，也可以用手机浏览器处理审批。',
      route: '/desktop'
    },
    downloads: {
      desktop: '下载桌面端',
      android: 'Android 分发状态',
      iphone: 'iPhone 分发状态',
      androidLabel: '查看 EchoFlow Android 分发状态',
      iphoneLabel: '查看 EchoFlow iPhone 分发状态',
      requirement: 'EchoFlow 手机安装包尚未核验，可先用手机浏览器连接。上游 v0.7.6 要求不代表 EchoFlow 版本承诺。'
    },
    mobile: {
      description: '用 Android 或 iPhone 的浏览器扫码连接。任务继续在电脑上跑，手机上就能看进度、做决定。',
      abilities: [
        { title: '审批命令', body: '允许或拒绝 Agent 运行命令、修改文件。' },
        { title: '回答提问', body: '选好答案，Agent 就能继续工作。' },
        { title: '派新任务', body: '发一句话，在电脑上开启新会话。' }
      ],
      connection: '同一 Wi-Fi 下直接连接，外出时走 Cloudflare。电脑需要开着，EchoFlow AgentMates 保持运行。',
      docs: '了解手机连接',
      route: '/desktop/remote',
      screens: [
        { caption: 'H5 首页：演示会话列表', alt: '中文 H5 浏览器首页：echoflow-demo 项目的合成会话列表' },
        { caption: 'H5 审批：演示请求，尚未批准或执行', alt: '中文 H5 浏览器审批面板：合成的待审批请求，尚未批准或执行' },
        { caption: 'H5 回复：演示发布说明', alt: '中文 H5 浏览器会话页：合成的 v0.7.6 发布说明，显示已完成状态' }
      ]
    },
    taskSuggestions: [
      { label: '设计页面', prompt: '帮我把这个项目的首页做得更好看。先了解现有风格，再完成页面，检查手机端，并告诉我改了什么。', category: 'code' },
      { label: '操作应用', prompt: '在「备忘录」里新建一条「本周计划」，写下阅读、散步和整理项目三个事项。只操作这一条笔记。', category: 'apps' },
      { label: '审阅代码', prompt: '审阅当前项目的未提交改动，找出可能的功能问题，说明对应文件、原因和建议。先不要修改文件。', category: 'review' }
    ],
    features: [
      {
        id: 'teams',
        tab: 'Agent Teams',
        title: '一个目标，一支团队。',
        body: '把大目标交给队长：它拆分任务、指派成员，成员各自并行推进。依赖关系、进度和成员之间的消息都在同一个面板里，结束后还能回看。',
        route: '/internals/agent',
        alt: 'Agent Teams 演示提案：2 个拟议成员及任务处于 review_pending 待审阅状态，均未开始'
      },
      {
        id: 'computer-use',
        tab: 'Computer Use',
        title: '让 Agent 操作应用。',
        body: 'macOS、Windows 和 Linux 都使用原生运行组件。macOS 14.4 及更新版本不移动真实鼠标；Windows 和 Linux 支持受控件与桌面环境限制的后台语义操作，物理输入可能占用真实鼠标或键盘。',
        route: '/desktop/computer-use',
        alt: 'Linux 上的 Computer Use 设置页：已禁用，运行组件不可用'
      },
      {
        id: 'models',
        tab: '多模型',
        title: '模型，随你选。',
        body: 'Claude、ChatGPT、Grok 官方账号直接登录，DeepSeek、Kimi、GLM 等常用 API 一键预设，本机的 Ollama、LM Studio 也能接。完整的 Agent 工作流需要模型支持工具调用。',
        route: '/start/models',
        alt: '输入框的模型菜单：无凭据的 EchoFlow 演示目录，展示 3 个模型'
      },
      {
        id: 'workbench',
        tab: '工作台',
        title: '多个任务，一个窗口。',
        body: '多个会话同时推进，内置浏览器直接预览页面，改动按文件逐个审阅、留下行级意见，都在一个桌面窗口里完成。',
        route: '/desktop/workspace',
        alt: '桌面工作台：合成会话与录制结果，内置浏览器展示静态双语本地演示页面'
      },
      {
        id: 'skills',
        tab: '技能市场',
        title: '社区技能，按需安装。',
        body: '浏览 ClawHub 与 SkillHub 的精选技能，来源和安全扫描状态摆在明处，一键安装。技能来自社区第三方，安装前先看一眼技能文件。',
        route: '/desktop/skills',
        alt: '技能市场：内置目录的 398 个技能及其扫描状态徽标；徽标非独立安全审计结论'
      }
    ],
    workflowSteps: [
      { title: '安装桌面端', body: '选择适合你电脑的 macOS、Windows 或 Linux 版本，下载并安装。', route: '/start/install' },
      { title: '连接模型', body: '登录官方账号、配置 API 服务，或连接电脑上的本地模型。', route: '/start/models' },
      { title: '发起任务', body: '打开项目文件夹，说清目标和范围，再选好这次任务的权限。', route: '/start/first-session' },
      { title: '审阅改动', body: '逐个文件检查差异，预览页面，在需要调整的地方留下行级反馈。', route: '/desktop/workspace' }
    ],
    faqs: [
      { question: 'EchoFlow AgentMates 的使用条款是什么？', answer: '请阅读仓库 LICENSE 与 THIRD_PARTY_LICENSES.md。根许可证仅保留 EchoFlow AgentMates 原创内容的全部权利；该原创内容的授权须另行取得由 LiuGuangHS / EchoFlow AgentMates 签署的书面协议。它不授予第三方代码许可，也不是完整的最终用户许可协议。第三方代码保留各自适用的许可与声明。模型订阅和 API 费用由相应服务商收取。' },
      { question: '我的设备能用吗？', answer: '桌面应用提供 macOS、Windows 和 Linux 安装包，支持对应的 Intel / AMD 与 ARM 架构，按下载指南选择适合系统的版本即可。手机连接支持浏览器扫码接力；EchoFlow Android / iPhone 安装包分发状态以发布页及手机连接文档为准。Computer Use 的平台支持有所不同，见下方说明。' },
      { question: '手机怎么连上电脑？', answer: '在桌面端「手机连接」里开启浏览器连接并扫码配对：同一 Wi-Fi 下直接连接，外出时走 Cloudflare。EchoFlow 手机安装包尚未核验，上游 APK 和 TestFlight 群组不属于 EchoFlow 分发渠道。任务始终在电脑上运行。' },
      { question: '可以用我已经有的模型吗？', answer: '可以。支持通过 Claude、ChatGPT、Grok 官方账号登录，也可配置第三方 API 或连接本地模型。可用模型取决于账号权限和服务商；完整的 Agent 工作流还需要模型支持工具调用。' },
      { question: 'Computer Use 会抢我的鼠标吗？', answer: 'macOS 14.4 及更新版本的原生运行组件不移动真实鼠标；Windows 和 Linux 支持受控件与桌面环境限制的后台语义操作，物理输入可能占用真实鼠标或键盘。Linux 需要可用的图形会话与 AT-SPI 服务；后台操作仍可能改变应用焦点或内容，不会创建独立虚拟桌面。启用前需要完成应用内确认及相应系统授权。' },
      { question: '我能控制 AI 改哪些东西吗？', answer: '可以选择权限模式。默认「询问权限」会在需要授权的写文件、执行命令操作前请求确认，也可以切换到仅规划等模式。编辑后可在工作区审阅差异、留下反馈。Computer Use 单独启用并确认后可操作所有受支持应用，因此也要在任务中写清范围。' }
    ]
  },
  en: {
    screenshotNote: 'Screenshots use synthetic conversations, recorded results, and local demos, not evidence of live execution or native app acceptance testing. All phone views are H5 browser screens.',
    hero: {
      headline: 'Your AI workspace, ',
      accent: 'anywhere.',
      description: ['Parallel sessions, Agent Teams, Computer Use, and any model you like.', 'Pair your phone to approve and start tasks away from your desk.'],
      desktopAlt: 'EchoFlow AgentMates desktop (Chinese interface): a synthetic welcome conversation with recorded results',
      phoneAlt: 'EchoFlow AgentMates H5 browser (Chinese interface): a synthetic pending request, not approved or executed'
    },
    overview: {
      tab: 'Overview',
      title: 'At your desk and on the go.',
      body: 'Open a local project and describe a change. Your agent reads the code, edits files and runs checks. Review the diff on your desktop or approve requests from your phone browser.',
      route: '/en/desktop'
    },
    downloads: {
      desktop: 'Get the desktop app',
      android: 'Android availability',
      iphone: 'iPhone availability',
      androidLabel: 'Check EchoFlow Android availability',
      iphoneLabel: 'Check EchoFlow iPhone availability',
      requirement: 'EchoFlow mobile packages are not verified; use the phone browser meanwhile. The upstream v0.7.6 requirement is not an EchoFlow version promise.'
    },
    mobile: {
      description: 'Scan a QR code in your Android or iPhone browser. Follow progress on your phone while tasks run on your computer.',
      abilities: [
        { title: 'Approve requests', body: 'Allow or deny commands and file edits.' },
        { title: 'Answer questions', body: 'Choose an answer so the agent can continue.' },
        { title: 'Start new tasks', body: 'Send a message to start a session on your computer.' }
      ],
      connection: 'Connect directly on the same Wi-Fi, or through Cloudflare when you are away. Your computer stays on with EchoFlow AgentMates running.',
      docs: 'How phone pairing works',
      route: '/en/desktop/remote',
      screens: [
        { caption: 'H5 home: demo sessions', alt: 'H5 browser home (Chinese interface): synthetic sessions in the echoflow-demo project' },
        { caption: 'H5 approval: demo request, not approved or executed', alt: 'H5 browser approval panel (Chinese interface): a synthetic pending request, not approved or executed' },
        { caption: 'H5 reply: demo release notes', alt: 'H5 browser conversation (Chinese interface): synthetic v0.7.6 release notes with completed status' }
      ]
    },
    taskSuggestions: [
      { label: 'Build a page', prompt: 'Redesign this project’s homepage. Match the existing style, check it on mobile and tell me what changed.', category: 'code' },
      { label: 'Use apps', prompt: 'In Notes, create “This week” with three tasks: read, take a walk and tidy up the project. Only edit this note.', category: 'apps' },
      { label: 'Review code', prompt: 'Review uncommitted changes for bugs. List affected files, explain each issue and suggest fixes. Don’t edit files.', category: 'review' }
    ],
    features: [
      {
        id: 'teams',
        tab: 'Agent Teams',
        title: 'One goal, one team.',
        body: 'Hand a large goal to a team lead. It splits the work and assigns teammates who run in parallel, with dependencies, progress, and every message between them on one board you can replay afterwards.',
        route: '/en/internals/agent',
        alt: 'Agent Teams demo proposal (Chinese interface): 2 proposed members and tasks in review_pending, none started'
      },
      {
        id: 'computer-use',
        tab: 'Computer Use',
        title: 'Let your agent work across apps.',
        body: 'macOS, Windows, and Linux use native runtimes. On macOS 14.4 and later, operations do not move your physical mouse. Windows and Linux support background semantic operations where the control and desktop environment allow them; physical input may use your mouse or keyboard.',
        route: '/en/desktop/computer-use',
        alt: 'Computer Use settings on Linux (Chinese interface): disabled, runtime unavailable'
      },
      {
        id: 'models',
        tab: 'Models',
        title: 'Any model you want.',
        body: 'Sign in with an official Claude, ChatGPT, or Grok account, pick a preset for DeepSeek, Kimi, GLM, and other APIs, or connect Ollama and LM Studio on your own machine. Full agent workflows need a model that supports tool calling.',
        route: '/en/start/models',
        alt: 'Composer model menu (Chinese interface): EchoFlow demo catalog with 3 models, configured without credentials'
      },
      {
        id: 'workbench',
        tab: 'Workbench',
        title: 'Many tasks, one window.',
        body: 'Run several sessions at once, preview pages in the built-in browser, and review changes file by file with line comments, all in one desktop app.',
        route: '/en/desktop/workspace',
        alt: 'Desktop workbench (Chinese interface): a synthetic conversation with recorded results and a static bilingual local demo in the built-in browser'
      },
      {
        id: 'skills',
        tab: 'Skills',
        title: 'Install a skill, use it now.',
        body: 'Browse curated skills from ClawHub and SkillHub with their source and security scan status in plain view, then install in one click. Skills come from community sources, so look over the files before installing.',
        route: '/en/desktop/skills',
        alt: 'Skills Market (Chinese interface): 398 skills in the bundled catalog with scan-status badges, not an independent security audit'
      }
    ],
    workflowSteps: [
      { title: 'Install the desktop app', body: 'Download and install the build for macOS, Windows, or Linux.', route: '/en/start/install' },
      { title: 'Connect a model', body: 'Choose an official account, an API, or a local model.', route: '/en/start/models' },
      { title: 'Start a task', body: 'Open a project folder, describe the goal and scope, and choose a permission mode.', route: '/en/start/first-session' },
      { title: 'Review changes', body: 'Check the diff file by file, preview the page, and leave feedback on individual lines.', route: '/en/desktop/workspace' }
    ],
    faqs: [
      { question: 'What are the EchoFlow AgentMates use terms?', answer: 'Read LICENSE and THIRD_PARTY_LICENSES.md in the repository. The root license reserves all rights in original EchoFlow AgentMates work only. Permission for that work requires a separate written agreement signed by LiuGuangHS / EchoFlow AgentMates. It does not license third-party code and is not a full end-user license agreement. Third-party code retains its applicable licenses and notices. Model subscriptions and API usage are billed separately by your provider.' },
      { question: 'Will it work on my devices?', answer: 'Desktop packages are available for macOS, Windows, and Linux, with supported Intel / AMD and ARM builds. Choose the right package in the installation guide. Phone access supports browser pairing; check the release page and phone connection guide for EchoFlow Android / iPhone package availability. Computer Use has separate platform requirements, described below.' },
      { question: 'How do I connect my phone?', answer: 'Enable browser access under Phone connection in the desktop app and scan its QR code. Connect directly on the same Wi-Fi, or through Cloudflare when away. EchoFlow mobile packages are not verified; upstream APKs and TestFlight groups are not EchoFlow distribution channels. Tasks always run on your computer.' },
      { question: 'Can I use a model I already have?', answer: 'Yes. Sign in with an official Claude, ChatGPT, or Grok account, configure a third-party API, or connect a local model. Available models depend on your account and provider. Agent workflows also require a model that supports tool calling.' },
      { question: 'Will Computer Use take over my mouse?', answer: 'On macOS 14.4 and later, native operations do not move your physical mouse. Windows and Linux support background semantic operations where the control and desktop environment allow them; physical input may use your mouse or keyboard. Linux needs an available graphical session and AT-SPI services. Background operations can still change app focus or content and do not create a separate virtual desktop. Enabling the feature requires in-app consent and the relevant system permissions.' },
      { question: 'Can I control what AI changes?', answer: 'Choose a permission mode. The default Ask mode requests approval for file writes and commands that require authorization; other modes include planning only. Review edits and leave feedback in the workspace. Computer Use is enabled separately: once confirmed, it can operate all supported apps, so define the scope in your task as well.' }
    ]
  }
}
