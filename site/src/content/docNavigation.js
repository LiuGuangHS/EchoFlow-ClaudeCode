const groups = [
  {
    id: 'quick-start',
    zh: '快速开始',
    en: 'Quick start',
    sections: [
      {
        id: 'first-use',
        zh: '第一次使用',
        en: 'First use',
        pages: [
          ['/start', '快速开始', 'Quick start'],
          ['/start/install', '下载与安装', 'Download and install'],
          ['/start/models', '选择并连接模型', 'Connect a model'],
          ['/start/first-session', '完成第一条会话', 'First session']
        ],
        next: '/cases'
      }
    ]
  },
  {
    id: 'models-account',
    zh: '模型与账号',
    en: 'Models and accounts',
    sections: [
      {
        id: 'account-setup',
        zh: '账号与配置',
        en: 'Accounts and configuration',
        pages: [
          ['/start/account', '登录 EchoFlow SiHub', 'Sign in to SiHub'],
          ['/desktop/config-sharing', '导入与分享模型配置', 'Share model settings'],
          ['/desktop/deepseek-harness', '使用 DeepSeek Harness', 'DeepSeek Harness']
        ],
        next: '/start/first-session'
      }
    ]
  },
  {
    id: 'cases',
    zh: '实战案例',
    en: 'Practical guides',
    sections: [
      {
        id: 'practice',
        zh: '练习与验收',
        en: 'Practice and review',
        pages: [
          ['/cases', '按任务选择案例', 'Choose a guide'],
          ['/cases/explore-project', '读懂陌生项目', 'Explore a project'],
          ['/cases/fix-bug', '修复 Bug 并验证', 'Fix and verify a bug'],
          ['/cases/ship-feature', '实现功能并预览网页', 'Build a web feature'],
          ['/cases/daily-review', '建立每日代码审查', 'Daily code review'],
          ['/cases/phone-handoff', '用手机接力会话', 'Continue on your phone']
        ],
        next: '/desktop'
      }
    ]
  },
  {
    id: 'desktop',
    zh: '桌面工作台',
    en: 'Desktop workspace',
    sections: [
      {
        id: 'sessions-workspace',
        zh: '会话与工作区',
        en: 'Sessions and workspace',
        pages: [
          ['/desktop', '桌面功能总览', 'Desktop overview'],
          ['/desktop/sessions', '会话、权限与审阅', 'Sessions and permissions'],
          ['/desktop/workspace', '工作区与差异审阅', 'Workspace and diffs']
        ],
        next: '/desktop/settings'
      },
      {
        id: 'preferences',
        zh: '偏好与个性化',
        en: 'Preferences',
        pages: [
          ['/desktop/settings', '设置速查', 'Settings reference'],
          ['/desktop/pets', '桌面宠物', 'Desktop pet']
        ],
        next: '/desktop/agents'
      }
    ]
  },
  {
    id: 'automation',
    zh: '自动化与扩展',
    en: 'Automation and extensions',
    sections: [
      {
        id: 'orchestration',
        zh: '任务编排',
        en: 'Task orchestration',
        pages: [
          ['/desktop/agents', '拆分任务与子 Agent', 'Tasks and subagents'],
          ['/desktop/agent-teams', 'Agent Teams 团队协作', 'Agent Teams'],
          ['/desktop/dynamic-workflow', '动态工作流', 'Dynamic workflows'],
          ['/desktop/schedule', '定时任务', 'Scheduled tasks'],
          ['/internals/agent', '多 Agent 进阶指南', 'Advanced multi-agent guide']
        ],
        next: '/desktop/skills'
      },
      {
        id: 'skills-tools-memory',
        zh: '技能、工具与记忆',
        en: 'Skills, tools and memory',
        pages: [
          ['/desktop/skills', '安装和管理技能', 'Install and manage skills'],
          ['/internals/skills', '编写与调用技能', 'Write and invoke skills'],
          ['/desktop/connectors', '连接第三方应用', 'Connect third-party apps'],
          ['/desktop/computer-use', '使用 Computer Use', 'Use Computer Use'],
          ['/internals/memory', '管理记忆', 'Manage memory']
        ],
        next: '/mobile'
      }
    ]
  },
  {
    id: 'mobile-im',
    zh: '手机与 IM',
    en: 'Phone and messaging',
    sections: [
      {
        id: 'phone',
        zh: '从手机继续',
        en: 'Continue on your phone',
        pages: [
          ['/mobile', '选择手机接入方式', 'Choose phone access'],
          ['/desktop/remote', '浏览器扫码与外出连接', 'Browser pairing and remote access'],
          ['/desktop/remote-hosts', '远程主机', 'Remote hosts']
        ],
        next: '/im'
      },
      {
        id: 'messaging',
        zh: '聊天软件',
        en: 'Messaging apps',
        pages: [
          ['/im', '选择聊天平台', 'Choose a messaging app'],
          ['/im/wechat', '微信', 'WeChat'],
          ['/im/wecom', '企业微信', 'WeCom'],
          ['/im/feishu', '飞书', 'Feishu'],
          ['/im/dingtalk', '钉钉', 'DingTalk'],
          ['/im/qq', 'QQ', 'QQ'],
          ['/im/telegram', 'Telegram', 'Telegram'],
          ['/im/whatsapp', 'WhatsApp', 'WhatsApp'],
          ['/im/slack', 'Slack', 'Slack']
        ],
        next: '/start/troubleshooting'
      }
    ]
  },
  {
    id: 'help-safety',
    zh: '帮助与安全',
    en: 'Help and safety',
    sections: [
      {
        id: 'help',
        zh: '遇到问题',
        en: 'Get help',
        pages: [
          ['/start/troubleshooting', '按症状排查', 'Troubleshoot by symptom'],
          ['/start/faq', '常见问题', 'FAQ']
        ],
        next: '/start/privacy'
      },
      {
        id: 'safety',
        zh: '安全与数据',
        en: 'Safety and data',
        pages: [
          ['/start/privacy', '隐私与联网', 'Privacy and network access'],
          ['/start/code-signing', '安装包签名政策', 'Code signing policy']
        ]
      }
    ]
  },
  {
    id: 'developers',
    zh: '开发者文档',
    en: 'Developer docs',
    separate: true,
    sections: [
      {
        id: 'cli',
        zh: '命令行',
        en: 'Command line',
        pages: [
          ['/cli', '命令行安装与启动', 'Install and run the CLI'],
          ['/cli/reference', '命令参考', 'Command reference'],
          ['/cli/env', '环境变量', 'Environment variables']
        ],
        next: '/internals'
      },
      {
        id: 'architecture',
        zh: '架构与集成',
        en: 'Architecture and integrations',
        pages: [
          ['/internals', '架构总览', 'Architecture overview'],
          ['/internals/structure', '项目结构', 'Project structure'],
          ['/internals/desktop', '桌面端架构', 'Desktop architecture'],
          ['/internals/server', '本地服务与 API', 'Local server and API'],
          ['/desktop/deep-link-protocol', '深链接协议', 'Deep link protocol'],
          ['/internals/execution-boundaries', '执行与数据边界', 'Execution and data boundaries']
        ],
        next: '/internals/agent-framework'
      },
      {
        id: 'implementation',
        zh: '实现原理',
        en: 'Implementation',
        pages: [
          ['/internals/agent-framework', 'Agent 框架', 'Agent framework'],
          ['/internals/agent-internals', '多 Agent 实现', 'Multi-agent internals'],
          ['/internals/skills-internals', 'Skills 实现', 'Skills internals'],
          ['/internals/memory-internals', '记忆系统实现', 'Memory internals'],
          ['/internals/autodream', 'AutoDream 记忆整合', 'AutoDream'],
          ['/internals/computer-use', 'Computer Use 架构', 'Computer Use architecture'],
          ['/internals/computer-use-contracts', 'Computer Use 协议与验证', 'Computer Use contracts'],
          ['/internals/channel', 'Channel 系统', 'Channel system']
        ],
        next: '/internals/contributing'
      },
      {
        id: 'contributing',
        zh: '贡献',
        en: 'Contributing',
        pages: [
          ['/internals/contributing', '参与贡献与质量检查', 'Contributing and quality checks']
        ],
        next: null
      }
    ]
  }
]

export const docGroups = groups.map(group => ({
  ...group,
  sections: group.sections.map(section => ({
    ...section,
    pages: section.pages.map(([route, zh, en]) => ({ route, zh, en }))
  }))
}))

export const docPages = docGroups.flatMap(group =>
  group.sections.flatMap(section =>
    section.pages.map((page, pageRank) => ({
      ...page,
      group: group.id,
      section: section.id,
      next: pageRank === section.pages.length - 1 ? section.next || null : null,
      separate: Boolean(group.separate)
    }))
  )
)

const pagesByRoute = new Map(docPages.map(page => [page.route, page]))

export function docPageForRoute(route) {
  const bare = route === '/en' || route.startsWith('/en/') ? route.slice(3) || '/' : route
  return pagesByRoute.get(bare.toLowerCase()) || null
}

export function docGroupForRoute(route) {
  const page = docPageForRoute(route)
  return page ? docGroups.find(group => group.id === page.group) : null
}
