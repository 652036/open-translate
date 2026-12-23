# 增强翻译与英译中对照

[油猴安装文件](../userscript/open-translate.user.js) · [安装和更新](USERSCRIPT.md) · [服务与上下文](PROVIDERS.md) · [隐私说明](../PRIVACY.md)

从 0.3.0 起默认开启。油猴版右键点击悬浮球，切换「增强翻译」。扩展版在「阅读与交互」里切换。默认 Google 和可选的微软翻译网页接口均无需密钥，开关不会自动启用另一家服务。

## 短帖和数据

0.7.1 在增强翻译开启、源语言为英语或自动、目标为简体或繁体中文时，给 Google 和微软网页翻译增加以下处理。选择直译时跳过这组改写。其他语言仍可用原有服务翻译。[站点规则](../third_party/immersive-translate/README.md)负责选取网页内容，以下语言处理也适用于 X 以外的正文。

| 场景             | 有明确线索时的处理                                                                                                                       | 保留原意的边界                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 网络俚语         | 问职业前景的 `Is programming cooked?` 可译为「写代码这行是不是要凉了？」。球赛或开发语境中的 `Let her cook!` 可以是「让她好好发挥！」    | 食物烹饪仍按字面理解。指代不明时交给服务判断                                       |
| AI 与软件        | 区分模型与设备型号，保留能识别的产品、版本和技术词。结合发布、回滚等线索理解 `shipped` 和 `broke prod`                                   | 货物运输、保险经纪人等表述不套用开发用语                                           |
| 机械与规格       | 用峰值扭矩、扭矩密度、齿轮侧隙等表述处理规格行，保留 `CAN FD` 和尺寸。参数优化语境下理解 `hill climb`                                    | 普通的登山或骑行爬坡仍交给服务处理                                                 |
| 财经与性能       | 逐组核对起止值，避免把「功率从 52 W 升至 65 W，质量从 1.22 kg 降至 1.08 kg」写成两项都上升。能识别部分等值金额，如 `$1.5M` 和 150 万美元 | 只修正能与原文数值对应的方向词。排名、相同数值对重复出现、不同币种或量纲不明时跳过 |
| 体育、游戏与航天 | 篮球赛的 `OT` 可指加时，游戏补丁中的 `cooked` 可表示前景不妙，发射语境的 `payload deployment` 指有效载荷部署                             | 普通产品的 `launch` 仍可指产品发布                                                 |

在 X 详情页，只有能确认与主帖关联的回复才会参考主帖中的特定型号或俚语线索。引用帖和其他时间线帖子独立处理。用于消歧的标签留在本机，不会把主帖原文附到回复的网络请求中。

支持提示词的模型在非直译模式下也会收到提示，要求结合语境理解俚语，逐组核对数据、单位和估算语气。实际措辞取决于翻译服务。单元测试见[短帖](../tests/unit/social.test.ts)和[数值](../tests/unit/trends.test.ts)。

## 比较、转折和反问

从 0.6.5 起，Google 和微软网页翻译在增强英译中时会先看同一条帖子或同一段中的句子关系。重复出现的同一名称在送译时共用代号，账号链接、行内格式和术语仍单独校验。成对的 `vs`、`vs.` 和 `versus` 要能确认双方名称才会在本机组合。反问要区分句末称呼与被评价的主语。

| 自拟例句                                                  | 预期处理                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| It isn’t GitHub vs GitLab. It’s Google vs Microsoft.      | 这场较量不是“GitHub 对 GitLab”，而是“Google 对 Microsoft”。 |
| Isn’t that odd, Google?                                   | Google 不觉得这有点奇怪吗？                                 |
| Isn’t Google odd?                                         | 原文评价 Google，交给所选服务翻译                           |
| It’s not about saving time. It’s about avoiding mistakes. | 连成一句交给所选服务，保留两个分句和原有换行                |

