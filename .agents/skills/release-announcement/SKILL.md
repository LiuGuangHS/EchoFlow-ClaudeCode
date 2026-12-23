---
name: release-announcement
description: 为 EchoFlow 指定版本（默认最新）制作微信群发布短文案或 PNG 长图。仅阅读、审查发布说明或操作 GitHub Release 时不触发。
---

# 版本宣传材料

按用户指定交付，默认提供长图与短文案。发送、发布需另有授权。在仓库根目录使用独立修订目录，保留已有文件。

```bash
script=.agents/skills/release-announcement/scripts/release_poster.py
mkdir -p artifacts/release-posters
out=$(mktemp -d artifacts/release-posters/revision-XXXXXXXX) || exit 1
python3 "$script" scan --repo . --out "$out/scan.json"
```

指定版本时加 `--version <版本号>`。默认按语义版本比较工作区、HEAD、本地 main 与已有 origin/main 的文件树。交付时注明版本、文件及实际来源。

仅使用所选中文原文，保留适用条件，空类别留空。需要文案时按[编辑规范](references/editorial-brief.md)写 wechat-copy.txt，最多三句，包含版本、1–2 项实际变化、感谢与看图提示。下载入口先核实对应 Release，避免暗示未经核实的发布状态。

需要长图时，按[数据格式](references/poster-spec.md)在本次目录编写 poster-spec.json。逐项核对 credit_candidate 和贡献上下文，排除普通提及。正式图由脚本核验 GitHub ID 和真实头像，avatar_path 仅供离线测试。核验失败报告账号和原因，暂停正式图，继续可独立交付的文案。

```bash
python3 "$script" render --scan "$out/scan.json" --spec "$out/poster-spec.json" --out "$out/poster.png"
```

长图遵守[编辑规范](references/editorial-brief.md)中的瑞士大字版式。正文与头像由脚本绘制，明确要求的插画限无字装饰。检查原图与 390px 宽预览的首屏重点、正文可读性、长标题和链接换行、头像与 ID、空区块。报告未核实项，生成物留在忽略目录。

`scan` 只用 Python 标准库；`render` 需要 Pillow 和可用的中文系统字体。缺依赖时先查看项目已有运行环境，不为一次制图修改生产依赖。GitHub 头像获取是公开只读请求；失败时给出具体账号和原因。

修改模板后运行 `python3 -m unittest discover -s .agents/skills/release-announcement/scripts -p 'test_*.py' -v`（需要同样的 Pillow 和中文字体）。测试覆盖纯功能/纯修复、首项落在手机首屏、段落末行孤字、长文本与超长版本号边界、离线贡献者、文字重叠和各色带对比度；再用真实 release note 渲染并检查手机预览。美术调整必须落到脚本和本目录的参考说明中，不能只改变一次生成时的提示词。
