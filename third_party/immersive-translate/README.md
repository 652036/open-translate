# 沉浸式翻译历史源码与站点规则

这里保存的是作者在 [old-immersive-translate](https://github.com/immersive-translate/old-immersive-translate/tree/6df13da22664bea2f51efe5db64c63aca59c4e79) 归档的开源版 **0.0.41**。仓库快照截至 2023 年 1 月 17 日，作者和原有声明保留在归档文件内。[现行项目](https://github.com/immersive-translate/immersive-translate) 的公开脚本可用于比较操作和排版。当前商业版、服务器端实现和账号服务不包含在这个快照中。

## 文件和授权

| 文件                                                                     | 用途                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [old-immersive-translate-0.0.41.zip](old-immersive-translate-0.0.41.zip) | 上游指定提交的完整源码树，131 个文件，保留原始目录和许可证。仅供查阅及提取规则                                                                                                                                            |
| [LICENSE](LICENSE)                                                       | 上游 Mozilla Public License 2.0 原文                                                                                                                                                                                      |
| [sites.json](sites.json)                                                 | 从上游 [specialRules.js](https://github.com/immersive-translate/old-immersive-translate/blob/6df13da22664bea2f51efe5db64c63aca59c4e79/src/lib/specialRules.js) 提取并由 Open Translate 修改的 54 组规则，继续使用 MPL-2.0 |

Open Translate 自有代码使用 [MIT](../../LICENSE)。第三方文件保留各自的许可。每个安装包都包含本目录内的 MPL 许可原文、归属信息和可读的 `sites.json` 修改源码。扩展中见 `THIRD_PARTY_NOTICES.txt`，单文件油猴版见脚本末尾。分发修改后的规则时，请同时按照 MPL-2.0 提供相应源码。

## 可复现的提取过程

- 上游提交为 `6df13da22664bea2f51efe5db64c63aca59c4e79`，Git 树为 `cf69be0584e0d0f0828b0a2f599f052051e06b8b`。
- 存档由上游仓库内的 `git archive --format=zip --prefix=old-immersive-translate/ --output=old-immersive-translate-0.0.41.zip 6df13da22664bea2f51efe5db64c63aca59c4e79` 生成，不含 Git 历史。
- 本次 ZIP 的 SHA-256 为 `115a7990b1aa488d1e2fdff27707475fc5537e6772ff60961d00aaf21b2aea8c`。
- 在 Open Translate 项目根目录运行 `npm run check:sites` 即可离线校验归档、许可、原始规则和生成结果。`npm run import:sites` 可从存档重新生成 JSON。
- [提取脚本](../../scripts/site-rules.mjs)先验证固定摘要，再解析静态字面量。构建只导入 JSON。上游的安装脚本、旧后台、网络接口和工作流都不会运行，源码 ZIP 不进入扩展和油猴安装包。

## 哪些逻辑进入了运行版本

| 上游逻辑                                              | Open Translate 的处理                                                                                                                                                               |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `specialRules.js` 的站点、容器、排除和分段配置        | 转为域名边界和路径匹配。收窄 Gmail 正文范围，去掉会选中作者的过宽规则。更新 GitHub、YouTube、Reddit、Facebook 等站点的选择器                                                        |
| `enhance.js` 的正文定位、同语种跳过和去重             | [站点识别](../../src/content/sites.ts)和[分段](../../src/content/segments.ts)优先使用用户规则、专用站点规则及语义容器。无语义标签时按连续长段落的字数定位正文。连续换行保留原有节点 |
| `pageTranslator.js` 的可见区域、动态更新和恢复        | [阅读器](../../src/content/reader.ts)按可见范围调度，重新核对隐藏、编辑和变更状态。X 使用[专门的文字节点映射](../../src/content/twitter.ts)，遇到复杂结构时在原框内显示译文         |
| `showOriginal.js`、`popupMobile.js` 与旧弹窗          | 新的悬停原文预览、手机侧边球、单击还原、长按面板。原文预览仅使用本地已译段落                                                                                                        |
| `translationService.js`、`translationCache.js` 与配置 | 采用开译自己的服务配置、限速与内存缓存。保留个人术语优先、上下文隔离和撤销授权                                                                                                      |

旧配置里的跨框架读取、翻译预格式化代码、替换整段 HTML、自动修改标题与控件属性等行为不启用。X 走独立的正文范围，即使选择整页翻译也保留作者和互动区。仓库保留所有历史文件，实际运行范围见[功能对照](../../docs/FEATURES.md)和[隐私说明](../../PRIVACY.md)。
