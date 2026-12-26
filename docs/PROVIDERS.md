# 翻译服务配置

[油猴版](USERSCRIPT.md)在手机上拖动悬浮球后松手，点「翻译服务」一行的「设置」。电脑上用右键或 `Alt+S` 打开面板，再点翻译服务旁的滑杆按钮。自建服务需要脚本管理器允许访问对应域名。输入密钥时，请确认当前网页和配置的目标地址都可信。

扩展版打开「翻译工作台 → 翻译服务」。选择服务后按需填写专用的低权限密钥。油猴版点「查看或修改密钥」可在浏览器对话框中查看完整密钥；扩展设置页默认以密文显示密钥，点「显示密钥」后才按需读取并显示明文。点击「保存」仅保存当前配置而不切换默认服务；点击「测试」会先保存当前配置并用 `Hello, world!` 测试连接（同样不切换默认服务）；点击「设为默认」则保存配置并设为默认翻译服务。网络测试跳过译文缓存，可能消耗额度。若已保存但测试失败，新配置仍已保存。

**验证范围**　微软翻译、Google 网页接口和 MyMemory 已用非敏感的英译中句子实际调用。其他远端配置验证了请求构造或模拟响应，未用付费凭据逐一联网验收。服务、模型名称、地区、免费额度和使用条件都可能变化，请以服务商实际控制台为准。

## 免密钥、本地和自定义接口

