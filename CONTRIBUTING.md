# 开发与验证

建议使用 Node.js 24、npm 11 和 Git。项目不需要 .env 文件、后端或真实密钥。

## 提交改动

1. 在 GitHub 上派生项目，克隆自己的副本，从 `main` 新建一个分支。也可以先提交 Issue 说明问题、浏览器版本和复现步骤。
2. 用虚构的测试数据复现问题，补上回归测试。请勿附上真实账号、密钥、私人网页或未经脱敏的截图。
3. 运行相关测试。若更改影响油猴脚本，先运行 `npm run build:userscript`，将生成的脚本与版本头一起提交。用 `npm run check:userscript` 确认它们与源码一致。
4. 向上游 `main` 提交 Pull Request，说明改动、验证方式和已知限制。引入第三方代码或数据时请注明来源、版本和许可。

## 本机构建

```sh
npm ci
npm run build
npx playwright install chromium firefox
npm run verify
```

在 Linux CI 镜像里如缺少浏览器运行库，可使用 `npx playwright install --with-deps chromium firefox`。Chromium 自动化使用单独的 Chrome for Testing 配置。Firefox 通过 WebDriver BiDi 临时加载扩展，测试完退出并移除临时配置。扩展验收可通过 `CHROMIUM_PATH`、`FIREFOX_PATH` 指定对应的测试浏览器。油猴版的 Firefox 离线测试使用 Playwright 配套的 Firefox。

| 命令                                                                 | 验证内容                                                                                                                                  |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                                                      | TypeScript 严格检查，包含未使用变量和参数                                                                                                 |
| `npm run format:check`                                               | 检查 Prettier 排版，`npm run format` 可修正                                                                                               |
| `npm test`                                                           | 分段、占位标记、术语、语言、文档、请求协议、并发、滚动限流、缓存、取消、私有仓库保护                                                      |
| `npm run verify`                                                     | 类型检查、单元测试、三个构建产物、扩展与油猴脚本的浏览器测试                                                                              |
| `npm run build:userscript`                                           | 单独生成可安装的 `userscript/open-translate.user.js`                                                                                      |
| `npm run check:brands`                                               | 离线校验[名称数据、来源、许可证和校验值](third_party/brands/README.md)。维护版本时用 `npm run update:brands` 更新                         |
| `npm run test:speech -- /path/to/vosk-model-small-en-us-0.15.tar.gz` | 构建后，用本地[英语识别包](third_party/vosk/README.md)和支持 flite 的 ffmpeg 测试油猴运行环境与 Chromium 扩展。翻译接口使用本地模拟响应   |
| `npm run test:captions`                                              | 可选。在 Chromium 和 Firefox 播放 FFmpeg 本地生成的 WebM，用固定 500 毫秒的模拟服务比较定时字幕和逐句出现的网页字幕                       |
| `npm run check:sites`                                                | 离线验证[历史开源快照、MPL 许可及 54 组站点规则](third_party/immersive-translate/README.md)，修改提取逻辑后用 `npm run import:sites` 重建 |
| `npm run test:senses -- /path/to/cmn-eng.zip`                        | 离线复核多义词规则的覆盖范围，加 `--details` 输出样本行号、位置与选义结果                                                                 |
| `npm run check:userscript`                                           | 重新构建到内存并逐字节比对仓库中的安装脚本                                                                                                |
| `npm run test:userscript`                                            | 离线验证脚本安装文件、悬浮球、快捷键、触摸、服务、文件、隐私和可访问性                                                                    |
| `npm run test:tampermonkey`                                          | 可选。通过真实管理器安装脚本，用固定测试短句联网翻译并还原                                                                                |
| `npm run verify:all`                                                 | 运行格式检查、常规验证、Firefox、可访问性、独立 Office 读回并打包                                                                         |
| `npm run export:source`                                              | 在主分支干净并已打包时生成源码 ZIP、Git bundle 与六个交付文件的校验值                                                                     |
| `npm run test:firefox`                                               | 扩展临时安装和工作台冒烟检查、模拟管理器下的 Firefox 油猴脚本检查                                                                         |
| `npm run test:a11y`                                                  | 两种语言、两种主题下，八个工作台栏目及弹窗的 axe-core 检查                                                                                |
| `npm run test:office`                                                | 生成真实 Office 文件，经过扩展导出后，用独立库重新检查样式、文字、数值和公式                                                              |
| `npm run screenshots`                                                | 用保存在 `tests/fixtures` 的示例句子和译文，在隔离浏览器中重现说明文档截图                                                                |
| `npm run package`                                                    | 构建正式包，回读 ZIP 内容、清单和依赖，输出 SHA-256 文件                                                                                  |
| `npm run test:live`                                                  | 可选联网检查，仅将固定英文测试句发送到 Google、微软网页翻译和 MyMemory                                                                    |
| `npm run test:technical -- /path/to/english/*.md`                    | 离线统计本地技术文档中的专名保护范围                                                                                                      |
| `npm run test:quality -- --live`                                     | 可选。用 16 条自拟样本比较增强翻译开关，默认 Google，加 `--microsoft` 只调用微软翻译，见[评测说明](docs/QUALITY.md)                       |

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
| `scripts`        | 生成浏览器清单、esbuild 打包、截图、平台测试和可选私有仓库初始化              |
| `tests`          | 单元测试、浏览器回归、跨文件格式读回、Firefox 与可访问性检查                  |

