# 增强翻译与英译中对照

[油猴安装文件](../userscript/open-translate.user.js) · [安装和更新](USERSCRIPT.md) · [服务与上下文](PROVIDERS.md) · [隐私说明](../PRIVACY.md)

从 0.3.0 起默认开启。油猴版右键点击悬浮球，切换「增强翻译」。扩展版在「阅读与交互」里切换。默认 Google 服务无需密钥，开关不会自动启用另一家服务。

## 一条实测的产品演示帖

下例为自拟测试文本。网页中账号是由多层元素组成的链接。使用 Chrome 和 Tampermonkey 5.5.1 安装本仓库的脚本，实测默认 Google 网页接口。

> Gemini 3.1 Nova + @DesignWorks official 3D asset (from their website) + iPad Pro running in mobile Safari + hand tracking

| 版本               | 结果                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| 0.2.0 纯文本基线   | Gemini 3.1 Nova + @DesignWorks 官方 3D 资源（来自其网站）+ 在移动 Safari 中运行的 iPad Pro + 手部追踪 |
| 0.3.0 开启增强翻译 | Gemini 3.1 Nova + 来自 @DesignWorks 官方网站的 3D 资源 + 在 iPad Pro 上的 Safari 中运行 + 手部追踪    |

这类短句省略了动作主体。增强翻译把移动设备理解为运行环境，把 Safari 理解为浏览器。只有简短列表和特定的设备、浏览器搭配会触发该处理。如果产品恰巧与设备同名，这一判断可能出错。可以关掉增强翻译核对，或给常用专名指定术语。

## 公开客户端里能观察到什么

静态检查了沉浸式翻译[公开油猴安装包](https://download.immersivetranslate.com/immersive-translate.user.js)的 1.36.5 版本，结合其[高级规则](https://immersivetranslate.com/zh-Hans/docs/advanced/)和[提示词说明](https://immersivetranslate.com/zh-Hans/docs/prompts/)核对客户端行为。公开包会按站点覆盖通用规则，在 X 的正文中区分行内元素与完整段落，分别准备纯文本、富文本和需保留的内容，并根据标记密度调整富文本处理。其提示词配置还区分单段和多段请求。

可见范围限于公开客户端。无法从这里确认服务端的模型、训练数据或译后处理。下面的实现独立编写，未引入对方源码、账户凭据、私有接口或运行时依赖。评测比较的是 Open Translate 自己的两个版本。

- **段落与链接**　[正文提取](../src/content/segments.ts)把帖子里包住账号的多层排版元素视作同一段，保留正常文章的分段。发送前复查隐藏区域、排除规则和可编辑内容。链接地址留在浏览器，译文只恢复允许的标记。原本写在文字里的网址另按文本规则处理。
- **临时代号**　[专名识别](../src/shared/quality.ts)保护账号、话题、常见型号、技术标识符及版本。Google 译成中文时使用形似单词的代号，减少数字括号导致的断句。[还原逻辑](../src/shared/text.ts)检查编号与数量，允许独立词项换序，校验结构标记的相对顺序。无法安全恢复时分开重译可读部分，可能增加请求。
- **语境与术语**　简中界面短语仅在识别出的控件、导航、标题等位置使用，优先考虑用户术语。识别 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/) 格式和带编号的 PR 引用。普通文章里单独出现的 `feat` 和 `PR` 仍由服务判断。
- **前文参考**　DeepL 和支持提示词的模型可以分别为网页或工作台开启前文参考。两个选项默认关闭。默认 Google 流程不会拼接相邻段落，不会把网页地址或标题当作额外的翻译提示。

## X 上的列表和专名

对照时，在离线临时浏览器里用同一份[模拟推文](../tests/fixtures/twitter.html)和本地响应观察公开版 1.36.5。示例回复中，仅译文模式保留账号链接，在原有行内元素里替换文字。双语模式把译文追加到正文框内。两种模式下回复仍为 15 像素字号、20 像素行高。这是对当前样例的观察，在线规则和其他站点可能不同。

开译在默认字号下先检查译文与原有文字节点能否逐一对应，一致时只改文字并记录原值。展开、滚动或还原时，仅恢复仍是先前译文的节点。遇到无法对应的结构或自定义缩放，则在正文内显示独立译文。双语模式沿用正文的字体和行高。没有展开按钮时，才对实际被截断的正文临时放宽行数限制。

[站点规则](../src/content/twitter.ts)只选取能识别的内容区。遇到列表时，换行会同时作为文本边界和可校验的排版标记保留。即便服务把空行压成空格，排版标记仍可恢复分行。允许在一行内调整词序，跨分行交换专名会触发标记校验。译文无法安全恢复时保留原文。