例如 `It is not a matter of whether the system works.` 换行后接 `It is a matter of whether we can still trust the result when the data changes.` 时，先连成一个包含两处 `whether` 的问题。如果译文前半句是「问题不在于……」，只在这处换行后检查能否用「而在于」接续。不会拿相邻的回复或另一条帖子补写观点。

本地改写适用于自动检测或英语源、简体或繁体中文目标。关闭增强翻译或选择直译时跳过这一组改写。原文缺少标点时，称呼和时间含义可能需要结合上下文判断。结构不明确、带额外条件或名称无法确认时，保留内容交给所选服务。超出请求容量的文本优先在段落、句末和分句处切开。对话式翻译服务用提示词说明语气、否定范围和比较关系，最终表达由模型决定。

参见[句式测试](../tests/unit/phrasing.test.ts)与[手机网页回归测试](../tests/userscript.test.mjs)。测试同时检查语序、原帖空行、链接交互和还原。例句展示特定结构的处理效果，无法推断所有长句的翻译质量。

## 公司和产品名称

从 0.7.2 起，增强翻译在更多目标语言中也会使用[公开名称索引](../third_party/brands/README.md)。随版本自动带入，浏览时不联网查词，也不用手动维护名单。词条是候选。程序优先匹配完整名称，再检查相邻动词、产品后缀、财务语境以及普通词义。曾经保存的个人术语仍然优先。中文语境的词义替换和标点规则只在目标为中文时启用。

| 英文片段                                   | Google 和微软网页翻译增强英译中的本地处理          |
| ------------------------------------------ | -------------------------------------------------- |
| `Perplexity IPO before OpenAI. lol`        | Perplexity 比 OpenAI 先上市，哈哈。                |
| `- Boycott Anthropic.`                     | - 抵制 Anthropic。                                 |
| `We use Perplexity to measure perplexity.` | 前者保留产品名，后者使用“困惑度”。其余交给翻译服务 |
| `anthropic principle`                      | 人择原理                                           |
| `He stared in perplexity.`                 | 不套用品牌或技术义，由翻译服务处理                 |

上表前两行来自确定的短句结构，测试无需调用翻译服务。只有两端名称可以确认时才在本地处理上市先后的句式。日期、其他语序、多行正文和无法确认的实体继续交给所选服务。这些例句没有验证新闻事实。品牌识别和名称保护也用于常规文本，但新产品、普通词、缩写和口语转写仍可能误判。

用 32,028 条 Tatoeba 英文句子检查名称匹配，13 条触发了公开名称保护，新技术词匹配器没有额外触发。该数字只描述样本中的匹配量，不能当作准确率。可用下方复核命令与 [名称回归测试](../tests/unit/brands.test.ts) 查看处理边界。

### 微软翻译中的链接与账号

有些译文会把链接两侧的数字标记误读成书名号。结构校验失败时，旧的处理方式会拆开翻译，导致动词失去宾语。微软网页接口现在给结构标记加上字母前缀并用双花括号包裹，收到译文后还原并核对编号、数量、顺序和换行。原文已有相同代号时保留原来的表达，存疑时不改写链接。

2026-12-20 在同一组 16 条自拟样本上，分别关闭、开启增强翻译。两轮合计的不同请求由改动前的 38 次减到 32 次，最终两种状态都保留了 40/40 个指定名称与格式标记。样本中介绍创作者的 `Meet` 从断句后的「见面」变为「认识一下」。设备演示句仍有「在 Safari 中运行于 iPad Pro」这样的生硬表达。数值只适用于这次测试，不代表整句质量或线上服务保证。

### 技术词和普通词

可用 `npm run test:technical -- /path/to/documents/*.md` 离线检查英文 Markdown 中有多少技术词在翻译前被保护。脚本跳过围栏代码、行内代码和链接地址，按段统计送译前后仍然可见的目标词数量，不输出段落正文。2026-12-20 下载了 12 份公开的 SDK 和工具说明，得到 810 个样本段落。`Gemini` 有 118/118 处被保护，`agent` 和 `agents` 合计 198/235 处，`SDK` 和 `SDKs` 合计 84/84 处。保留原词不等于语义正确。缺少技术线索的短标题仍可能漏判。