## 修改原则

- 新服务先在 `src/shared/catalog.ts` 定义地址和能力，在 `src/background/provider.ts` 构造与解析请求。优先按需申请新主机权限。密钥仅交给匹配的认证端点。核对 `scripts/manifest.mjs`、`docs/PROVIDERS.md` 和请求测试。
- 远端返回值一律按不可信文本处理。网页只重建允许的链接、强调和代码元素。保留取消与页面变更检查，防止还原后插入迟到译文。
- 新文件解析器返回统一的 `DocumentModel`。保留行号或章节与导出位置之间的映射。未译段落应保留原文。新增测试检查双语、仅译文和异常输入。
- 提交前避免带入账号、密钥、真实用户文件、个人截图、构建目录和本地环境配置。新增依赖时核对许可证与 `THIRD_PARTY_NOTICES.txt`。

## 手动验收

1. 从工具栏点击扩展，选择框选截图，确认浏览器实际授予 `activeTab`。切换标签页、取消框选和重新识别也应正常。
2. 在真实新闻页面、动态信息流、带代码示例的技术文章和不同播放器中验证页面还原、链接、字幕可读性和快捷键冲突。
3. 对目标浏览器、模型、网络区域和语言对测试一条非敏感句子。确认配置后再测试大文档或计费服务。
4. 打开导出的文档并检查页码、列、字体和身边可用的阅读器。扫描件和图片要复核识别错误与重叠文本框。
5. 发布前运行 `npx --yes web-ext@10.10.0 lint --source-dir dist/firefox`。当前依赖的构建代码可能触发动态执行与 HTML 赋值告警，需逐项审查。通过本地测试不表示已通过商店审核。

## 从 Git 备份恢复

使用 `git clone open-translate-0.6.3.bundle open-translate` 恢复包含提交记录的主分支。只有源码 ZIP 时可以直接构建，但 ZIP 不包含 Git 元数据。

如需在自己登录的 GitHub 账号创建私有远端，可在干净的 `main` 分支手动运行下方命令。此操作会使用本机 GitHub CLI 的权限，可能创建私人仓库并推送当前提交。它不会在构建、安装或测试时自动执行。

```sh
gh auth status
node scripts/publish-private.mjs YOUR_GITHUB_LOGIN
```

脚本仅允许当前账号下的 `open-translate`。只在仓库查询明确返回 404 时申请创建私有空仓库。推送前检查所有者、私有可见性、写入权限和远端引用。已有不同提交时会停止，不会强推。完成后检查远端提交和可见性。脚本使用明确的 HTTPS 目的地址，保留克隆时的本地 `origin` 配置。

若连接返回 403，请由具有建仓权限的仓库所有者完成授权或手动创建私有空仓库。无需向任何人发送访问令牌。
