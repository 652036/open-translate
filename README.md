<p align="center"><img src="public/icons/mark.svg" alt="" width="72"></p>

# Open Translate · 开译

简体中文 · [English](README.en.md)

开源双语翻译工具，支持网页、视频字幕、图片和文件。单击右侧悬浮球开始翻译，再点一次还原。支持中文和英文界面。

**[安装油猴版](https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.user.js)** · [使用指南](docs/USERSCRIPT.md) · [下载源码](https://github.com/652036/open-translate/archive/refs/heads/main.zip) · [构建浏览器扩展](#从源码构建)

[0.7.4 开发预览版](CHANGELOG.md) · Tampermonkey · Chromium · Firefox · [MIT](LICENSE) · [第三方许可](#许可证与贡献)

![浏览器中的中英双语阅读，逐段插入译文并保留原有插图与导航](docs/screenshots/reading.png)

## 可以做什么

- **[网页和 X／推特](docs/USERSCRIPT.md#x推特)**　逐段双语对照，或只显示译文。翻译帖子、回复和个人简介，保留作者栏、账号链接、时间和互动计数。另有 [54 组站点规则](third_party/immersive-translate/README.md)。
- **[英译中](docs/QUALITY.md)**　Google 和微软网页翻译默认开启增强翻译，在本机结合上下文和[公开名称索引](third_party/brands/README.md)判断多义词、产品名、技术词和跨句转折。
- **[视频和音频](docs/USERSCRIPT.md#只有声音时)**　打开播放器 CC，单击浮球即可同时翻译正文和可读取的字幕。可预翻译未来 10 秒内最多 3 条定时字幕。只有英语声音时，可尝试本机听译，首次使用需确认下载约 41 MB 的模型。
- **[翻译服务](docs/PROVIDERS.md)**　长按或右键悬浮球可切换到[微软翻译](docs/USERSCRIPT.md#如何切换到微软翻译)，也可配置自己的 API、Ollama 或浏览器本地模型。Google 和微软网页接口的[每分钟请求上限](docs/PROVIDERS.md#网页翻译的请求计数)可分别设置，留空只保留短时限制。

[功能范围](docs/FEATURES.md) · [隐私说明](PRIVACY.md) · [反馈问题](https://github.com/652036/open-translate/issues/new/choose) · [参与开发](CONTRIBUTING.md) · [安全报告](SECURITY.md)

## 安装和使用

### 油猴 Tampermonkey

1. 安装并启用 [Tampermonkey](https://www.tampermonkey.net/)，打开 [open-translate.user.js](https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.user.js) 并确认安装。浏览器若直接下载了文件，可将它导入油猴。无需登录 GitHub。
2. 刷新网页，单击右侧悬浮球即可翻译。默认会把待译文字交给 Google 非官方网页接口。需要先换服务时，手机上拖动悬浮球后松手，或用长按、右键、`Alt+S` 打开面板。处理较慢的段落旁会显示一个小圆圈。
3. 脚本[每 12 小时匿名检查更新](docs/USERSCRIPT.md#脚本更新)。从 0.6.3 及以后版本升级可点「更多 → 检查脚本更新」。更早版本请用完整脚本覆盖原条目，以保留设置和收藏。

**自定义 API**　点「翻译服务」一行的设置按钮，选 OpenAI Compatible，填入服务商的基础地址（如 `https://api.example.org/v1`）和密钥。点「拉取模型」，选好后点「保存并测试」即设为默认服务。0.7.0 的普通版新增 `@connect *`，升级可能需要确认。Tampermonkey 首次询问时请核对并只允许该域名。部分管理器可能直接允许所有域名。详见[服务配置](docs/PROVIDERS.md)。

油猴版独立运行，支持网页、划词、输入、字幕、文本和部分文件格式。PDF、图片 OCR 和截图需要下面的浏览器扩展。两种版本的设置独立，建议只启用其中一种。详见[油猴版使用说明](docs/USERSCRIPT.md)。

<details>
<summary>查看油猴版双语阅读和面板截图</summary>

![网页段落下方显示中文，右侧展开服务和显示模式面板](docs/screenshots/userscript.png)

</details>

### Chrome、Edge 等 Chromium 浏览器

1. [从源码构建](#从源码构建)得到 `dist/chromium` 目录。已有 `open-translate-0.7.4-chromium.zip` 时可直接解压并保留目录。
2. 打开 `chrome://extensions` 或 `edge://extensions`，打开「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的目录。从源码构建时选择 `dist/chromium`。
4. 固定扩展，刷新一个普通网页。点击「翻译此页」或按 `Alt+A`，再次触发即可还原。可用 [示例短文](tests/fixtures/article.html) 检查阅读效果。

### Firefox

[从源码构建](#从源码构建)，或解压已有的 `open-translate-0.7.4-firefox.zip`。访问 `about:debugging#/runtime/this-firefox`，点击「临时载入附加组件」，选择解压目录或 `dist/firefox` 下的 `manifest.json`。当前包未签名，重启 Firefox 后需重新载入。

扩展尚未上架商店，[已验证的功能与限制](docs/FEATURES.md)可供安装前参考。声明的最低版本为 Chromium 128 和 Firefox 142。扩展商店、浏览器内部页面和受保护的 PDF 查看器会限制注入。本地网页需要另行开启文件网址访问权限，工作台选择本地文件无需此权限。

> **数据流向**  
> 默认服务使用 Google 非官方网页翻译接口，可能受地区、限流和接口调整影响。首次翻译前请确认接收文字的服务。远程服务能看到提交的文字，API 密钥以未加密方式保存在本机。机密材料建议使用已验证的本地服务。详见 [隐私说明](PRIVACY.md)。

## 常用操作

<img align="right" src="docs/screenshots/popup.png" alt="扩展弹窗" width="300">

| 入口                | 用法                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------ |
| `Alt+A`             | 翻译当前网页或还原，默认优先识别正文                                                 |
| `Alt+W`             | 翻译整页。X 上仍会跳过作者栏、导航和计数                                             |
| `Alt+S`             | 在油猴版打开或收起翻译面板                                                           |
| `Alt+Q`             | 翻译选中文字，也可点划词按钮                                                         |
| `Alt+I`             | 预览当前输入框的译文，确认后替换                                                     |
| `Alt` + 悬停        | 「阅读与交互」中开启后可翻译单段或临时查看原文，可改为 `Shift` 或 `Ctrl`             |
| 连按三次空格        | 输入翻译预览，需先开启，默认译为英语                                                 |
| 「声音翻译 · 英语」 | 只有英语声音时，选中正在播放的媒体并确认「开始听译」。仅支持可读取音轨的浏览器和网页 |
| 「当前页双语字幕」  | 单独切换字幕翻译。先在播放器开启 CC                                                  |
| 扩展版「截图」      | 框选可见区域，进入本地 OCR 工作台                                                    |

在浏览器的扩展快捷键页面可以改键，为字幕和截图操作分配快捷键。按 `Esc` 关闭划词卡片或取消框选。

「站点规则」可按域名控制自动、手动或禁用翻译，并指定目标语言、样式、正文、忽略区域和字幕选择器。精确域名优先，`*.example.org` 只匹配子域名。

<br clear="both">

## 浏览器扩展的翻译工作台

![文本翻译工作台](docs/screenshots/workspace.png)

- **翻译服务**提供 31 项配置，包括专用翻译接口、通用大模型、自定义兼容接口和本地服务。60 个语言选项的实际支持范围取决于模型。需密钥的服务由用户自行开通并承担费用。
- **术语库**支持指定译法、区分目标语言、导入 JSON 或 TSV。同一位置优先匹配长词。收藏可搜索、卡片复习、导出 CSV。
- **阅读与交互**可选择双语或仅译文、调整字号和强调色，切换侧边线、浅底色、无样式、下划线或模糊自测。支持中文和英文界面，主题可跟随系统。
- **文件翻译**在本机解析文件，先预览再翻译。可以翻译本页、停止、在当前会话继续、逐段校对和导出。关闭工作台前请保存结果。

| 文件                       | 可用输出                                                                   |
| -------------------------- | -------------------------------------------------------------------------- |
| PDF 文字层与扫描件         | 可检索 PDF、纯图像 PDF，支持双语对照和仅译文。另可重排打印或导出 HTML、TXT |
| DOCX、PPTX、XLSX、EPUB     | 原格式双语或仅译文副本，复杂排版需复核                                     |
| SRT、VTT、ASS、SSA、LRC    | 保留时间轴，支持逐句校对                                                   |
| TXT、Markdown              | 原格式、HTML、重排打印版                                                   |
| PNG、JPEG、WebP、BMP、截图 | 本机 OCR，译文覆盖预览与 PNG、文本导出                                     |

![字幕时间轴、校对和双语导出](docs/screenshots/captions.png)

图片或扫描件可在「识别设置」切换 OCR 语言，重新识别会清空当前译文。单文件最多 40 MiB，PDF 最多 500 页，每份文件最多 16,000 段、200 万字符。OCR 内置英语、简体中文、日语、韩语、法语、德语、西班牙语和俄语。

**PDF 导出**默认使用「可检索 PDF」。原页与译页都在本机渲染，添加文字层后可以搜索与复制已定位的段落。扫描件的文字层取自 OCR。需要纯图像时选择「图像 PDF」，需要可重排文字时选择「打印 / PDF」或 HTML。两种版面 PDF 均保留未译区域，文字的位置和识别结果需要复核。

## 从源码构建

建议 Node.js 24 和 npm 11。解压[源码 ZIP](https://github.com/652036/open-translate/archive/refs/heads/main.zip) 后进入项目根目录，也可用 Git 获取源码。

```sh
git clone https://github.com/652036/open-translate.git
cd open-translate
```

在项目根目录运行下面的命令。所有 PDF、OCR、语言包和界面脚本都从锁定版本的依赖打入扩展。

```sh
npm ci
npm run package
```

`dist/chromium` 与 `dist/firefox` 可以直接测试。单独构建油猴脚本时运行 `npm run build:userscript`，输出为 `userscript/open-translate.user.js`。`npm run package` 把两个扩展安装包、独立油猴脚本及其备用 ZIP 和 `SHA256SUMS` 写入 `artifacts/`。开发扩展时可执行 `npm run dev` 监听代码变更，重新加载扩展后再刷新网页。

## 许可证与贡献

开译自有代码按 [MIT 许可证](LICENSE) 提供，允许使用、修改和再分发。分发时请保留版权与许可声明。欢迎[报告问题、反馈译文或提议功能](https://github.com/652036/open-translate/issues/new/choose)。提交改动前请阅读[贡献指南](CONTRIBUTING.md)和[社区行为准则](CODE_OF_CONDUCT.md)。涉及安全或隐私的问题请按[安全报告指南](SECURITY.md)处理。

第三方文件保留各自的授权。Lucide 图标使用 ISC 和 MIT 许可。[语音识别](third_party/vosk/README.md)使用 Apache-2.0 授权的 Vosk。[名称索引](third_party/brands/README.md)使用 CC0 与 MIT 数据。[部分站点规则](third_party/immersive-translate/README.md)来自沉浸式翻译历史开源版 0.0.41。安装包使用修改后的 [MPL-2.0 站点规则](third_party/immersive-translate/sites.json)，再分发时请一并提供相应的修改源码和许可证。