先判断完整语境，再保护名称。举例来说，`Gemini Agent`、`Gemini Developer API` 和 `NorthwindAI Agent` 可以作为技术名称保留。链接或强调标签把名称分开时，按原标签边界分别保护。系统不会把一种用法固定到其他段落里的所有同名词。`a travel agent` 和 `the zodiac sign Gemini` 仍交给翻译服务按日常含义处理。

表示传递信息的动词搭配复数 `insights` 时，会参考所在分句的线索。数据分析或 AI 报告语境优先选「分析结果」，作者分享看法可以选「见解」。单数 `insight` 表示个人能力时不套用这条判断。

2026-12-20 用新版翻译队列和微软网页接口实测以下自拟例句，没有配置个人术语。

| 英文                                                                             | 实际输出                                                            |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| I asked Gemini Agent to review the reports. Gemini sends me insights every week. | 我让 Gemini Agent 审核了这些报告。Gemini 每周都会给我发送分析结果。 |
| We built a NorthwindAI Agent with a new SDK.                                     | 我们用新的 SDK 构建了一个 NorthwindAI Agent。                       |
| A travel agent helped us plan a trip.                                            | 一位旅行社帮我们规划了一次旅行。                                    |

最后一句没有把普通职业当作产品名，但服务混淆了机构和个人，比较自然的说法是「一位旅行顾问帮我们规划了行程」。同一测试环境中的 Google 网页接口返回 302 跳转，无法据此比较两家质量或判断额度。

0.6.0 复核时，Google 网页接口对公开测试短句返回了 302 验证页面，无法据此判断额度。MyMemory 返回了正常中文。[合成语音的联网示例](../third_party/vosk/README.md#另一次联网试用)单独选择了 MyMemory。脚本不会在某服务出错时自动把同一段文字交给其他服务。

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

可见范围限于公开客户端。无法从这里确认服务端的模型、训练数据或译后处理。当前商业版代码未纳入开译。0.5.0 引入了官方单独发布的[开源历史版 0.0.41](../third_party/immersive-translate/README.md)的站点规则，保留 MPL-2.0 许可及全部历史文件。安装包仅引用提取后的规则，不执行旧后台或加载商业版。评测比较的是 Open Translate 自己的两个版本。

- **段落与链接**　[正文提取](../src/content/segments.ts)把帖子里包住账号的多层排版元素视作同一段，保留正常文章的分段。发送前复查隐藏区域、排除规则和可编辑内容。链接地址留在浏览器，译文只恢复允许的标记。原本写在文字里的网址另按文本规则处理。
- **临时代号**　[专名识别](../src/shared/quality.ts)保护账号、话题、常见型号、技术标识符及版本。两个网页接口译成中文时使用形似单词的代号，减少数字括号导致的断句。[还原逻辑](../src/shared/text.ts)检查编号与数量，允许独立词项换序，校验结构标记的相对顺序。无法安全恢复时分开重译可读部分，可能增加请求。
- **语境与术语**　简中界面短语仅在识别出的控件、导航、标题等位置使用，优先考虑用户术语。识别 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/) 格式和带编号的 PR 引用。普通文章里单独出现的 `feat` 和 `PR` 仍由服务判断。
- **前文参考**　DeepL 和支持提示词的模型可以分别为网页或工作台开启前文参考。两个选项默认关闭。默认情况下 Google 和微软网页翻译不会拼接相邻段落，不会把网页地址或标题当作额外的翻译提示。

## X 上的列表和专名