英译中文时，同一段里先写出 Gemini Helium、GPT 6.3 Astra、Mythos 5.2，再次出现的 Helium、Astra、Mythos 也会受到保护。这个判断仅在当前段落生效。没有相关型号上下文的普通单词仍由服务翻译。用户术语优先于内置型号规则。

[手机样例](USERSCRIPT.md#x推特)使用固定译文，检验的是提取、分行、链接和还原。它不用于评估 Google 的翻译准确率。

## 86 条样本的结果

2026-12-19，自动识别源语言，简体中文，默认 Google 网页接口，无自定义术语。对比 0.2.0（`9f15dc2`）和 0.3.0。相同请求复用同一份响应以减少服务波动，两个版本各自经过自己的翻译队列。下表每行都有对应的小样本指标，不能据此推算整句翻译准确率。

| 样本                   | 条数 | 指标                                                         | 0.2.0 | 0.3.0 |
| ---------------------- | ---: | ------------------------------------------------------------ | ----: | ----: |
| 自拟社交帖             |   16 | 账号、标签、大小写、型号及链接标记按预先列出的字符串逐项保留 | 35/40 | 40/40 |
| VS Code、pnpm 发布记录 |   22 | 账号、命令、包名和平台标识逐项保留                           | 24/24 | 24/24 |
| 其中带 PR 编号的记录   |   15 | 完整保留 `PR #数字`                                          | 12/15 | 15/15 |
| Gitea 界面             |   16 | 与项目简中译文完全相同                                       |  7/16 |  8/16 |
| Tatoeba 日常句         |   16 | 与收录中文逐字相同                                           |  3/16 |  3/16 |
| Kubernetes 文档        |   16 | 与中文文档逐字相同                                           |  2/16 |  2/16 |

PR 行是发布记录的子集。两版均完成 86 条，经过队列的翻译请求分别为 86 次和 84 次，其中两个界面短语由本地处理。`Go Back` 从“回去”变为“返回”，发布标题的 `feat:` 从“壮举”变为“新功能”。日常组输出全部相同。参考译文可能有多种合理写法，逐字相同只是一项保守检查。

样本用于发现和修复问题，未做独立盲评。译文仍可能误判省略的主语、技术动词和多义词。遇到专业文章可以先配置术语库。付费模型的请求格式和上下文隔离使用模拟响应验证，未比较付费模型的实际译文。

## 复跑和出处

`npm test` 离线检查标记、换序、回退、分段、术语优先级和作用范围。`npm run test:quality -- --live` 只向 Google 发送[仓库内 16 条自拟样本](../tests/fixtures/quality.json)的两种处理结果，逐条输出开关对照。关闭增强翻译用于比较当前处理链，精确复现历史版本需要检出相应提交。联网结果可能变化。`npm run test:tampermonkey` 的真实安装步骤见[贡献说明](../CONTRIBUTING.md)。

外部语料仅用于本次抽查，仓库不分发其原文和译文。以下为样本索引。

- [Tatoeba 中英句对](https://www.manythings.org/anki/)的 `cmn-eng.zip`，共 32,028 行，授权见 [Tatoeba 使用条款](https://tatoeba.org/en/terms_of_use)。文件 SHA-256 为 `d606361aa7312dcdfb15ef4fc51cb1e7ed8bc2dc608a7b192626cd36e8403106`。在 `cmn.txt` 中从 1 开始的行号为 `28770 21243 29692 21594 22312 29389 31459 19347 20350 31867 23557 21298 20993 19774 26998 25038`。
- [Gitea v1.23.8](https://github.com/go-gitea/gitea/tree/v1.23.8/options/locale) 英文和简中语言文件配对。节名与键为 `activities install/run_user twofa_scratch install/env_config_keys show_timestamps cancel install/domain preview editor/buttons.list.unordered.tooltip install/mail_notify install/admin_email home/show_only_unarchived go_back install/mailer_user install/admin_name install/offline_mode`。
- [Kubernetes 文档](https://github.com/kubernetes/website/tree/main/content/zh-cn/docs/concepts)按英文注释与紧随的中文段落配对，取各自第一段，去掉 Markdown 格式。按匹配顺序从 0 开始，`workloads/pods/_index.md` 取 21、22，`services-networking/service.md` 取 83、120、115、71、76、64、121、111，`overview/working-with-objects/labels.md` 取 8、21、29、12、10，`overview/_index.md` 取 24。
- [VS Code 1.96](https://github.com/microsoft/vscode-docs/blob/main/release-notes/v1_96.md) 的 Git 文件对象 `54fb4ea171795264be6da7da6fbf58026501066a`，行号 `163 165 524 622 782 847 783 772 775 788 824 857 802 787 814 789 770 771 781 812`。[pnpm v10.12.1](https://github.com/pnpm/pnpm/blob/v10.12.1/pnpm/CHANGELOG.md) 的行号 139、359。移除 Markdown 链接地址、列表前缀和反引号后检查可见文字。
