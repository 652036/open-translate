# 开发与验证

建议使用 Node.js 24、npm 11 和 Git。项目不需要 .env 文件、后端或真实密钥。

## 反馈与讨论

欢迎用中文或英文[提交 Issue](https://github.com/652036/open-translate/issues/new/choose)。请先搜索相似问题，遵守[社区行为准则](CODE_OF_CONDUCT.md)。安全漏洞或意外泄露请按[安全报告指南](SECURITY.md)处理。

- **译文问题**　提供能复现问题的短句、实际译文和建议译文。注明语言方向、翻译服务、是否开启增强翻译。专名或多义词可补一句上下文，再给一个含义不同的例子。
- **安装、排版或功能异常**　写明开译和浏览器版本、平台、复现步骤和预期结果。油猴版请补充管理器版本。动态页面可说明何时滚动、切换标签或跳转视频。
- **功能建议**　说清使用场景和想完成的操作。涉及额外联网或权限时，说明预期的数据流向。

Issue、PR 和提交历史对外公开。用虚构内容制作最小示例。给截图打码，删除账号、请求头、密钥、带参数的链接和私人文件。请勿粘贴整页内容或导出完整设置。

## 提交改动

1. 在 GitHub 上 Fork 本项目，克隆自己的副本，从最新的 `main` 建立分支。每个 PR 集中处理一个问题。
2. 跟随现有的 TypeScript 和 Preact 写法，使用 UTF-8、LF 和两空格缩进。用 `npm run format:check` 检查格式。修复问题时补一条回归测试，改动翻译规则时也测试不该触发的情况。
3. 按下表选择验证命令。修改脚本或共用逻辑后运行 `npm run build:userscript`，提交源码和有变化的 `.user.js`、`.meta.js`。不要手改生成文件。普通贡献无需自行提升版本。
4. 向 `652036/open-translate` 的 `main` 提交 PR，说明改动目的、实测结果和未验证的环境。引入第三方代码或数据时，注明来源、版本、修改内容和许可证，保留相应声明。

| 改动               | 建议验证                                                                |
| ------------------ | ----------------------------------------------------------------------- |
| 文档               | 在 GitHub 预览排版，检查文件路径、标题链接和隐私提示                    |
| 共用逻辑或翻译服务 | `npm run check`、`npm test`，并验证受影响的安装方式                     |
| 油猴或网页布局     | `npm run check:userscript`、`npm run test:userscript`，共用代码再测扩展 |
| 浏览器扩展         | `npm run build`、`npm run test:e2e`，涉及浏览器差异时补测 Firefox       |
| 词库或站点规则     | `npm run check:brands` 或 `npm run check:sites`，核对归属与可复现性     |

## 本机构建

```sh
npm ci
npm run build
npx playwright install chromium firefox
npm run verify
```

在 Linux CI 镜像里如缺少浏览器运行库，可使用 `npx playwright install --with-deps chromium firefox`。Chromium 自动化使用单独的 Chrome for Testing 配置。Firefox 通过 WebDriver BiDi 临时加载扩展，测试完退出并移除临时配置。扩展验收可通过 `CHROMIUM_PATH`、`FIREFOX_PATH` 指定对应的测试浏览器。油猴版的 Firefox 离线测试使用 Playwright 配套的 Firefox。

| 命令                                                                 | 验证内容                                                                                                                                |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                                                      | TypeScript 严格检查，包含未使用变量和参数                                                                                               |
| `npm run format:check`                                               | 检查 Prettier 排版，`npm run format` 可修正                                                                                             |
| `npm test`                                                           | 分段、占位标记、术语、语言、文档、请求协议、并发、滚动限流、缓存、取消、匿名更新和文档处理                                              |
| `npm run verify`                                                     | 类型检查、单元测试、三个构建产物、扩展与油猴脚本的浏览器测试                                                                            |
| `npm run build:userscript`                                           | 单独生成可安装的 `userscript/open-translate.user.js`                                                                                    |
| `npm run check:brands`                                               | 离线校验[名称数据、来源、许可证和校验值](third_party/brands/README.md)。维护版本时用 `npm run update:brands` 更新                       |
| `npm run test:speech -- /path/to/vosk-model-small-en-us-0.15.tar.gz` | 构建后，用本地[英语识别包](third_party/vosk/README.md)和支持 flite 的 ffmpeg 测试油猴运行环境与 Chromium 扩展。翻译接口使用本地模拟响应 |
| `npm run test:captions`                                              | 可选。在 Chromium 和 Firefox 播放 FFmpeg 本地生成的 WebM，用固定 500 毫秒的模拟服务比较定时字幕和逐句出现的网页字幕                     |
| `npm run check:sites`                                                | 离线验证[原始规则、MPL 许可及 54 组站点配置](third_party/immersive-translate/README.md)，修改提取逻辑后用 `npm run import:sites` 重建   |
| `npm run test:senses -- /path/to/cmn-eng.zip`                        | 离线复核多义词规则的覆盖范围，加 `--details` 输出样本行号、位置与选义结果                                                               |
| `npm run check:userscript`                                           | 重新构建到内存并逐字节比对仓库中的安装脚本                                                                                              |
| `npm run test:userscript`                                            | 离线验证脚本安装文件、悬浮球、快捷键、触摸、服务、文件、隐私和可访问性                                                                  |
| `npm run test:tampermonkey`                                          | 可选。通过真实管理器安装脚本，用固定测试短句联网翻译并还原                                                                              |
| `npm run verify:all`                                                 | 运行格式检查、常规验证、Firefox、可访问性、独立 Office 读回并打包                                                                       |
| `npm run export:source`                                              | 在主分支干净并已打包时生成源码 ZIP 和五个交付文件的校验值                                                                               |
| `npm run test:firefox`                                               | 扩展临时安装和工作台冒烟检查、模拟管理器下的 Firefox 油猴脚本检查                                                                       |
| `npm run test:a11y`                                                  | 两种语言、两种主题下，八个工作台栏目及弹窗的 axe-core 检查                                                                              |
| `npm run test:office`                                                | 生成真实 Office 文件，经过扩展导出后，用独立库重新检查样式、文字、数值和公式                                                            |
| `npm run screenshots`                                                | 用保存在 `tests/fixtures` 的示例句子和译文，在隔离浏览器中重现说明文档截图                                                              |
| `npm run package`                                                    | 构建正式包，回读 ZIP 内容、清单和依赖，输出 SHA-256 文件                                                                                |
| `npm run test:live`                                                  | 可选联网检查，仅将固定英文测试句发送到 Google、微软网页翻译和 MyMemory                                                                  |
| `npm run test:technical -- /path/to/english/*.md`                    | 离线统计本地技术文档中的专名保护范围                                                                                                    |
| `npm run test:quality -- --live`                                     | 可选。用 16 条自拟样本比较增强翻译开关，默认 Google，加 `--microsoft` 只调用微软翻译，见[评测说明](docs/QUALITY.md)                     |

### 可选的 Firefox 扩展页面检查

默认验证保留普通权限的 Firefox 安装和键盘操作测试。若要通过 WebDriver BiDi 读取扩展内部页面，Firefox 要求为本次浏览器进程启用系统访问。仅在隔离的开发环境中审阅测试代码并构建本地扩展后运行以下命令。请勿将这个变量加入全局环境。

```sh
MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 npm run test:firefox:extended
```

这组测试使用一次性配置、合成密钥和模拟翻译响应。它覆盖页面还原、设置、文档、权限拒绝和备份中的密钥隔离。默认的 `npm run verify` 和 `npm run verify:all` 不会开启该权限。DOM 单元测试使用仅开发环境安装的 [happy-dom 21.0.4](https://www.npmjs.com/package/happy-dom/v/21.0.4)（MIT），扩展与油猴安装包不含该依赖。

`test:office` 需要能执行 `python3` 且已安装 `python-docx`、`python-pptx`、`openpyxl`。建议使用单独的 Python 虚拟环境。其他测试无需 Python。独立运行浏览器测试前先执行 `npm run build`。`EXTENSION_PATH` 可改为已解压的对应安装包目录。

`test:e2e` 实际运行扩展并拦截远端翻译请求。它验证界面、后台、网页、文件和下载之间的协作。截图测试用合成图像替代操作系统截图 API 的返回值，框选、裁剪、传递和 OCR 仍运行实际代码。Firefox 测试不覆盖所有 Chromium 场景。自动可访问性检查不能代替键盘和读屏实测。

X 站点测试用[本地示例页](tests/fixtures/twitter.html)、[新版主页](tests/fixtures/twitter-modern-profile.html)和固定响应，直接拦截导航及翻译请求，不使用登录态。构建后运行 `node --test --test-concurrency=1 --test-name-pattern="^X " tests/userscript.test.mjs tests/e2e/web.test.mjs` 可单独检查手机排版、请求内容、延迟响应、长帖和还原。

浏览器测试生成一组双栏 PDF 样张。打开 `test-results/FieldNotes.pdf` 查看原稿，`test-results/FieldNotes.bilingual.pdf` 是扩展导出的可检索对照稿。测试使用本地固定译文，便于复核文字顺序和图像位置。版面渲染依赖运行设备的语言字体。

## 油猴脚本的验证方法

编辑 `src/userscript` 和共用模块后先运行 `npm run format`，再运行 `npm run build:userscript`。请同时提交源文件和生成的安装脚本。`verify:all` 在写入安装文件之前核对其内容。运行 `npm run screenshots -- --userscript` 只刷新油猴版示例图。

`tests/userscript-harness.mjs` 在受控的测试页面模拟管理器存储、菜单和网络传输，并开放自己的测试组件供 Playwright 操作。它不读取个人浏览器配置。默认回归不需要真实 API 密钥，也不发送测试网页内容到网络。

验证手动听译时，可在 `--offline-x` 后加 `--speech-pack /path/to/vosk-model-small-en-us-0.15.tar.gz`，用真实的油猴安装环境、合成语音与模拟服务测试。测试包不随仓库分发，详见[来源及校验值](third_party/vosk/README.md)。普通主页用例也会核对账号、按钮、统计标签和两条本地译文的还原，不使用真实 X 账号。

可选的联网验收使用独立的临时 Chrome for Testing 配置。准备一份从官方渠道获得并解压的 Chrome 版 Tampermonkey，将下方路径改为包含其 `manifest.json` 的目录。测试通过扩展详情页允许用户脚本，使用管理器的安装界面加载本地 `.user.js`，在严格 CSP 测试页向 Google 网页接口翻译固定短句 `Hello world` 和自拟的产品演示帖，检查账号链接、型号、再次单击还原、拖动记忆、`Alt+A` 和模拟触摸操作。测试完成后关闭临时配置。第三方管理器不随本仓库分发。

```sh
TAMPERMONKEY_PATH=/path/to/tampermonkey npm run test:tampermonkey
```

验证微软翻译时加上 `-- --live-microsoft`。该模式在本地模拟 X 页面，安装后切换翻译服务，只把固定的示例帖子与一行字幕发给微软，检查译文中的名称和分析用语、双语字幕与还原。它不能与 `--offline-x` 一起使用。

不向 X、Google 或微软发送测试内容的版本使用 `TAMPERMONKEY_PATH=/path/to/tampermonkey npm run test:tampermonkey -- --offline-x`。测试将对应域名解析设为不可达并拦截页面和翻译请求，在 390 × 850 视口实测安装好的脚本、双语与仅译文切换、原生链接、控件、字号、行高和触摸还原。演示页和译文来自本地。

## 代码结构

| 位置             | 责任                                                                          |
| ---------------- | ----------------------------------------------------------------------------- |
| `src/content`    | 查找阅读区域与段落，保留原始节点，渲染译文和交互浮层，处理输入、字幕和截图    |
| `src/userscript` | 油猴脚本的悬浮球、面板、手势、跨域请求、脚本存储、菜单与文件界面              |
| `userscript`     | 可直接导入的单文件脚本，由 `scripts/userscript.mjs` 生成                      |
| `src/shared`     | 语言表、引擎目录、偏好校验、消息协议、术语保护、切块、错误说明与本机模型      |
| `src/background` | 数据存储、授权、密钥隔离、网络请求、并发队列、去重、取消、菜单和标签页协调    |
| `src/ui`         | Preact 弹窗和工作台。语言选择、服务配置、文件预览、术语、收藏、偏好和隐私入口 |
| `src/documents`  | 文件格式解析与序列化，PDF 坐标和绘制、OCR 及图像导出                          |
| `public`         | 扩展 HTML、CSS、图标、本地化消息。运行时不依赖 CDN                            |
| `scripts`        | 生成浏览器清单、esbuild 打包、截图、平台测试和源码归档                        |
| `tests`          | 单元测试、浏览器回归、跨文件格式读回、Firefox 与可访问性检查                  |

## 修改原则

- 新服务先在 `src/shared/catalog.ts` 定义地址和能力，在 `src/background/provider.ts` 构造与解析请求。优先按需申请新主机权限。密钥仅交给匹配的认证端点。核对 `scripts/manifest.mjs`、`docs/PROVIDERS.md` 和请求测试。
- 远端返回值一律按不可信文本处理。网页只重建允许的链接、强调和代码元素。保留取消与页面变更检查，防止还原后插入迟到译文。
- 新文件解析器返回统一的 `DocumentModel`。保留行号或章节与导出位置之间的映射。未译段落应保留原文。新增测试检查双语、仅译文和异常输入。
- 提交前用 `git diff --cached` 检查文件，使用虚构的测试数据，避免带入账号、密钥、真实用户文件、个人截图、构建目录和本地环境配置。新增依赖时核对许可证与 `THIRD_PARTY_NOTICES.txt`。
- Git 会公开提交的作者名和邮箱。如需保护隐私，可在本仓库将 Git 署名设为账号名，使用 [GitHub 提供的隐私邮箱](https://docs.github.com/account-and-profile/reference/email-addresses-reference)，并在提交前用 `git var GIT_AUTHOR_IDENT` 核对。

## 手动验收

1. 从工具栏点击扩展，选择框选截图，确认浏览器实际授予 `activeTab`。切换标签页、取消框选和重新识别也应正常。
2. 在真实新闻页面、动态信息流、带代码示例的技术文章和不同播放器中验证页面还原、链接、字幕可读性和快捷键冲突。
3. 对目标浏览器、模型、网络区域和语言对测试一条非敏感句子。确认配置后再测试大文档或计费服务。
4. 打开导出的文档并检查页码、列、字体和身边可用的阅读器。扫描件和图片要复核识别错误与重叠文本框。
5. 发布前运行 `npx --yes web-ext@10.10.0 lint --source-dir dist/firefox`。当前依赖的构建代码可能触发动态执行与 HTML 赋值告警，需逐项审查。通过本地测试不表示已通过商店审核。

## 维护与发布

`main` 上的 `userscript/open-translate.meta.js` 和 `userscript/open-translate.user.js` 同时是用户的更新源。合并前特别留意版本、脚本身份、服务域名与新增权限。更改安装地址或命名空间会影响旧版升级。

1. 发布时按语义化版本规则同步更新 `package.json` 和 `package-lock.json` 的项目版本。将用户可见的变更和升级提示写入 [CHANGELOG.md](CHANGELOG.md)，核对 README 和隐私说明。
2. 重新生成油猴脚本，运行 `npm run verify:all`。检查生成文件的差异和打包后的 `artifacts/SHA256SUMS`，确保版本文件与脚本头一致。不要提交 `dist/`、`artifacts/`、账号凭据或测试记录。
3. 在干净的 `main` 分支上，完成打包后可运行 `npm run export:source` 生成源码 ZIP。压缩包只包含当前提交跟踪的文件，不含 Git 历史。分发前请检查文件清单和校验值。
4. 发布后在未登录状态下下载[版本头](https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.meta.js)和[安装文件](https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.user.js)，核对版本和校验值。用旧版的「检查脚本更新」验证升级入口。

`package.json` 的 `private: true` 用来防止误发布到 npm。项目源码公开，安装和构建不需要 GitHub 令牌。