对照时，在离线临时浏览器里用同一份[模拟推文](../tests/fixtures/twitter.html)和本地响应观察公开版 1.36.5。示例回复中，仅译文模式保留账号链接，在原有行内元素里替换文字。双语模式把译文追加到正文框内。两种模式下回复仍为 15 像素字号、20 像素行高。这是对当前样例的观察，在线规则和其他站点可能不同。

开译在默认字号下先检查译文与原有文字节点能否逐一对应，一致时只改文字并记录原值。展开、滚动或还原时，仅恢复仍是先前译文的节点。遇到无法对应的结构或自定义缩放，则在正文内显示独立译文。双语模式沿用正文的字体和行高。没有展开按钮时，才对实际被截断的正文临时放宽行数限制。

[站点规则](../src/content/twitter.ts)只选取能识别的内容区。遇到列表时，换行会同时作为文本边界和可校验的排版标记保留。即便服务把空行压成空格，排版标记仍可恢复分行。允许在一行内调整词序，跨分行交换专名会触发标记校验。译文无法安全恢复时保留原文。

英译中文时，同一段里先写出 Gemini Helium、GPT 6.3 Astra、Mythos 5.2，再次出现的 Helium、Astra、Mythos 也会受到保护。在 X 详情页，若可从主帖的永久链接和对话区域或回复标记确认关联，回复也重复了主帖明确介绍的名称，浏览器可在本机沿用模型语境。普通时间线、嵌入的引用和明确指向其他帖子的回复不共享这个线索。用户术语优先于内置型号规则。

