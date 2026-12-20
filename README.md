<p align="center"><img src="public/icons/mark.svg" alt="" width="72"></p>

# Open Translate · 开译

在浏览器中逐段对照阅读外文网页，翻译视频字幕、图片和文件。可以直接使用免密钥服务，也可以接入自己的 API、Ollama 或浏览器本地翻译模型。

**0.6.5 开发预览版** · Tampermonkey · Manifest V3 · TypeScript · Preact · [MIT](LICENSE) · [站点规则 MPL-2.0](third_party/immersive-translate/README.md)

**[安装油猴版](https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.user.js)** · [查看脚本](userscript/open-translate.user.js) · [使用指南](docs/USERSCRIPT.md) · [从源码构建](#从源码构建)

**0.6.5**　Google 和微软网页翻译的[增强英译中](docs/QUALITY.md#比较转折和反问)会结合上下句处理成对比较、跨行转折和反问中的称呼。保留原帖的空行和账号链接。

**0.6.3**　油猴版支持[每 12 小时自动检查更新](docs/USERSCRIPT.md#脚本更新)。保留原脚本条目即可沿用设置和收藏。私有仓库的更新需要访问权限，也可以下载完整脚本覆盖原条目。

**0.6.2**　支持新版 X 主页简介。译文末尾用小字标出「译自英语」等来源语种。手机地址栏展开或收起时，悬浮球和面板尽量保持原位。

长按或右键悬浮球，可改用[「微软翻译 · 免密钥」](docs/USERSCRIPT.md#如何切换到微软翻译)。打开播放器 CC，**单击悬浮球**即可一起翻译正文和可读取的视频字幕。播放带时间轴的视频时，可提前翻译未来 10 秒内最多 3 条字幕。再点一次还原。只有英语声音时可尝试[本机听译](docs/USERSCRIPT.md#只有声音时)，首次使用需要确认下载约 41 MB 的模型。

Google 和微软网页翻译英译中时，默认在本机结合[上下文](docs/QUALITY.md#同一个词在不同语境中)和[公开名称索引](third_party/brands/README.md)识别产品、技术词和多义词。无需手动维护术语库。[X 个人主页](docs/USERSCRIPT.md#x推特)上的常见标签可原位翻译，账号和人名保留原样。另有 54 组[站点规则](third_party/immersive-translate/README.md)。

**[X／推特阅读](docs/USERSCRIPT.md#x推特)**　 作者名、账号栏、时间和互动数据保持原样。回复、引用帖各自翻译。「仅译文」优先在原位替换文字，沿用原帖的字号、行高、换行和链接。手机上照常轻触右侧悬浮球即可。

两种网页接口默认只设短时请求窗口，**每分钟上限可分别设置，留空不额外限制**。服务端仍可能限流。详见[请求计数说明](docs/PROVIDERS.md#网页翻译的请求计数)。

默认开启**增强翻译**，保留账号、话题和常见产品型号。右键点击悬浮球可切换。从 0.6.2 或更早版本升级时，请在油猴的原 Open Translate 条目中完整替换脚本，保存并刷新网页。详见[英译中实例和测试结果](docs/QUALITY.md)。

[安装和使用](#安装和使用) · [能力对照与差距](docs/FEATURES.md) · [服务配置](docs/PROVIDERS.md) · [隐私说明](PRIVACY.md) · [开发与测试](CONTRIBUTING.md)

![浏览器中的中英双语阅读，逐段插入译文并保留原有插图与导航](docs/screenshots/reading.png)

## 安装和使用

### 油猴 Tampermonkey

把 [open-translate.user.js](userscript/open-translate.user.js) 导入油猴，或在「添加新脚本」里用完整文件替换模板，保存后刷新网页。**单击右侧悬浮球翻译，再点还原**。右键、长按或按 `Alt+S` 打开面板，拖动可以换边并记住位置。第一次点击翻译球即会将正文与可读取的视频字幕交给默认的 Google 非官方网页接口。要先选服务，请右键开面板。

油猴版独立运行，支持网页、划词、输入、字幕、文本和部分文件格式。PDF、图片 OCR 和截图需要下面的浏览器扩展。两种版本的设置独立，建议只启用其中一种。详见[油猴版使用说明](docs/USERSCRIPT.md)。

<details>
<summary>查看油猴版双语阅读和面板截图</summary>

![网页段落下方显示中文，右侧展开服务和显示模式面板](docs/screenshots/userscript.png)

</details>

### Chrome、Edge 等 Chromium 浏览器

1. 取用 `open-translate-0.6.5-chromium.zip` 并解压到长期保留的目录。如果只有源码，先按下方说明构建。
2. 打开 `chrome://extensions` 或 `edge://extensions`，打开「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的目录。从源码构建时选择 `dist/chromium`。
4. 固定扩展，刷新一个普通网页。点击「翻译此页」或按 `Alt+A`，再次触发即可还原。可用 [示例短文](tests/fixtures/article.html) 检查阅读效果。

### Firefox

解压 `open-translate-0.6.5-firefox.zip`。访问 `about:debugging#/runtime/this-firefox`，点击「临时载入附加组件」，选择解压目录或 `dist/firefox` 下的 `manifest.json`。当前包未签名，重启 Firefox 后需重新载入。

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
npm run build
npm run package
```

`dist/chromium` 与 `dist/firefox` 可以直接测试。单独构建油猴脚本时运行 `npm run build:userscript`，输出为 `userscript/open-translate.user.js`。`npm run package` 把两个扩展安装包、独立油猴脚本及其备用 ZIP 和 `SHA256SUMS` 写入 `artifacts/`。开发扩展时可执行 `npm run dev` 监听代码变更，重新加载扩展后再刷新网页。

## 许可证与贡献

开译自有代码按 [MIT 许可证](LICENSE) 提供，允许使用、修改和再分发。分发时请保留版权与许可声明。欢迎提交 [Issue](https://github.com/652036/open-translate/issues) 或按[贡献指南](CONTRIBUTING.md)提交改动。报告问题时请隐去密钥和私人内容。

第三方文件保留各自的授权。[语音识别](third_party/vosk/README.md)使用 Apache-2.0 授权的 Vosk。[名称索引](third_party/brands/README.md)使用 CC0 与 MIT 数据。仓库保留沉浸式翻译 0.0.41 的[开源快照及授权说明](third_party/immersive-translate/README.md)。开译不运行旧版脚本，也不包含现行商业客户端或服务端。安装包使用修改后的 [MPL-2.0 站点规则](third_party/immersive-translate/sites.json)，再分发时请一并提供相应的修改源码和许可证。