| 配置                                                                        | 默认地址或运行位置                           | 说明                                                                                              |
| --------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Google Translate                                                            | `translate.googleapis.com`                   | 默认非官方网页翻译接口。可能出现地区限制、限流和响应变更                                          |
| 微软翻译 · 免密钥（Microsoft Translator）                                   | `edge.microsoft.com`                         | 手动选择，通过 Edge 网页翻译服务提交 JSON 文本数组。无需 Azure 密钥。接口可用性和限流规则可能变化 |
| [MyMemory](https://mymemory.translated.net/doc/spec.php)                    | `api.mymemory.translated.net`                | 有日限额。每次按最多 480 个 UTF-8 字节切分，短句建议明确选择源语言                                |
| [Chrome Translator](https://developer.chrome.com/docs/ai/translator-api)    | 浏览器提供的 `Translator` API                | 需受支持的浏览器、设备和语言对。先在工作台选择明确的源语言和目标语言，再点翻译以下载所需模型      |
| [LibreTranslate](https://docs.libretranslate.com/api/operations/translate/) | `http://localhost:5000/translate`            | 需自行启动服务或填写完整地址。密钥可选                                                            |
| [Ollama](https://docs.ollama.com/api/openai-compatibility)                  | `http://localhost:11434/v1/chat/completions` | 默认模型 `qwen3:8b`，请改为本机已安装的模型名                                                     |
| OpenAI Compatible                                                           | `http://localhost:1234/v1/chat/completions`  | 支持根地址、以 `/v1` 结尾的基础地址或完整翻译地址。拉取并选择模型，或手动输入实际模型名           |

自定义地址只接受 HTTPS 或本机回环 HTTP，不能带用户名、密码、查询参数或片段。OpenAI Compatible、Ollama 与 LibreTranslate 支持通过「新建自定义配置」创建多个独立命名的配置，各自保存独立的地址、模型与密钥。更改地址会移除该配置原有的密钥。仅向可信域名授予主机权限。若本机服务有来源限制，按服务文档允许本扩展来源即可，无需将本地服务暴露在公网。

## 拉取模型

1. 选择模型服务。使用 OpenAI Compatible 时，先填地址，再填密钥。根地址 `https://api.example.org` 默认使用 `/v1`。填 `https://api.example.org/proxy/v1` 会保留 `/proxy` 前缀。
2. 点「拉取模型」。油猴版从 0.7.0 开始为自定义服务声明 `@connect *`。如果 Tampermonkey 询问，请核对域名并选「总是允许此域名」。无需编辑脚本。其他管理器可能一次授予所有域名权限。浏览器扩展按需请求相应网站权限。
3. 在下拉框中选择模型。超过 12 个模型时可先搜索。服务不支持列表、列表不全或模型使用专用接入点时，可改用手动输入。部分模型只支持图片、嵌入等用途，请选支持文本对话的模型。
4. 点「保存」或「测试」验证连接；确认无误后点「设为默认」切换为默认服务。若测试失败，可修改配置后重试，不影响当前正在使用的默认服务。

拉取列表只向所选服务发起一次 GET 请求，按需发送密钥，不发送待译文字，不保存草稿，也不切换服务。OpenAI 兼容接口将 `/chat/completions` 换成 `/models`，例如 `/proxy/v1/models`。Gemini、Claude 和 GitHub Models 使用各自的列表接口。列表仅显示首次响应中最多 2,000 个有效模型，不跟随分页链接。无法推断列表路径时仍可填写完整的自定义翻译地址和模型名。

## 网页翻译的请求计数

打开「翻译服务」配置，选中 Google 或微软翻译。两项默认的「每分钟请求上限」都留空。如需限制，在对应服务下填入正整数并点「保存」（或「设为默认」）。设为 100 时，最近 60 秒内已经发出 100 次请求就会排队，有空位后自动继续。清空再保存即可取消分钟上限。没有额外的日限额或累计上限。

| 网页服务                 | 短时窗口             | 连续 60 秒上限 |
| ------------------------ | -------------------- | -------------- |
| Google Translate（默认） | 每 1.05 秒最多 20 次 | 留空或自定     |
| 微软翻译 · 免密钥        | 每 1.25 秒最多 20 次 | 留空或自定     |

短时窗口参考[沉浸式翻译官方油猴脚本](https://download.immersivetranslate.com/immersive-translate.user.js) 1.36.5 的内置配置与[高级设置文档](https://immersivetranslate.com/zh-Hans/docs/advanced/)。该脚本中 Google 和微软翻译（`bing`）的 `limit` 均为 20，间隔分别为 1050、1250 毫秒，另有独立的并发参数 50。所查版本没有单列每分钟 100 次。下载地址会更新，运行时的远程配置、用户选项和版本也可能改变实际行为。这里只参考请求窗口，Open Translate 为每个网页翻译服务分别保留最多 3 路并发。

- 扩展后台和每个油猴页面分别调度请求。实时字幕与听译优先使用下一个可用名额，普通请求保持排队顺序。正文、字幕、预翻译、文件和服务测试共享所选网页接口的计数。按实际发送次数计数，长文分段、占位符修复和网络重试分别计算。合并的相同请求只算一次。缓存命中、本地处理和发送前取消不占次数。
- 扩展版在同一浏览器会话内跨标签页计数。油猴版通过同一份脚本的[标签页数据](https://www.tampermonkey.net/documentation.php?locale=en&q=GM_tabs)和脚本存储协调。从 0.3.2 起，已支持标签页接口的管理器响应超时会触发重新核对，请求继续排队。缺少标签页接口时，计数可能受存储同步延迟影响。存储不可用时仍在页内计数。两个版本独立计数。清除翻译缓存不会重新计数。
- 上述数字只描述客户端的发送节奏。两个网页接口都可能出现地区限制、请求被拒、跳转或限流。遇到 HTTP 429 时会暂停发往该服务的请求，参考可解析的 `Retry-After`，本地冷却时间为 5 秒至 15 分钟。冷却到期后可手动重试，服务端仍可能限流。不会把原文自动转给另一家。网络错误或 302 跳转本身不能证明额度用尽。
- [Google Cloud 的配额](https://docs.cloud.google.com/translate/quotas)和[微软 Azure Translator 的配额](https://learn.microsoft.com/azure/ai-services/translator/service-limits)只适用于各自的云服务。这里的分钟上限不影响已配置的云 API。

## 专用翻译接口

| 配置                                                                                                                | 默认主机                                | 设置要点                                                                           |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------- |
| [DeepL API Free](https://developers.deepl.com/api-reference/translate)                                              | `api-free.deepl.com`                    | 使用 API Free 的认证密钥                                                           |
| DeepL API Pro                                                                                                       | `api.deepl.com`                         | 使用 API Pro 的认证密钥，普通网页账户与 API 订阅不同                               |
| [Microsoft Azure](https://learn.microsoft.com/azure/ai-services/translator/text-translation/reference/v3/translate) | `api.cognitive.microsofttranslator.com` | 区域参数与资源所在地一致，全局资源可留空                                           |
| [Google Cloud Translation](https://cloud.google.com/translate/docs/reference/rest/v2/translate)                     | `translation.googleapis.com`            | Cloud Translation Basic v2，使用已启用相应 API 的项目密钥                          |
| [Qwen-MT · 千问翻译](https://help.aliyun.com/zh/model-studio/qwen-mt-api)                                           | `dashscope.aliyuncs.com`                | 默认 `qwen-mt-flash`，单条用户消息和 `translation_options`，使用北京地域的百炼密钥 |

## 大语言模型

这些配置可填写自定义模型名。部分服务需要在控制台先开通模型或推理接入点，部分模型不支持通用系统提示词。模型配置支持自然、学术、简洁、直译四种语气。附加要求按服务保存在本机，每次请求都会发送给对应模型。

| 配置                                                                                          | API 主机                            | 预设模型                                              |
| --------------------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------- |
| [OpenAI](https://developers.openai.com/api/docs/models/gpt-4.1-mini)                          | `api.openai.com`                    | `gpt-4.1-mini`                                        |
| [DeepSeek](https://api-docs.deepseek.com/api/create-chat-completion/)                         | `api.deepseek.com`                  | `deepseek-flash`                                      |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/models)                                 | `generativelanguage.googleapis.com` | `gemini-2.5-flash`                                    |
| [Anthropic Claude](https://platform.claude.com/docs/en/api/messages)                          | `api.anthropic.com`                 | `claude-haiku-4-5`                                    |
| [Qwen · 百炼](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope) | `dashscope.aliyuncs.com`            | `qwen-plus`                                           |
| [GLM · 智谱](https://docs.bigmodel.cn/cn/guide/models/free/glm-4.5-flash)                     | `open.bigmodel.cn`                  | `glm-4.5-flash`                                       |
| [Kimi · 月之暗面](https://platform.kimi.com/docs/api/chat)                                    | `api.moonshot.cn`                   | `kimi-k3.1-pro`                                       |
| [Hunyuan · 腾讯混元](https://cloud.tencent.com/document/product/1729/111007)                  | `api.hunyuan.cloud.tencent.com`     | `hunyuan-turbos-latest`                               |
| [ERNIE · 百度千帆](https://cloud.baidu.com/doc/qianfan-api/s/vmwbl43ut)                       | `qianfan.baidubce.com`              | `ernie-4.5-turbo-32k`                                 |
| [Doubao · 火山方舟](https://docs.volcengine.com/docs/ark/chat-api?lang=zh)                    | `ark.cn-beijing.volces.com`         | `doubao-seed-2-2-turbo-261215`，支持改为推理接入点 ID |
| [MiniMax](https://platform.minimax.io/docs/api-reference/text-chat-openai)                    | `api.minimax.io`                    | `MiniMax-M3.1-Flash`                                  |
| [Together AI](https://docs.together.ai/reference/chat-completions)                            | `api.together.ai`                   | `Qwen/Qwen3.5-9B`                                     |
| [Fireworks AI](https://docs.fireworks.ai/api-reference/post-chatcompletions)                  | `api.fireworks.ai`                  | `accounts/fireworks/models/kimi-k2-instruct-0905`     |
| [GitHub Models](https://docs.github.com/en/rest/models/inference)                             | `models.github.ai`                  | `openai/gpt-4.1`。只需 Models 读取权限，无需仓库权限  |
| [NVIDIA NIM](https://docs.api.nvidia.com/nim/reference/llm-apis)                              | `integrate.api.nvidia.com`          | `meta/llama-3.3-70b-instruct`                         |
| [SiliconFlow](https://docs.siliconflow.cn/)                                                   | `api.siliconflow.cn`                | `Qwen/Qwen3-8B`                                       |
| [Mistral AI](https://docs.mistral.ai/)                                                        | `api.mistral.ai`                    | `mistral-small-latest`                                |
| [Groq](https://console.groq.com/docs/openai)                                                  | `api.groq.com`                      | `llama-3.3-70b-versatile`                             |
| [OpenRouter](https://openrouter.ai/docs/api/reference/overview)                               | `openrouter.ai`                     | `openai/gpt-4.1-mini`                                 |

## 可选上下文

支持提示词的模型和 [DeepL](https://developers.deepl.com/docs/learning-how-tos/examples-and-guides/how-to-use-context-parameter) 都有两个独立的前文选项，默认关闭。

- **参考上一段**只在文本与文件工作台使用同一批选择的相邻段落，文件中限制在同一章节或页面。
- **网页上下文**只在网页正文段落中参考同一节里紧邻且已提交翻译的上一段或标题。不会跨过其他元素去找更早的段落。划词、输入、字幕与两种网页翻译接口的常规段落请求都不附带前文。

前文会去掉识别出的网址、邮箱、账号、话题、术语和格式标记，最多保留末尾 480 个字符。模型收到分开的 `previous` 和 `text` 字段，DeepL 使用 `context` 参数。前文会额外发送给选定服务，按令牌计费的模型可能增加费用。

另有**划词参考原句**，支持 Google 和微软网页翻译、DeepL 及支持提示词的模型。开启并保存后，翻译不超过 80 字符的短选区时，最多额外发送同一句内前后各 120 个字符。两种网页接口都在句中标记选区，只显示能可靠提取的译文，边界损坏时只重译选区。DeepL 使用 `context`，模型分别收到 `before`、`text`、`after` 字段。此设置默认关闭，不随偏好导入。

Google 和微软网页翻译的英译中另有[本地多义词判断](QUALITY.md#同一个词在不同语境中)，不需要打开额外的上下文选项。

## 故障处理

- **服务地址无权限**　重新打开相应配置并启用，在浏览器中允许访问该域名。浏览器策略、网络和本地模型的跨域设置也可能影响连接。
- **401 或 403**　核对密钥、API 产品、地区和模型权限。不要将密钥贴入工单、截图或仓库。
- **429 或 456**　检查调用限额、账户余额和速率限制。扩展遇到 429 会暂停该服务的新请求。不会静默切换到另一个翻译服务。
- **格式标记丢失**　优先使用能保留 `⟦数字⟧` 标记的服务。扩展会尝试分段还原，必要时保留原文。该补救可能增加请求次数。
- **长文费用**　翻译任务最多并发三项后台请求，按服务和字节数切块。先翻译一页再决定是否翻译全文。停止不能撤回已到达服务商的请求。