[手机样例](USERSCRIPT.md#x推特)使用固定译文，检验的是提取、分行、链接和还原。它不用于评估 Google 的翻译准确率。

## 同一个词在不同语境中

[词义规则](../src/shared/senses.ts)用于 Google 和微软网页翻译的英译简中、繁中。个人术语优先。程序按每一次出现的位置判断，先看固定搭配、词性和当前分句，再参考同一段的其余部分。普通正文还可在本机参考同节相邻的可译段落，文本和文件可用同一选区内的上一段。不同话题分别缓存。匹配冲突或没有可靠证据时，保留服务的判断。

| 原词   | 线索举例                                   | 本地选择             |
| ------ | ------------------------------------------ | -------------------- |
| bank   | 存款、贷款 / 河流 / can bank on            | 银行 / 河岸 / 指望   |
| thread | 并发、调度器 / 针线 / to thread the needle | 线程 / 线 / 穿线     |
| model  | GPT、推理 / 时装秀 / 设备序列号            | 模型 / 模特 / 型号   |
| taste  | 审美或模型的评价 / 汤和食材 / taste good   | 品味 / 味道 / 尝起来 |
| helium | 已介绍的模型名称 / 气体、气球、元素        | Helium / 氦气        |

[离线测试](../tests/unit/senses.test.ts)覆盖 16 组配对词、动词搭配、多个语境同时出现、缓存隔离、个人术语、错误选区边界和授权。整句里，化学语境会取消型号保护，交由引擎翻译。规则可能出错，尤其是讽刺、双关、陌生品牌以及跨段省略。

在下方列出的 Tatoeba 文件上运行 `npm run test:senses -- /path/to/cmn-eng.zip --details`。32,028 行里，222 行出现了 227 个候选词。逐个模拟划词时，本地为其中 74 处选定了词义，其余保留引擎判断。按整句处理时，30 行的文字会由本地规则调整。该统计衡量规则触发范围。样本也用于调试，不构成独立准确率评估。命令全程离线。

**划词参考原句**适用于本地词表之外的情形。它需要单独开启，可附加同一句内前后各最多 120 个字符。发送范围与不同引擎的实现见[服务说明](PROVIDERS.md#可选上下文)。0.5.0 复核时，Google 网页接口对测试环境返回了验证页。新版的网络请求、提取和回退使用模拟响应检查，未作在线译文质量比较。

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

样本用于发现和修复问题，未做独立盲评。译文仍可能误判省略的主语、技术动词和多义词。公司或产品出现新名称时，识别效果也会受到词库版本影响。付费模型的请求格式和上下文隔离使用模拟响应验证，未比较付费模型的实际译文。

## 复跑和出处

`npm test` 离线检查标记、换序、回退、分段、术语优先级和作用范围。`npm run test:quality -- --live` 向 Google 发送[仓库内 16 条自拟样本](../tests/fixtures/quality.json)的两种处理结果，逐条输出开关对照。关闭增强翻译用于比较当前处理链，精确复现历史版本需要检出相应提交。联网结果可能变化。`npm run test:tampermonkey` 的真实安装步骤见[贡献说明](../CONTRIBUTING.md)。

追加 `--microsoft` 可改用微软网页翻译运行上述 16 条样本，两次执行相互独立。外部语料只用于抽查，仓库不分发其原文和译文。以下为样本索引。

- 技术文本取自以下 GitHub 仓库的英文 README。括号内为所用文件的 Git blob ID 前七位。Google 相关项目有 [adk-python](https://github.com/google/adk-python)（8a09022）、[gemini-cli](https://github.com/google-gemini/gemini-cli)（22cd5a1）、[python-genai](https://github.com/googleapis/python-genai)（4e84b60）、[js-genai](https://github.com/googleapis/js-genai)（196cddf）。其余为 [OpenAI Agents Python](https://github.com/openai/openai-agents-python)（40f490c）、[OpenAI Agents JS](https://github.com/openai/openai-agents-js)（c9b388a）、[Microsoft Agent Framework](https://github.com/microsoft/agent-framework)（937539b）、[Semantic Kernel](https://github.com/microsoft/semantic-kernel)（c21cc82）、[Claude Agent SDK](https://github.com/anthropics/claude-agent-sdk-python)（360a4b7）、[smolagents](https://github.com/huggingface/smolagents)（1c6efdf）、[LangChain](https://github.com/langchain-ai/langchain)（aeea8c3）、[MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)（52d9fda）。

- [Tatoeba 中英句对](https://www.manythings.org/anki/)的 `cmn-eng.zip`，共 32,028 行，授权见 [Tatoeba 使用条款](https://tatoeba.org/en/terms_of_use)。文件 SHA-256 为 `d606361aa7312dcdfb15ef4fc51cb1e7ed8bc2dc608a7b192626cd36e8403106`。在 `cmn.txt` 中从 1 开始的行号为 `28770 21243 29692 21594 22312 29389 31459 19347 20350 31867 23557 21298 20993 19774 26998 25038`。
- [Gitea v1.23.8](https://github.com/go-gitea/gitea/tree/v1.23.8/options/locale) 英文和简中语言文件配对。节名与键为 `activities install/run_user twofa_scratch install/env_config_keys show_timestamps cancel install/domain preview editor/buttons.list.unordered.tooltip install/mail_notify install/admin_email home/show_only_unarchived go_back install/mailer_user install/admin_name install/offline_mode`。
- [Kubernetes 文档](https://github.com/kubernetes/website/tree/main/content/zh-cn/docs/concepts)按英文注释与紧随的中文段落配对，取各自第一段，去掉 Markdown 格式。按匹配顺序从 0 开始，`workloads/pods/_index.md` 取 21、22，`services-networking/service.md` 取 83、120、115、71、76、64、121、111，`overview/working-with-objects/labels.md` 取 8、21、29、12、10，`overview/_index.md` 取 24。
- [VS Code 1.96](https://github.com/microsoft/vscode-docs/blob/main/release-notes/v1_96.md) 的 Git 文件对象 `54fb4ea171795264be6da7da6fbf58026501066a`，行号 `163 165 524 622 782 847 783 772 775 788 824 857 802 787 814 789 770 771 781 812`。[pnpm v10.12.1](https://github.com/pnpm/pnpm/blob/v10.12.1/pnpm/CHANGELOG.md) 的行号 139、359。移除 Markdown 链接地址、列表前缀和反引号后检查可见文字。
